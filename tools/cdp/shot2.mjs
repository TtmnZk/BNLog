/**
 * 截图 + 量尺寸二合一（同一会话里截，避免 shots.mjs 与 probe 视口不一致）
 *   node tools/cdp/shot2.mjs --out=shots/x.png --w=390 --h=844 --preFile=act.js --evalFile=q.js
 */
import fs from 'node:fs';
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
const events = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Runtime.consoleAPICalled' || msg.method === 'Runtime.exceptionThrown') {
    events.push(msg);
  }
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
const run = async (file) => {
  const src = fs.readFileSync(file, 'utf8');
  const out = await send('Runtime.evaluate', {
    expression: '(async()=>{' + src + '})()',
    awaitPromise: true,
    returnByValue: true,
  });
  if (out.exceptionDetails) return 'EXCEPTION ' + JSON.stringify(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
  return out.result.value;
};

const w = Number(args.w || 390);
const h = Number(args.h || 844);
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 });
if (args.touch === '1') await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await send('Page.navigate', { url: args.url || BASE });
await sleep(Number(args.wait || 1800));
if (args.preFile) console.log('PRE:', JSON.stringify(await run(args.preFile)));
await sleep(250);
const meta = await send('Runtime.evaluate', {
  expression: 'JSON.stringify({iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, mq: matchMedia("(max-width: 720px)").matches, board: document.getElementById("board").className, sx: scrollX})',
  returnByValue: true,
});
console.log('META:', meta.result.value);
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
if (args.out) { fs.writeFileSync(args.out, Buffer.from(shot.data, 'base64')); console.log('OUT:', args.out); }
if (args.evalFile) console.log('EVAL:', JSON.stringify(await run(args.evalFile)));
const bad = events.filter(e => e.method === 'Runtime.exceptionThrown');
if (bad.length) console.log('JS ERRORS:', JSON.stringify(bad.map(e => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text)).slice(0, 1200));
ws.close();
