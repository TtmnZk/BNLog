/**
 * 本地开发服务器：用 Node 自带的 node:sqlite + 一个极简 D1 适配器跑同一份 Worker 代码。
 * 目的：不用装 wrangler 也能在 127.0.0.1 上把整站跑起来验证。
 *
 *   node scripts/dev-node.mjs            # 首次会自动建库 + 灌入 seed
 *   node scripts/dev-node.mjs --reset    # 重建数据库
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker, { signSession } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.LOAD_SECRETS === '1') {
  const secFile = path.join(ROOT, '.secrets');
  if (existsSync(secFile)) {
    for (const line of readFileSync(secFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([^=:#\s]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const k = m[1];
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!process.env[k]) process.env[k] = v;
    }
  }
}
// DB_FILE 可指向别处：本地验证「桌面版 ↔ 云端」同步时，用一份独立库当假云端，
// 免得把真正的 dev.sqlite（8890/8891 在用）改坏。
const DB_FILE = process.env.DB_FILE ? path.resolve(process.env.DB_FILE) : path.join(ROOT, 'dev.sqlite');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8787);

// ---------------------------------------------------------------- 数据库
const RESET = process.argv.includes('--reset');
const dbFiles = [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm', DB_FILE + '-journal'];
const rmFiles = (files) => {
  for (const f of files) { try { if (existsSync(f)) unlinkSync(f); } catch {} }
};

const FRESH = RESET || !existsSync(DB_FILE);
if (RESET) rmFiles(dbFiles);

if (FRESH) {
  // 先灌进临时库再原子改名。seed 是 161 条 INSERT，逐条自动提交时每条都要 fsync，
  // 慢盘上要几十秒；中途被打断若直接留下半个 dev.sqlite，下次启动会因为文件已存在
  // 而静默沿用残库（卡片只有二十几张）。包一个事务 + 原子改名可以把这两种坑都堵掉。
  const tmpFile = DB_FILE + '.building';
  rmFiles([tmpFile, tmpFile + '-journal', tmpFile + '-wal', tmpFile + '-shm']);
  const build = new DatabaseSync(tmpFile);
  try {
    build.exec(readFileSync(path.join(ROOT, 'schema.sql'), 'utf8'));
    build.exec('BEGIN');
    build.exec(readFileSync(path.join(ROOT, 'seed.sql'), 'utf8'));
    build.exec('COMMIT');
  } catch (e) {
    try { build.exec('ROLLBACK'); } catch {}
    build.close();
    rmFiles([tmpFile, tmpFile + '-journal', tmpFile + '-wal', tmpFile + '-shm']);
    throw e;
  }
  build.close();
  renameSync(tmpFile, DB_FILE);
  console.log('[db] schema + seed applied');
}

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');

/** 极简 D1 适配：prepare().bind().all()/first()/run() */
const D1 = {
  prepare(sql) {
    let params = [];
    const api = {
      bind(...args) { params = args; return api; },
      async all() { return { results: db.prepare(sql).all(...params), success: true, meta: {} }; },
      async first() { const rows = db.prepare(sql).all(...params); return rows[0] || null; },
      async run() {
        const info = db.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes) } };
      }
    };
    return api;
  },
  async batch(list) {
    // D1 的 batch 是「整批一个事务」，这里照做：既符合语义，也免得每条语句各自 fsync
    const already = db.isTransaction === true;
    if (!already) db.exec('BEGIN');
    try {
      const out = await Promise.all(list.map(s => s.run()));
      if (!already) db.exec('COMMIT');
      return out;
    } catch (e) {
      if (!already) { try { db.exec('ROLLBACK'); } catch (err) {} }
      throw e;
    }
  }
};

const env = {
  DB: D1,
  // 本地调试时 LOCAL_ADMIN=1 可跳过 osu! 登录直接进管理员视图
  LOCAL_ADMIN: process.env.LOCAL_ADMIN || '',
  LOCAL_MOCK_OSU: process.env.LOCAL_MOCK_OSU || '',
  OSU_CLIENT_ID: process.env.OSU_CLIENT_ID || '',
  OSU_CLIENT_SECRET: process.env.OSU_CLIENT_SECRET || '',
  ADMIN_OSU_IDS: process.env.ADMIN_OSU_IDS || '',
  COOKIE_SECRET: process.env.COOKIE_SECRET || 'local-dev-secret',
  PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN || `http://127.0.0.1:${PORT}`,
  DEFAULT_BG_ENDFIELD: process.env.DEFAULT_BG_ENDFIELD || '',
  DEFAULT_BG_CLASSIC: process.env.DEFAULT_BG_CLASSIC || '',
  SITE_TITLE: process.env.SITE_TITLE || '',
  EXTRA_BG_PRESETS: process.env.EXTRA_BG_PRESETS || '',
  DEFAULT_REQUEST_FORMS: process.env.DEFAULT_REQUEST_FORMS || ''
};

// ---------------------------------------------------------------- 静态资源
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end('forbidden'); return; }

  if (!existsSync(file) || statSync(file).isDirectory()) {
    // 单页应用回退
    file = path.join(PUBLIC, 'index.html');
  }
  if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }

  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------- 服务
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (!url.pathname.startsWith('/api/')) {
    return serveStatic(req, res, url.pathname);
  }

  // 本地预览专用：LOCAL_MOCK_OAUTH=1 时模拟非管理员 osu! 身份授权回调，避免触及线上 OAuth Redirect URI
  if (process.env.LOCAL_MOCK_OAUTH === '1' && url.pathname === '/api/osu/login') {
    const uid = url.searchParams.get('uid') || '9990001';
    const name = url.searchParams.get('name') || 'DemoMapper';
    const reqRaw = String(url.searchParams.get('request') || '').trim().toLowerCase();
    const reqCh = (reqRaw && reqRaw !== 'all' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(reqRaw)) ? reqRaw : '';
    const token = await signSession(env, {
      uid,
      name,
      avatar: '',
      role: 'mapper',
      exp: Date.now() + 30 * 24 * 3600 * 1000
    });
    res.writeHead(302, {
      Location: '/?auth=mapper' + (reqCh ? '&request=' + reqCh : ''),
      'Set-Cookie': `bnlog_admin=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
    });
    res.end();
    return;
  }

  // 把 node 的 req 转成 Web Request
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach(x => headers.append(k, x));
    else if (v != null) headers.set(k, v);
  }

  const request = new Request(url.toString(), {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    redirect: 'manual'
  });

  try {
    const response = await worker.fetch(request, env);
    const out = {};
    response.headers.forEach((v, k) => {
      if (k === 'set-cookie') return;
      out[k] = v;
    });
    const setCookie = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
    if (setCookie.length) out['set-cookie'] = setCookie;

    res.writeHead(response.status, out);
    const buf = Buffer.from(await response.arrayBuffer());
    res.end(buf);
  } catch (e) {
    console.error('[dev] error', e);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(e && e.stack || e));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[dev] http://127.0.0.1:${PORT}`);
  console.log(`[dev] admin allowlist: ${env.ADMIN_OSU_IDS || '(未设置，登录会失败)'}`);
});
