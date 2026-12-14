/**
 * 前端改样式的快循环工具。
 *
 *   node tools/dev.mjs watch
 *       盯 frontend/*.html，一存就重建 server/public（改样式时先开这个，
 *       否则 8890 看到的还是旧 CSS）。
 *
 *   node tools/dev.mjs shot <out.png> [选项]
 *       复用同一个标签页（不新开），可选只截某个元素、放大、注入 CSS 候选。
 *
 * 选项：
 *   --sel=.card        只截匹配元素（紧裁 + 8px 边距）。不给则整页
 *   --zoom=3           放大倍数（默认 1；配合 --sel 用于看细节）
 *   --hover            把鼠标移进 --sel 元素中心（触发 :hover，例如三点的出现）
 *   --force            给 .card-actions 加 .force（强制显示三点）
 *   --theme=dark       切主题（light 默认沿用页面当前值）
 *   --view=list        切网格/列表视图
 *   --w=1600 --h=1000  视口（默认沿用上次）
 *   --js="..."         截图前执行的 JS（可以写 await）
 *   --css="..."        注入一段 CSS；给多个就是多候选，输出 <name>-0.png、<name>-1.png…
 *   --keep             不刷新页面（连续截多张图时更快；改了 CSS 必须刷新才看得到）
 *   --fresh            强制重新导航
 *
 * 例：
 *   node tools/dev.mjs shot shots/a.png --sel=.card --zoom=3 --hover --force --theme=light
 *   node tools/dev.mjs shot shots/gap.png --sel=#col-TODO .card --zoom=3 \
 *     --css="#board .card-footer-actions{gap:6px!important}" \
 *     --css="#board .card-footer-actions{gap:10px!important}"
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER = path.join(ROOT, 'server');
const FRONTEND = path.join(ROOT, 'frontend');
const CHROME = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:8890/';
const NODE = process.execPath;

/* ---------------- 参数 ---------------- */

function parseArgs(argv) {
  const out = { _: [], css: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--css') { out.css.push(argv[++i]); continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = a.slice(2, eq < 0 ? undefined : eq);
      const v = eq < 0 ? true : a.slice(eq + 1);
      if (k === 'css') out.css.push(v);
      else out[k] = v;
      continue;
    }
    out._.push(a);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- CDP ---------------- */

class Conn {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', () => res());
      this.ws.addEventListener('error', () => rej(new Error('ws error')));
      this.ws.addEventListener('close', () => {
        for (const { reject } of this.pending.values()) reject(new Error('ws closed'));
        this.pending.clear();
      });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      const p = m.id && this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => reject(new Error('timeout ' + method)), 60000);
    });
  }
}

/** 复用 8890 的标签页；没有就新开。顺手关掉历史遗留的同类标签页。返回 { conn, created } */
async function attach() {
  let list = [];
  try { list = await (await fetch(CHROME + '/json/list')).json(); } catch { /* chrome 没开 */ }
  const mine = list.filter((t) => t.type === 'page' && t.url.startsWith(BASE));
  let tab = mine[0];
  let created = false;
  if (!tab) {
    tab = await (await fetch(CHROME + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' })).json();
    created = true;
  }
  for (const t of mine.slice(1)) {
    fetch(CHROME + '/json/close/' + t.id).catch(() => {});
  }
  const conn = new Conn(tab.webSocketDebuggerUrl);
  await conn.send('Page.enable');
  await conn.send('Runtime.enable');
  return { conn, created };
}

async function evalIn(conn, expression) {
  const r = await conn.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
    throw new Error('js: ' + String(d).split('\n')[0]);
  }
  return r.result.value;
}

/** 等到页面真的换了一次导航（performance.timeOrigin 变了才算），避免量到旧 DOM */
async function waitReloaded(conn, t0, timeoutMs = 8000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    try {
      const ok = await evalIn(conn, `performance.timeOrigin > ${t0 - 50}`);
      if (ok) return Date.now() - t;
    } catch { /* 导航中执行上下文会失效，正常 */ }
    await sleep(60);
  }
  throw new Error('页面没有重新加载');
}

async function waitCards(conn, timeoutMs = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await evalIn(conn, 'document.querySelectorAll(".card").length')) return Date.now() - t0;
    } catch { /* 导航中 */ }
    await sleep(100);
  }
  throw new Error('等不到 .card，页面可能没起来（8890 在跑吗？）');
}

/* ---------------- watch ---------------- */

function rebuild(tag) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(NODE, [path.join(SERVER, 'scripts', 'build_public.mjs')], { cwd: SERVER });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => {
      const ms = Date.now() - t0;
      if (code === 0) console.log(`↻ ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${tag} 重建完成 ${ms}ms`);
      else console.log(`✗ 重建失败 (exit ${code})\n${out}`);
      resolve(code);
    });
  });
}

async function watch() {
  await rebuild('初始');
  let timer = null;
  let running = false;
  const onChange = (ev, file) => {
    if (!file || !/\.html$/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) { clearTimeout(timer); timer = null; return; }
      running = true;
      await rebuild(String(file));
      running = false;
    }, 120);
  };
  fs.watch(FRONTEND, { persistent: true }, onChange);
  console.log('盯着 ' + FRONTEND + '\\*.html —— 改完直接截图，不用手动 build。Ctrl+C 退出。');
}

/* ---------------- shot ---------------- */

async function shot(args) {
  const outArg = args._[0];
  if (!outArg) throw new Error('用法: node tools/dev.mjs shot <out.png> [选项]');
  const outPath = path.resolve(ROOT, outArg);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const { conn, created } = await attach();
  const tStart = Date.now();
  let lastNavMs = 0;
  const w = Number(args.w || 1600), h = Number(args.h || 1000);
  await conn.send('Emulation.setDeviceMetricsOverride', {
    width: w, height: h, deviceScaleFactor: 1, mobile: w < 600,
  });

  const needsNav = created || args.fresh || !args.keep;
  if (needsNav) {
    const t0 = Date.now();
    if (created) await conn.send('Page.navigate', { url: BASE });
    else await conn.send('Page.reload', { ignoreCache: true });
    if (!created) await waitReloaded(conn, t0);
    const waited = await waitCards(conn);
    const navMs = Date.now() - t0;
    console.log(`页面就绪 ${navMs}ms（等卡片 ${waited}ms${created ? '，新标签页' : ''}）`);
    lastNavMs = navMs;
  } else {
    await waitCards(conn, 1500);
  }

  if (args.js) await evalIn(conn, `(async()=>{${args.js}})()`);

  const view = args.view;
  if (view) {
    await evalIn(conn, `(()=>{const id=${JSON.stringify(view)}==='list'?'btnViewList':'btnViewGrid';const b=document.getElementById(id);if(b)b.click();return document.getElementById('board').className})()`);
    await sleep(300);
  }

  const theme = args.theme;
  if (theme === 'dark' || theme === 'light') {
    await evalIn(conn, `(()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};try{localStorage.setItem('theme',${JSON.stringify(theme)})}catch(e){}return 1})()`);
    await sleep(150);
  }

  if (args.force) {
    await evalIn(conn, `document.querySelectorAll('.card-actions').forEach(el=>el.classList.add('force'))`);
  }

  const sel = args.sel;
  if (args.hover) {
    const target = sel || '.card';
    const pt = JSON.parse(await evalIn(conn, `(()=>{const el=document.querySelector(${JSON.stringify(target)});if(!el)return 'null';const b=el.getBoundingClientRect();return JSON.stringify({x:b.x+b.width/2,y:b.y+Math.min(44,b.height/2)})})()`));
    if (pt && pt.x !== undefined) {
      await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await sleep(450);
    }
  }

  const zoom = Number(args.zoom || 1);
  const pad = Number(args.pad ?? 8);
  let clip = null;
  if (sel) {
    const raw = await evalIn(conn, `(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return '';const b=el.getBoundingClientRect();return JSON.stringify({x:b.x+window.scrollX,y:b.y+window.scrollY,w:b.width,h:b.height})})()`);
    if (!raw) throw new Error('选择器没命中: ' + sel);
    const b = JSON.parse(raw);
    clip = {
      x: Math.max(0, Math.round(b.x - pad)),
      y: Math.max(0, Math.round(b.y - pad)),
      width: Math.round(b.w + pad * 2),
      height: Math.round(b.h + pad * 2),
      scale: zoom,
    };
  }

  const measure = async (tag) => {
    if (!args.measure) return;
    const target = typeof args.measure === 'string' ? args.measure : (sel || '.card');
    const raw = await evalIn(conn, `(()=>{
      const el=document.querySelector(${JSON.stringify(target)});
      if(!el)return '';
      const cs=getComputedStyle(el);
      const kids=[...el.children].filter(k=>getComputedStyle(k).display!=='none');
      const rects=kids.map(k=>{const b=k.getBoundingClientRect();const s=getComputedStyle(k);return {tag:k.tagName.toLowerCase()+'.'+[...k.classList].join('.'),x:+b.x.toFixed(2),w:+b.width.toFixed(2),h:+b.height.toFixed(2),cy:+((b.top+b.bottom)/2).toFixed(2),vis:s.visibility}});
      return JSON.stringify({gap:cs.gap,rects});
    })()`);
    if (!raw) { console.log(`measure${tag} 选择器没命中 ${target}`); return; }
    const m = JSON.parse(raw);
    const gaps = m.rects.map((r, i) => i ? `Δ${(r.x - m.rects[i - 1].x - m.rects[i - 1].w).toFixed(2)}` : '').filter(Boolean).join(' ');
    const cys = new Set(m.rects.map((r) => r.cy));
    console.log(`measure${tag}  gap=${m.gap}  ${m.rects.length} 项  ${gaps}  中心${cys.size === 1 ? '对齐' : '不齐:' + [...cys].join('/')}`);
    for (const [i, r] of m.rects.entries()) {
      console.log(`    [${i}] ${r.tag}  x=${r.x} w=${r.w} h=${r.h} ${r.vis}`);
    }
  };

  const shots = args.css.length ? args.css : [null];
  const files = [];
  for (let i = 0; i < shots.length; i++) {
    if (shots[i] !== null) {
      await evalIn(conn, `(()=>{const old=document.getElementById('__devcss');if(old)old.remove();const s=document.createElement('style');s.id='__devcss';s.textContent=${JSON.stringify(shots[i])};document.head.appendChild(s);return 1})()`);
      await sleep(120);
    }
    const tag = shots.length > 1 || shots[0] !== null ? `[${i}]` : '';
    await measure(tag);
    const png = await conn.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
    let file = outPath;
    if (shots.length > 1) file = outPath.replace(/\.png$/, `-${i}.png`);
    fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
    files.push(file);
  }
  if (args.css.length) {
    await evalIn(conn, `(()=>{const old=document.getElementById('__devcss');if(old)old.remove();return 1})()`);
  }

  for (const f of files) {
    const st = fs.statSync(f);
    console.log(`→ ${path.relative(ROOT, f)} ${st.size}B${clip ? ` (${clip.width}x${clip.height}@${zoom}x)` : ''}`);
  }

  console.log(`总耗时 ${Date.now() - tStart}ms${lastNavMs ? `（其中页面 ${lastNavMs}ms）` : '（复用页面，未刷新）'}`);
  return files;
}

/* ---------------- main ---------------- */

const args = parseArgs(process.argv.slice(3));
const cmd = process.argv[2];
if (cmd === 'watch') {
  await watch();
} else if (cmd === 'shot') {
  await shot(args);
  // WebSocket 还挂着会让进程不退出；截图模式下直接结束
  process.exit(0);
} else {
  console.log('用法: node tools/dev.mjs watch | shot <out.png> [选项]');
  process.exit(2);
}
