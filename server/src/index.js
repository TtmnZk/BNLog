/**
 * ============================================================================
 *  BN log — Cloudflare Worker 后端（纯网页版）
 * ----------------------------------------------------------------------------
 *  路由
 *    POST /api/rpc             { fn, args } → { ok, data } | { ok:false, error }
 *    GET  /api/osu/login       跳转 osu! 授权（管理员登录）
 *    GET  /api/osu/callback    回调：换 token、取 /me、校验白名单、下发签名 cookie
 *    GET  /api/osu/logout      清 cookie
 *    GET  /api/health          健康检查
 *    GET  /api/status          库状态与构建版本号
 *    GET  /api/backup          下载/触发 KV 备份（管理员）
 *    其它                      交给静态资源（public/）
 *
 *  环境变量（wrangler secret bulk / .dev.vars）
 *    OSU_CLIENT_ID, OSU_CLIENT_SECRET, ADMIN_OSU_IDS, COOKIE_SECRET, PUBLIC_ORIGIN
 *  绑定
 *    DB（D1）, BACKUPS（KV）, ASSETS（静态资源）
 * ============================================================================
 */

import { json, enc, b64url, fromB64url, parseCookies, cookie, hmacHex } from './http.js';
import { handlers } from './handlers.js';

const COOKIE_ADMIN = 'bnlog_admin';
const COOKIE_STATE = 'bnlog_state';

// ---------------------------------------------------------------- 会话
export async function signSession(env, payload) {
  if (!env.COOKIE_SECRET) throw new Error('COOKIE_SECRET is not configured; refusing to issue a session');
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await hmacHex(env.COOKIE_SECRET, body);
  return `${body}.${sig}`;
}

async function readSession(req, env) {
  const raw = parseCookies(req)[COOKIE_ADMIN];
  if (!raw || raw.indexOf('.') < 0) return null;
  if (!env.COOKIE_SECRET) return null;
  const [body, sig] = raw.split('.');
  const expect = await hmacHex(env.COOKIE_SECRET, body);
  if (sig !== expect) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch (e) {
    return null;
  }
}

function isAdminId(env, me) {
  const list = String(env.ADMIN_OSU_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length) return false;
  const id = String(me && me.id !== undefined ? me.id : me);
  const name = String((me && me.username) || '').toLowerCase();
  return list.some(x => x === id || (!!name && x.toLowerCase() === name));
}

function isSessionAdmin(session) {
  return !!(session && session.role !== 'mapper');
}

const REQUEST_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
function parseRequestChannel(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return (s && s !== 'all' && REQUEST_SLUG_RE.test(s)) ? s : '';
}

// ---------------------------------------------------------------- osu! OAuth
async function handleLogin(req, env) {
  if (env.LOCAL_ADMIN !== '1') {
    const rl = await rateLimit(env, 'login', clientIp(req));
    if (rl) return tooMany(rl);
  }

  if (!env.OSU_CLIENT_ID) {
    return new Response('osu! sign-in is not configured on this site (OSU_CLIENT_ID missing) — anonymous read-only for now.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
  const reqUrl = new URL(req.url);
  const origin = reqUrl.origin;
  const isHttps = reqUrl.protocol === 'https:';
  const reqCh = parseRequestChannel(reqUrl.searchParams.get('request'));
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const state = reqCh ? `${nonce}.${reqCh}` : nonce;

  const url = new URL('https://osu.ppy.sh/oauth/authorize');
  url.searchParams.set('client_id', env.OSU_CLIENT_ID);
  url.searchParams.set('redirect_uri', origin + '/api/osu/callback');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'public identify');
  url.searchParams.set('state', state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: url.toString(),
      'Set-Cookie': cookie(COOKIE_STATE, state, { maxAge: 600, secure: isHttps })
    }
  });
}

async function handleCallback(req, env) {
  const url = new URL(req.url);
  const origin = url.origin;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookieState = parseCookies(req)[COOKIE_STATE];

  if (!code || !state || !cookieState || state !== cookieState) {
    return new Response(null, { status: 302, headers: { Location: '/?denied=state' } });
  }

  const tokenRes = await fetch('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: env.OSU_CLIENT_ID,
      client_secret: env.OSU_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: origin + '/api/osu/callback'
    })
  });
  if (!tokenRes.ok) return new Response(null, { status: 302, headers: { Location: '/?denied=token' } });

  const token = await tokenRes.json();
  const meRes = await fetch('https://osu.ppy.sh/api/v2/me', {
    headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/json' }
  });
  if (!meRes.ok) return new Response(null, { status: 302, headers: { Location: '/?denied=me' } });

  const me = await meRes.json();
  const admin = isAdminId(env, me);
  const reqCh = parseRequestChannel((state.split('.')[1] || ''));
  const mapperLoc = '/?auth=mapper' + (reqCh ? '&request=' + reqCh : '');

  const session = await signSession(env, {
    uid: String(me.id),
    name: me.username,
    avatar: me.avatar_url || '',
    role: admin ? 'admin' : 'mapper',
    exp: Date.now() + 30 * 24 * 3600 * 1000
  });

  const headers = new Headers({ Location: admin ? '/?auth=ok' : mapperLoc });
  headers.append('Set-Cookie', cookie(COOKIE_ADMIN, session, { maxAge: 30 * 24 * 3600, secure: url.protocol === 'https:' }));
  headers.append('Set-Cookie', cookie(COOKIE_STATE, '', { maxAge: -1, secure: url.protocol === 'https:' }));
  return new Response(null, { status: 302, headers });
}

// ---------------------------------------------------------------- 限流
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const READ_FNS = new Set([
  'apiBootstrap',
  'apiGetConfig',
  'apiGetTags',
  'apiGetColumns',
  'apiLoadCards',
  'apiGetLinkedUser',
  'apiGetUi',
  'apiGetPrefs',
  'apiGetRequestForms',
  'apiGetAuthUrl',
  'apiListRequests'
]);

const LIMITS = {
  read: { limit: 300, window: 60 },
  write: { limit: 40, window: 60 },
  login: { limit: 12, window: 60 },
  request: { limit: 10, window: 600 }
};

function clientIp(req) {
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'local';
}

async function rateLimit(env, kind, ip) {
  const rule = LIMITS[kind];
  if (!rule || !env.DB) return null;
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / rule.window);
  const key = `${kind}:${ip}:${bucket}`;
  const exp = (bucket + 1) * rule.window + 60;
  try {
    const [, sel] = await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO rate_limit (key, count, exp) VALUES (?, 1, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET count = count + 1'
      ).bind(key, exp),
      env.DB.prepare('SELECT count FROM rate_limit WHERE key = ?').bind(key)
    ]);
    const count = Number((sel && sel.results && sel.results[0] && sel.results[0].count) || 1);
    if (count > rule.limit) {
      return { retryAfter: (bucket + 1) * rule.window - now, limit: rule.limit, count };
    }
  } catch (e) {
    console.error('[ratelimit]', e && e.message || e);
  }
  return null;
}

function tooMany(info) {
  return json({ ok: false, error: `Too many requests — try again in ${info.retryAfter}s` }, 429, {
    'Retry-After': String(info.retryAfter)
  });
}

// ---------------------------------------------------------------- 状态
async function handleStatus(env) {
  const t0 = Date.now();
  const ver = env.BUILD || null;
  try {
    const row = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM cards WHERE deleted_at IS NULL AND column_id != '__PENDING__') AS cards,
              (SELECT COUNT(*) FROM cards WHERE deleted_at IS NOT NULL) AS trashed,
              (SELECT COUNT(*) FROM board_columns) AS columns,
              (SELECT COUNT(*) FROM tags) AS tags`
    ).first();
    return json({ ok: true, db: 'ok', ...row, ms: Date.now() - t0, ver, t: Date.now() }, 200, {
      'Cache-Control': 'no-store'
    });
  } catch (e) {
    console.error('[status]', e && e.message || e);
    return json({ ok: false, db: 'error', error: String((e && e.message) || e), ms: Date.now() - t0 }, 503, {
      'Cache-Control': 'no-store'
    });
  }
}

// ---------------------------------------------------------------- 备份
function backupKey(d = new Date()) {
  return 'backup/' + d.toISOString().slice(0, 10) + '.json';
}

async function dumpBackup(env) {
  const [cards, columns, tags, settings] = await Promise.all([
    env.DB.prepare('SELECT * FROM cards ORDER BY column_id, sort').all(),
    env.DB.prepare('SELECT * FROM board_columns ORDER BY sort').all(),
    env.DB.prepare('SELECT * FROM tags ORDER BY sort').all(),
    env.DB.prepare("SELECT * FROM settings WHERE key != 'osu_app_token'").all()
  ]);
  return {
    at: new Date().toISOString(),
    build: env.BUILD || null,
    counts: {
      cards: cards.results.filter(r => !r.deleted_at).length,
      trashed: cards.results.filter(r => !!r.deleted_at).length,
      columns: columns.results.length,
      tags: tags.results.length,
      settings: settings.results.length
    },
    cards: cards.results,
    columns: columns.results,
    tags: tags.results,
    settings: settings.results
  };
}

async function runBackup(env, note) {
  const data = await dumpBackup(env);
  data.note = note || 'cron';
  const key = backupKey();
  if (env.BACKUPS) {
    await env.BACKUPS.put(key, JSON.stringify(data), { expirationTtl: 14 * 24 * 3600 });
    await env.BACKUPS.put('backup/latest.json', JSON.stringify(data));
  }
  try {
    await env.DB.prepare('DELETE FROM rate_limit WHERE exp < ?').bind(Math.floor(Date.now() / 1000)).run();
  } catch (e) {
    console.error('[backup-clean]', (e && e.message) || e);
  }
  return { key, counts: data.counts, at: data.at };
}

async function handleBackup(req, env) {
  const session = await readSession(req, env);
  if (!(env.LOCAL_ADMIN === '1' || isSessionAdmin(session))) {
    return json({ ok: false, error: 'Admin only' }, 401);
  }
  const url = new URL(req.url);
  if (url.searchParams.get('run') === '1') {
    return json({ ok: true, ...(await runBackup(env, 'manual')) });
  }
  const raw = env.BACKUPS ? await env.BACKUPS.get('backup/latest.json') : null;
  if (!raw) return json({ ok: false, error: 'No backup yet' }, 404);
  return new Response(raw, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="bnlog-backup-latest.json"',
      'Cache-Control': 'no-store'
    }
  });
}

// ---------------------------------------------------------------- RPC
async function handleRpc(req, env) {
  const tooBig = Number(req.headers.get('content-length') || 0);
  if (tooBig && tooBig > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'Request body too large (8 MB limit)' }, 413);
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ ok: false, error: 'Request body is not valid JSON' }, 400);
  }
  if (!body || !body.fn) return json({ ok: false, error: 'Missing fn' }, 400);

  const fn = handlers[body.fn];
  if (!fn) return json({ ok: false, error: 'Unknown endpoint: ' + body.fn }, 404);

  const kind = body.fn === 'apiSubmitRequest' ? 'request' : (READ_FNS.has(body.fn) ? 'read' : 'write');
  const session = await readSession(req, env);
  const localAdmin = env.LOCAL_ADMIN === '1';
  const isAdmin = localAdmin || isSessionAdmin(session);
  const isVerified = localAdmin || !!session;

  if (!isAdmin) {
    const rl = await rateLimit(env, kind, clientIp(req));
    if (rl) return tooMany(rl);
  }

  const ctx = {
    env,
    db: env.DB,
    session,
    isAdmin,
    isVerified,
    ip: clientIp(req)
  };

  try {
    const data = await fn(ctx, ...(Array.isArray(body.args) ? body.args : []));
    return json({ ok: true, data });
  } catch (e) {
    const status = e && e.status ? e.status : 400;
    if (status >= 500) console.error('[rpc]', body.fn, e && e.stack || e);
    return json({ ok: false, error: (e && e.message) || String(e) }, status);
  }
}

// ---------------------------------------------------------------- 安全头
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join('; ');

function applySecurityHeaders(headers, isHttps) {
  const set = (k, v) => { if (!headers.has(k)) headers.set(k, v); };
  set('Content-Security-Policy', CSP);
  set('X-Content-Type-Options', 'nosniff');
  set('Referrer-Policy', 'strict-origin-when-cross-origin');
  set('X-Frame-Options', 'DENY');
  set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (isHttps) set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return headers;
}

function finish(resp, url) {
  const headers = applySecurityHeaders(new Headers(resp.headers), url.protocol === 'https:');
  const noBody = resp.status === 101 || resp.status === 204 || resp.status === 205 || resp.status === 304;
  return new Response(noBody ? null : resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers
  });
}

// ---------------------------------------------------------------- 错误页
function errorPage(status, message) {
  const title = status === 404 ? 'Page not found' : 'Something went wrong';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${status} · ${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1115;color:#e6e8eb;
font:15px/1.6 -apple-system,"Segoe UI",sans-serif}
.box{max-width:440px;padding:32px;text-align:center}
h1{margin:0 0 8px;font-size:44px;letter-spacing:-.02em;color:#fff}
p{margin:0 0 20px;color:#9aa0a6}
a{display:inline-block;padding:8px 16px;border-radius:999px;background:#3b6cf6;color:#fff;text-decoration:none}</style>
</head><body><div class="box"><h1>${status}</h1><p>${message}</p><a href="/">Back to the board</a></div></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function wantsJson(req, url) {
  return url.pathname.startsWith('/api/') || (req.headers.get('accept') || '').includes('application/json');
}

// ---------------------------------------------------------------- 入口
async function handleRequest(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;

  const canonical = env.CANONICAL_HOST || '';
  if (canonical && url.hostname.endsWith('.workers.dev') && url.hostname !== canonical) {
    return Response.redirect(`https://${canonical}${url.pathname}${url.search}`, 302);
  }

  if (path === '/api/health') return json({ ok: true, t: Date.now() });
  if (path === '/api/status') return await handleStatus(env);
  if (path === '/api/backup') return await handleBackup(req, env);
  if (path === '/api/rpc' && req.method === 'POST') return await handleRpc(req, env);
  if (path === '/api/osu/login') return await handleLogin(req, env);
  if (path === '/api/osu/callback') return await handleCallback(req, env);
  if (path === '/api/osu/logout') {
    const isHttps = url.protocol === 'https:';
    const headers = new Headers({ Location: '/' });
    headers.append('Set-Cookie', cookie(COOKIE_ADMIN, '', { maxAge: -1, secure: isHttps }));
    headers.append('Set-Cookie', cookie(COOKIE_STATE, '', { maxAge: -1, secure: isHttps }));
    return new Response(null, { status: 302, headers });
  }
  if (path.startsWith('/api/')) {
    return json({ ok: false, error: 'Unknown endpoint: ' + path }, 404);
  }

  if (env.ASSETS) {
    const res = await env.ASSETS.fetch(req);
    if (res.status === 404 && !/\.[a-z0-9]+$/i.test(path)) {
      return errorPage(404, 'Nothing lives at this address.');
    }
    return res;
  }
  return errorPage(404, 'Nothing lives at this address.');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      return finish(await handleRequest(req, env), url);
    } catch (e) {
      console.error('[fatal]', e && e.stack || e);
      if (wantsJson(req, url)) return finish(json({ ok: false, error: (e && e.message) || 'internal error' }, 500), url);
      return finish(errorPage(500, 'The server hit an error and logged it. Please try again.'), url);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const r = await runBackup(env, 'cron:' + (event.cron || 'manual'));
        console.log('[backup] ok', JSON.stringify(r));
      } catch (e) {
        console.error('[backup] fail', (e && e.stack) || e);
      }
    })());
  }
};
