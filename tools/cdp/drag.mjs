/**
 * 长按拖动验收：用真实 touch 事件驱动，跑完读 DOM 顺序 / Store.columns / 是否落库
 *   node tools/cdp/drag.mjs --from=0 --to=2 [--w=390 --h=844] [--out=shots/x.png]
 *                                                   [--hold=400] [--steps=12] [--reload=1]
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
const errors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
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
const evalJs = async (expr) => {
  const out = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (out.exceptionDetails) return 'EXCEPTION ' + (out.exceptionDetails.exception?.description || out.exceptionDetails.text);
  return out.result.value;
};
const evalFile = async (file) => evalJs('(async()=>{' + fs.readFileSync(file, 'utf8') + '})()');
const touch = (type, x, y) => send('Input.dispatchTouchEvent', {
  type,
  touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }],
});

const w = Number(args.w || 390);
const h = Number(args.h || 844);
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await send('Page.navigate', { url: args.url || BASE });
await sleep(Number(args.wait || 1800));
if (args.preFile) console.log('PRE:', JSON.stringify(await evalFile(args.preFile)));
await sleep(200);

const before = await evalJs(`JSON.stringify({
  board: document.getElementById('board').className,
  dom: [...document.querySelectorAll('#board .column.win')].map(w => w.dataset.colid),
  store: Store.columns.map(c => c.id),
  scrollY
})`);
console.log('BEFORE:', before);

const fromIdx = Number(args.from || 0);
const measure = () => evalJs(`JSON.stringify([...document.querySelectorAll('#board .column.win.flow')].map(w => {
  const r = w.getBoundingClientRect();
  const hr = w.querySelector('.win-head').getBoundingClientRect();
  return { id: w.dataset.colid, top: r.top, h: r.height, hx: hr.left, hy: hr.top, hh: hr.height, hw: hr.width };
}))`);
let geo = JSON.parse(await measure());
// 橱窗可能很高、目标窗在视口外：先把要拖的那个标题栏滚到 y≈200
if (geo[fromIdx] && (geo[fromIdx].hy < 80 || geo[fromIdx].hy > h - 120)) {
  await evalJs(`(() => { const b = document.getElementById('board'); const el = [...document.querySelectorAll('#board .column.win.flow')][${fromIdx}]; b.scrollTop += el.getBoundingClientRect().top - 200; return 1; })()`);
  await sleep(400);
  geo = JSON.parse(await measure());
}
const from = fromIdx;
const to = Number(args.to || 1);
if (!geo[from] || !geo[to]) throw new Error('索引越界：' + geo.length + ' 个橱窗');
const raw = args.raw === '1';
const sx = raw ? Number(args.atx || 200) : Math.round(geo[from].hx + Math.min(60, geo[from].hw * 0.2));
const sy = Math.round(geo[from].hy + geo[from].hh / 2);
// 目标点：让被拖窗的中心越过目标窗中心 24px（刚好能触发换位）
const fromMid = geo[from].top + geo[from].h / 2;
const toMid = geo[to].top + geo[to].h / 2;
const dir = toMid < fromMid ? -1 : 1;
const ty = args.ty ? Number(args.ty) : raw ? Number(args.aty || 300) : Math.round(Math.max(40, Math.min(h - 40, sy + (toMid + dir * 24) - fromMid)));
console.log('POINTS:', JSON.stringify({ from: geo[from].id, to: geo[to].id, sx, sy, ty }));

await touch('touchStart', sx, sy);
await sleep(Number(args.hold || 420));
const steps = Number(args.steps || 12);
for (let i = 1; i <= steps; i++) {
  await touch('touchMove', sx, Math.round(sy + ((ty - sy) * i) / steps));
  await sleep(30);
}
if (args.dwell) {
  await sleep(Number(args.dwell));
  console.log('DWELL:', await evalJs('JSON.stringify({ scrollTop: document.getElementById("board").scrollTop, dom: [...document.querySelectorAll("#board .column.win")].map(w=>w.dataset.colid), tf: (document.querySelector(".dragging-flow")||{}).style?.transform || null })'));
}
await sleep(120);
const during = await evalJs(`JSON.stringify({
  body: document.body.className,
  dragging: [...document.querySelectorAll('.dragging-flow')].map(w => ({ id: w.dataset.colid, tf: w.style.transform, top: w.offsetTop, h: w.offsetHeight })),
  dbg: window.__dbg || null,
  dom: [...document.querySelectorAll('#board .column.win')].map(w => w.dataset.colid),
  scrollY
})`);
console.log('DURING:', during);
if (args.out) {
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(args.out, Buffer.from(shot.data, 'base64'));
  console.log('OUT:', args.out);
}
await touch('touchEnd', sx, ty);
await sleep(500);
const after = await evalJs(`JSON.stringify({
  body: document.body.className,
  dom: [...document.querySelectorAll('#board .column.win')].map(w => w.dataset.colid),
  store: Store.columns.map(c => c.id),
  scrollY,
  transforms: [...document.querySelectorAll('#board .column.win')].map(w => w.style.transform || '')
})`);
console.log('AFTER:', after);
if (args.evalFile) console.log('EVAL:', JSON.stringify(await evalFile(args.evalFile)));
if (args.reload === '1') {
  await send('Page.navigate', { url: args.url || BASE });
  await sleep(1800);
  console.log('RELOADED:', await evalJs('JSON.stringify({ dom: [...document.querySelectorAll("#board .column.win")].map(w=>w.dataset.colid), store: Store.columns.map(c=>c.id) })'));
}
if (errors.length) console.log('JS ERRORS:', JSON.stringify(errors).slice(0, 900));
ws.close();
