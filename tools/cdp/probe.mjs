/**
 * 小工具：连 9333 上的 headless Chrome，设视口，导航，跑一段 JS 并把返回值打出来。
 *   node tools/cdp/probe.mjs --w=390 --h=844 --eval="document.title"
 */
const CHROME = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:8890/';
const args = {};
for (const a of process.argv.slice(2)) {
  const eq = a.indexOf('=');
  if (a.startsWith('--') && eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
}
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

const w = Number(args.w || 390);
const h = Number(args.h || 844);
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 });
if (args.touch === '1') await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await send('Page.navigate', { url: args.url || BASE });
await sleep(Number(args.wait || 2200));
if (args.evalFile) args.eval = (await import('node:fs')).readFileSync(args.evalFile, 'utf8');
if (args.eval) {
  const out = await send('Runtime.evaluate', {
    expression: '(async()=>{' + args.eval + '})()',
    awaitPromise: true,
    returnByValue: true,
  });
  if (out.exceptionDetails) console.log('EXCEPTION', JSON.stringify(out.exceptionDetails, null, 1));
  else console.log(typeof out.result.value === 'string' ? out.result.value : JSON.stringify(out.result.value, null, 1));
}
ws.close();
