/**
 * 单独把统计窗（或任意 selector）放大截出来，方便看圆角/描边细节。
 *   node tools/cdp/shotwin.mjs --out=shots/x.png --sel=#statsWin [--scale=3] [--w=1440] [--h=900] [--evalFile=]
 */
import { readFileSync } from 'node:fs';
const CHROME = 'http://127.0.0.1:9333';
const args = {};
for (const a of process.argv.slice(2)) {
  const eq = a.indexOf('=');
  if (a.startsWith('--') && eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
}
const URL_ = args.url || 'http://127.0.0.1:8890/';
const W = Number(args.w || 1440);
const H = Number(args.h || 900);
const SCALE = Number(args.scale || 3);
const SEL = args.sel || '#statsWin';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(CHROME + '/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('9333 上找不到标签页');
}
const page = await target();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const n = ++id;
  pending.set(n, { res, rej });
  ws.send(JSON.stringify({ id: n, method, params }));
});
const evalJs = async (expr) => {
  const out = await send('Runtime.evaluate', { expression: '(async()=>{' + expr + '})()', awaitPromise: true, returnByValue: true });
  if (out.exceptionDetails) return { error: (out.exceptionDetails.exception && out.exceptionDetails.exception.description) || out.exceptionDetails.text };
  return out.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ });
await sleep(2400);
if (args.evalFile) {
  const r = await evalJs(readFileSync(args.evalFile, 'utf8'));
  console.log('PRE:', typeof r === 'string' ? r : JSON.stringify(r));
  await sleep(500);
}
console.log('BOX:', JSON.stringify(await evalJs(`
  const el = document.querySelector('${SEL}');
  if (!el) return 'not found';
  const r = el.getBoundingClientRect();
  const cs = el;
  const head = el.querySelector('.stats-head');
  const body = el.querySelector('.stats-body');
  const info = (n) => { if (!n) return null; const c = getComputedStyle(n); return { cls: n.className, bg: c.backgroundColor, radius: c.borderRadius, overflow: c.overflow, border: c.borderTopWidth + ' ' + c.borderTopColor, rect: (() => { const b = n.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; })() }; };
  return { win: info(el), head: info(head), body: info(body) };
`)));
const clip = await evalJs(`const el = document.querySelector('${SEL}'); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: Math.min(r.width, 420), height: Math.min(r.height, 140) };`);
const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: clip.x - 6, y: clip.y - 6, width: clip.width + 12, height: clip.height + 12, scale: SCALE }, captureBeyondViewport: false });
const { writeFileSync, mkdirSync } = await import('node:fs');
const out = args.out || 'shots/win.png';
mkdirSync(out.split('/').slice(0, -1).join('/') || '.', { recursive: true });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log('SAVED', out);
ws.close();
