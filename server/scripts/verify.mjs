/**
 * 一键自检：构建前端 → 语法检查 → 起本地服务 → 跑 39 项冒烟 → 清理。
 *
 *   npm run verify                 # 默认端口 8899，用临时库，跑完删掉
 *   node scripts/verify.mjs --keep # 保留 dev.sqlite（跑完手动看数据）
 *   VERIFY_PORT=8898 npm run verify
 *
 * 通过时退出码 0；任一步失败立即退出 1。
 */
import { spawn } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '..');
const PORT = Number(process.env.VERIFY_PORT || 8899);
const BASE = `http://127.0.0.1:${PORT}`;
const KEEP = process.argv.includes('--keep');

const CHECK_FILES = [
  'public/app.js',
  'src/index.js',
  'src/handlers.js',
  'src/http.js'
];

/** 删掉本地开发库（含 WAL 附属文件与灌库过程中的临时文件） */
function rmDevDb() {
  for (const name of ['dev.sqlite', 'dev.sqlite-wal', 'dev.sqlite-shm', 'dev.sqlite-journal', 'dev.sqlite.building']) {
    const p = path.join(SERVER, name);
    try { if (existsSync(p)) unlinkSync(p); } catch { /* 文件被占就跳过 */ }
  }
}

/** 跑一个 node 脚本到结束，返回退出码 */
function runNode(args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, args, {
      cwd: SERVER,
      stdio: 'inherit',
      env: { ...process.env, ...extraEnv }
    });
    p.on('error', reject);
    p.on('exit', code => resolve(code ?? 1));
  });
}

/** 起 dev server，等它打印监听地址 */
function startDevServer() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['scripts/dev-node.mjs'], {
      cwd: SERVER,
      stdio: ['ignore', 'pipe', 'pipe'],
      // 不要设 LOCAL_ADMIN=1：smoke 的「匿名只读/匿名被拒」用例依赖匿名不是管理员，
      // 而管理员侧用例是 smoke 自己用 COOKIE_SECRET 签发的会话 cookie。
      env: { ...process.env, PORT: String(PORT), LOCAL_MOCK_OSU: '1' }
    });
    let out = '';
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`dev server 90 秒内没起来（端口 ${PORT} 被占？可设 VERIFY_PORT）\n${out}`));
    }, 90000);
    p.stdout.on('data', d => {
      out += String(d);
      if (out.includes(`[dev] ${BASE}`)) { clearTimeout(timer); resolve(p); }
    });
    p.stderr.on('data', d => { out += String(d); });
    p.on('error', err => { clearTimeout(timer); reject(err); });
    p.on('exit', code => {
      if (code !== null) {
        clearTimeout(timer);
        reject(new Error(`dev server 提前退出 code=${code}\n${out}`));
      }
    });
  });
}

/** 等进程退出，超时就强杀 */
function stopDevServer(p) {
  return new Promise(resolve => {
    if (p.exitCode !== null) return resolve();
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* ignore */ } }, 5000);
    p.on('exit', () => { clearTimeout(timer); resolve(); });
    try { p.kill(); } catch { /* ignore */ }
  });
}

async function main() {
  console.log('== 1/4 构建前端（frontend/ → public/）');
  if (await runNode(['scripts/build_public.mjs']) !== 0) throw new Error('build_public 失败');

  console.log('== 2/4 语法检查');
  for (const f of CHECK_FILES) {
    if (await runNode(['--check', f]) !== 0) throw new Error(`语法错误：${f}`);
    console.log(`   OK  ${f}`);
  }

  console.log('== 3/4 重置本地库并启动服务');
  rmDevDb();
  const srv = await startDevServer();
  let smokeCode = 1;
  try {
    console.log('== 4/4 冒烟测试');
    smokeCode = await runNode(['scripts/smoke.mjs'], { BASE });
  } finally {
    await stopDevServer(srv);
    if (!KEEP) rmDevDb();
  }
  return smokeCode;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error('\n[verify] ' + (e && e.message ? e.message : e));
  code = 1;
}
console.log(code === 0 ? '\n[verify] 全部通过' : '\n[verify] 失败');
process.exit(code);
