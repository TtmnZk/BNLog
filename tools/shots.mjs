/**
 * 一键截图：缺什么补什么，然后调 tools/dev.mjs 截一张。
 *
 *   node tools/shots.mjs                       # 整页 → docs/preview/shot-<时间戳>.png
 *   node tools/shots.mjs out.png --sel=.card --zoom=3 --hover
 *   node tools/shots.mjs --keep                # 用完不关起过的 dev server / Chrome
 *
 * 做三件事：
 *   1. 8890 没在听 → 起 server/scripts/dev-node.mjs（PORT=8890）
 *   2. 9333 没在听 → 起 headless Chrome（临时 profile）
 *   3. 把其余参数原样转给 node tools/dev.mjs shot <out>
 *
 * 自己起的进程在截图后关掉；原本就在跑的不动。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const NODE = process.execPath;

const DEV_PORT = 8890;
const CHROME_PORT = 9333;
const BASE = `http://127.0.0.1:${DEV_PORT}/`;
const CHROME = `http://127.0.0.1:${CHROME_PORT}`;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  path.join(process.env.PROGRAMFILES || '', 'Microsoft\\Edge\\Application\\msedge.exe'),
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 参数 ---------------- */

const argv = process.argv.slice(2);
const own = { keep: false, quiet: false };
const pass = [];
let out = '';
for (const a of argv) {
  if (a === '--keep') { own.keep = true; continue; }
  if (a === '--quiet') { own.quiet = true; continue; }
  if (!out && !a.startsWith('--')) { out = a; continue; }
  pass.push(a);
}
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
if (!out) out = `docs/preview/shot-${stamp()}.png`;

const log = (...a) => { if (!own.quiet) console.log(...a); };

/* ---------------- 端口探测 ---------------- */

const started = [];   // { name, child }

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(500, () => { s.destroy(); resolve(false); });
  });
}

async function waitHttp(url, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  return false;
}

/* ---------------- dev server ---------------- */

async function ensureDevServer() {
  if (await portOpen(DEV_PORT)) { log(`= 8890 已有服务，直接复用`); return; }
  log(`+ 起 dev server（8890）`);
  const child = spawn(NODE, [path.join(ROOT, 'server', 'scripts', 'dev-node.mjs')], {
    cwd: path.join(ROOT, 'server'),
    env: { ...process.env, PORT: String(DEV_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let tail = '';
  child.stdout.on('data', (d) => { tail = (tail + d).slice(-2000); });
  child.stderr.on('data', (d) => { tail = (tail + d).slice(-2000); });
  started.push({ name: 'dev-server', child });
  if (!(await waitHttp(BASE, 25000))) {
    throw new Error(`8890 起不来：\n${tail}`);
  }
}

/* ---------------- Chrome ---------------- */

function findChrome() {
  for (const p of CHROME_CANDIDATES) { if (p && fs.existsSync(p)) return p; }
  return '';
}

async function ensureChrome() {
  if (await waitHttp(`${CHROME}/json/version`, 1200)) { log('= 9333 已有 Chrome，直接复用'); return; }
  const exe = findChrome();
  if (!exe) throw new Error('找不到 Chrome/Edge（装一个，或手动起 headless 到 9333）');
  const profile = path.join(ROOT, '.chrome-shots');
  fs.mkdirSync(profile, { recursive: true });
  log(`+ 起 headless Chrome（9333）：${path.basename(exe)}`);
  const child = spawn(exe, [
    '--headless=new',
    `--remote-debugging-port=${CHROME_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1600,1000',
    // 封面在 assets.ppy.sh，国内直连常失败；需要时设 BNLOG_SHOT_PROXY 走代理
    ...(process.env.BNLOG_SHOT_PROXY ? [`--proxy-server=${process.env.BNLOG_SHOT_PROXY}`] : []),
    'about:blank',
  ], { stdio: 'ignore' });
  started.push({ name: 'chrome', child });
  if (!(await waitHttp(`${CHROME}/json/version`, 20000))) {
    throw new Error('9333 起不来（Chrome 可能已有实例占用默认 profile，用 --user-data-dir 隔开）');
  }
}

/* ---------------- main ---------------- */

let code = 0;
try {
  await ensureDevServer();
  await ensureChrome();
  const args = ['tools/dev.mjs', 'shot', out, ...pass];
  log(`→ node ${args.join(' ')}`);
  const r = spawnSync(NODE, args, { cwd: ROOT, stdio: 'inherit' });
  code = r.status ?? 1;
  if (code === 0) log(`== OK：${path.resolve(ROOT, out)}`);
} catch (e) {
  console.error('✗ ' + e.message);
  code = 1;
} finally {
  if (!own.keep) {
    for (const s of started.reverse()) {
      try { s.child.kill(); } catch { /* 已退出 */ }
    }
    // Chrome 关掉后临时 profile 会留少量缓存；删不掉就算了
    await sleep(300);
    try { fs.rmSync(path.join(ROOT, '.chrome-shots'), { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}
process.exit(code);
