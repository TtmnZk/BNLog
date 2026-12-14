const CHROME = 'http://127.0.0.1:9333';
const args = {};
for (const a of process.argv.slice(2)) { const eq = a.indexOf('='); if (a.startsWith('--') && eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = await (await fetch(CHROME + '/json/list')).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } };
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
await send('DOM.enable'); await send('CSS.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: args.url || 'http://127.0.0.1:8890/' });
await sleep(2600);
const doc = await send('DOM.getDocument', { depth: -1 });
const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: args.sel || '.stats-head' });
const styles = await send('CSS.getMatchedStylesForNode', { nodeId: q.nodeId });
for (const m of styles.matchedCSSRules) {
  const rule = m.rule;
  const props = rule.style.cssProperties.filter((x) => x.name && !x.implicit).map((x) => x.name + ':' + x.value).join('; ');
  if (/background|height|border-radius|padding/.test(props)) console.log('{' + rule.selectorList.text + '} -> ' + props);
}
ws.close();
