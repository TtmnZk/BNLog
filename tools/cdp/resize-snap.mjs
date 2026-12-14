/**
 * 缩放浏览器时统计窗有没有重新吸附到 All cards 右边。
 *   node tools/cdp/resize-snap.mjs [--url=] [--w=1440] [--h=900]
 */
const CHROME = 'http://127.0.0.1:9333';
const args = {};
for (const a of process.argv.slice(2)) {
  const eq = a.indexOf('=');
  if (a.startsWith('--') && eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
}
const URL_ = args.url || 'http://127.0.0.1:8890/';
const W = Number(args.w || 1440);
const H = Number(args.h || 900);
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
  if (out.exceptionDetails) return { error: JSON.stringify(out.exceptionDetails.exception && out.exceptionDetails.exception.description || out.exceptionDetails.text) };
  return out.result.value;
};
const metrics = async (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

const MEASURE = `
  const el = document.getElementById('statsWin');
  const panel = document.querySelector('.list-panel');
  const board = document.getElementById('board');
  const br = board.getBoundingClientRect();
  const sr = el.getBoundingClientRect();
  const pr = panel ? panel.getBoundingClientRect() : null;
  const rel = (r) => ({ left: Math.round(r.left - br.left), right: Math.round(r.right - br.left), top: Math.round(r.top - br.top), w: Math.round(r.width), h: Math.round(r.height) });
  return JSON.stringify({
    vw: innerWidth, board: { w: board.clientWidth, cls: board.className },
    stats: rel(sr), panel: pr ? rel(pr) : null,
    gap: pr ? Math.round(sr.left - pr.right) : null,
    inlineLeft: el.style.left, inlineTop: el.style.top,
  });
`;

await send('Page.enable');
await send('Runtime.enable');
await metrics(W, H);
await send('Page.navigate', { url: URL_ });
await sleep(2400);
if (args.clean === '1') {
  console.log('CLEAN:', JSON.stringify(await evalJs("await App.call('apiSaveUi', {stats:{mods:['total'], pos:{x:820,y:120}}}); localStorage.removeItem('bnlog_stats_pos_v1'); localStorage.removeItem('bnlog_stats_modules_v1'); location.reload(); return 'reloading';")));
  await sleep(2600);
}
console.log('VIEW:', await evalJs("if (Store.config.view !== 'list') await Actions.switchView('list'); await new Promise(r=>setTimeout(r,300)); return Store.config.view + ' flow=' + Windows.flowMode();"));
await sleep(600);
console.log('start', W + 'x' + H, await evalJs(MEASURE));

for (const w of [1280, 1100, 1080, 1040, 1000, 980, 900, 820]) {
  await metrics(w, H);
  await sleep(600);
  console.log('resize', w + 'x' + H, await evalJs(MEASURE));
}
await metrics(W, H);
await sleep(600);
console.log('back', W + 'x' + H, await evalJs(MEASURE));
ws.close();