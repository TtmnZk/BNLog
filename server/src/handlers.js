/**
 * ============================================================================
 *  BN log — 业务 RPC 接口实现
 *  每个 handler 签名：(ctx, ...args) => data
 *  ctx = { env, db, session, isAdmin, ip }
 * ============================================================================
 */

import { fail } from './http.js';

// ---------------------------------------------------------------- 常量
const FIELD_COLUMN = { column: 'column_id', status: 'status', secondBn: 'second_bn', memo: 'memo' };
const DEFAULT_STATUS = 'Pending';
const INBOX = 'Inbox';
const PENDING = '__PENDING__';
const REQUEST_FORMS_KEY = 'request_forms';
const REQUEST_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_REQUEST_FORMS = 20;
const MAX_FORM_BANNER_LEN = 220000;
const MAX_FORMS_JSON_BYTES = 750000;
const DEFAULT_OPEN_SOURCE_FORMS = [
  {
    id: 'general',
    title: 'Special Request',
    subtitle: 'Link-only beatmap request · 1 per 24h',
    banner: '',
    accent: '',
    rules: 'Paste a valid osu! beatmapset link below.\nThis form is strictly link-only with a 24-hour cooldown per mapper.',
    refLabel: '',
    refUrl: '',
    tagLabel: '',
    tags: [],
    minLengthSec: 0,
    enabled: true
  }
];
const MAPPER_COOLDOWN_SEC = 24 * 3600;
const MAX_BULK = 500;
const D1_CHUNK = 80; // Cloudflare D1 单条语句绑定参数上限 100，按 80 分片留足余量
const OSU_MIN_INTERVAL_MS = 1200;           // <= 50 req/min（低于官方 60 req/min 限制）
const SYNC_FRESH_MS = 10 * 60 * 1000;       // 批量同步跳过 10 分钟内刚同步过的卡片
const CARD_REFRESH_COOLDOWN_MS = 60 * 1000; // 单卡刷新冷却：60 秒
const OSU_MAX_RETRIES = 2;                  // 单次请求遇到 429 最多指数退避重试 2 次
const OSU_MAX_RETRY_WAIT_MS = 12000;        // Worker 单批内单次退避等待上限
const OSU_TOKEN_KEY = 'osu_app_token';

function cdKey(uid) {
  return 'mapper_req_cd:' + String(uid);
}

async function getMapperCooldown(db, uid) {
  if (!uid) return { active: false, nextRequestAt: 0, waitSec: 0 };
  const row = await db.prepare('SELECT exp FROM rate_limit WHERE key = ?').bind(cdKey(uid)).first();
  const exp = Number(row && row.exp) || 0;
  const now = Math.floor(Date.now() / 1000);
  if (exp > now) {
    return { active: true, nextRequestAt: exp * 1000, waitSec: exp - now };
  }
  return { active: false, nextRequestAt: 0, waitSec: 0 };
}

function formatWait(sec) {
  const mins = Math.max(1, Math.ceil(Number(sec || 0) / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

// ---------------------------------------------------------------- 通用
function requireAdmin(ctx) {
  if (!ctx.isAdmin) fail('Admin only — sign in with osu! first', 401);
}

function parseId(input) {
  const s = String(input == null ? '' : input).trim();
  const m = s.match(/beatmapsets\/(\d+)/) || s.match(/^(\d+)$/);
  return m ? m[1] : null;
}

/** 严格只接受纯 osu! beatmapset URL，禁止附带任何多余字符或对话文字 */
function parseStrictBeatmapUrl(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s || /\s/.test(s)) fail('Paste a valid osu! beatmapset link only (no extra text).', 400);
  const m = s.match(/^https?:\/\/(?:osu|old)\.ppy\.sh\/(?:beatmapsets|s)\/(\d+)(?:[#/?][^\s]*)?$/i);
  if (!m) fail('Paste a valid osu! beatmapset link only (https://osu.ppy.sh/beatmapsets/...).', 400);
  return m[1];
}

function parseData(raw) {
  try {
    const p = JSON.parse(raw || '{}');
    if (Array.isArray(p)) return { diffs: p, genre: 'Unknown', lang: 'Unknown', submitted: '', plays: null, favs: null, syncedAt: 0, reqBy: '', reqUid: '', reqAt: '', reqChannel: '', reqGenre: '' };
    return {
      diffs: Array.isArray(p.diffs) ? p.diffs : [],
      genre: p.genre || 'Unknown',
      lang: p.lang || 'Unknown',
      submitted: p.submitted || '',
      plays: (p.plays !== undefined && p.plays !== null && Number.isFinite(Number(p.plays))) ? Number(p.plays) : null,
      favs: (p.favs !== undefined && p.favs !== null && Number.isFinite(Number(p.favs))) ? Number(p.favs) : null,
      syncedAt: (p.syncedAt !== undefined && Number.isFinite(Number(p.syncedAt))) ? Number(p.syncedAt) : 0,
      reqBy: p.reqBy ? String(p.reqBy) : '',
      reqUid: p.reqUid ? String(p.reqUid) : '',
      reqAt: p.reqAt ? String(p.reqAt) : '',
      reqChannel: p.reqChannel ? String(p.reqChannel) : '',
      reqGenre: p.reqGenre ? String(p.reqGenre) : ''
    };
  } catch (e) {
    return { diffs: [], genre: 'Unknown', lang: 'Unknown', submitted: '', plays: null, favs: null, syncedAt: 0, reqBy: '', reqUid: '', reqAt: '', reqChannel: '', reqGenre: '' };
  }
}

function extractReqMeta(d) {
  return (d && d.reqBy) ? {
    reqBy: d.reqBy,
    reqUid: d.reqUid,
    reqAt: d.reqAt,
    reqChannel: d.reqChannel,
    reqGenre: d.reqGenre
  } : null;
}

function serializeSetData(set, reqMeta, syncedAt = Date.now()) {
  const out = {
    diffs: set.diffs,
    genre: set.meta.genre,
    lang: set.meta.lang,
    submitted: set.submittedDate || null,
    plays: set.playCount,
    favs: set.favouriteCount,
    syncedAt: Number(syncedAt) || Date.now()
  };
  if (reqMeta && reqMeta.reqBy) {
    out.reqBy = String(reqMeta.reqBy);
    out.reqUid = String(reqMeta.reqUid || '');
    out.reqAt = String(reqMeta.reqAt || '');
    if (reqMeta.reqChannel) out.reqChannel = String(reqMeta.reqChannel);
    if (reqMeta.reqGenre) out.reqGenre = String(reqMeta.reqGenre);
  }
  return JSON.stringify(out);
}

function rowToCard(r, isAdmin) {
  const d = parseData(r.data);
  return {
    id: String(r.id),
    title: r.title || '',
    coverUrl: r.cover || '',
    diffs: d.diffs,
    genre: d.genre,
    lang: d.lang,
    category: r.column_id || INBOX,
    url: r.url || '',
    bnStatus: r.status || DEFAULT_STATUS,
    host: r.host || 'Unknown',
    secondBn: r.second_bn || 'Open',
    memo: isAdmin ? (r.memo || '') : '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || '',
    deletedAt: r.deleted_at || '',
    submitted: d.submitted || '',
    playCount: d.plays,
    favouriteCount: d.favs,
    requestedBy: isAdmin ? d.reqBy : '',
    requestedById: isAdmin ? d.reqUid : '',
    requestedAt: isAdmin ? d.reqAt : '',
    reqChannel: isAdmin ? d.reqChannel : '',
    reqGenre: isAdmin ? d.reqGenre : ''
  };
}

function chunkList(list, size = D1_CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function sumChanges(results) {
  if (!Array.isArray(results)) return 0;
  return results.reduce((n, r) => n + (Number(r && (r.meta ? r.meta.changes : r.changes)) || 0), 0);
}

async function allCards(ctx) {
  const res = await ctx.db.prepare(
    `SELECT id,title,cover,data,column_id,url,status,host,second_bn,memo,created_at,updated_at,deleted_at
     FROM cards WHERE deleted_at IS NULL AND column_id != ? ORDER BY column_id, sort, id`
  ).bind(PENDING).all();
  return (res.results || []).map(r => rowToCard(r, ctx.isAdmin));
}

async function getCard(ctx, id, includeDeleted = false) {
  const sql = includeDeleted
    ? (ctx.isAdmin ? 'SELECT * FROM cards WHERE id = ?' : 'SELECT * FROM cards WHERE id = ? AND column_id != ?')
    : (ctx.isAdmin ? 'SELECT * FROM cards WHERE id = ? AND deleted_at IS NULL' : 'SELECT * FROM cards WHERE id = ? AND deleted_at IS NULL AND column_id != ?');
  const stmt = ctx.db.prepare(sql);
  const r = ctx.isAdmin ? await stmt.bind(String(id)).first() : await stmt.bind(String(id), PENDING).first();
  return r ? rowToCard(r, ctx.isAdmin) : null;
}

async function maxSort(db, columnId) {
  const r = await db.prepare(
    'SELECT COALESCE(MAX(sort), 0) AS m FROM cards WHERE column_id = ? AND deleted_at IS NULL'
  ).bind(columnId).first();
  return Number(r && r.m) || 0;
}

/** 单次查询 + 内存按列序分组，取代原来的 2+N 次串行往返 */
async function orderedIds(ctx) {
  const [colsRes, cardsRes] = await Promise.all([
    ctx.db.prepare('SELECT id FROM board_columns ORDER BY sort, id').all(),
    ctx.db.prepare('SELECT id, column_id FROM cards WHERE deleted_at IS NULL AND column_id != ? ORDER BY column_id, sort, id').bind(PENDING).all()
  ]);
  const buckets = new Map([[INBOX, []]]);
  for (const c of colsRes.results || []) buckets.set(String(c.id), []);
  for (const r of cardsRes.results || []) {
    const col = buckets.has(r.column_id) ? r.column_id : INBOX;
    buckets.get(col).push(String(r.id));
  }
  const ids = [];
  for (const list of buckets.values()) ids.push(...list);
  return ids;
}

async function getSetting(ctx, key, fallback) {
  const r = await ctx.db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : fallback;
}

async function setSetting(ctx, key, value) {
  await ctx.db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).bind(key, String(value)).run();
}

// ---------------------------------------------------------------- osu! API
let tokenCache = { token: '', exp: 0 };

function sleep(ms) {
  return new Promise(r => setTimeout(r, Math.max(0, ms)));
}

function parseRetryAfterMs(headerVal, attempt = 0) {
  const fallback = 2000 * Math.pow(2, attempt);
  if (headerVal != null && String(headerVal).trim() !== '') {
    const raw = String(headerVal).trim();
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      return Math.max(1000, Math.ceil(Number(raw) * 1000));
    }
    const ts = Date.parse(raw);
    if (Number.isFinite(ts)) {
      return Math.max(1000, ts - Date.now());
    }
  }
  return fallback;
}

function rateLimitError(retryMs) {
  const err = new Error('osu! API rate limit reached (429)');
  err.status = 429;
  err.code = 'OSU_RATE_LIMIT';
  err.retryAfter = Math.max(1, Math.ceil((Number(retryMs) || 10000) / 1000));
  return err;
}

async function osuFetch(url, init, opts = {}) {
  const maxRetries = opts.maxRetries ?? OSU_MAX_RETRIES;
  const deadline = Number(opts.deadline) || 0;
  const fetchImpl = opts.fetchImpl || fetch;
  const sleepImpl = opts.sleepImpl || sleep;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetchImpl(url, init);
    if (res.status !== 429) return res;
    const headerVal = res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : null;
    const retryMs = parseRetryAfterMs(headerVal, attempt);
    if (attempt >= maxRetries || retryMs > OSU_MAX_RETRY_WAIT_MS || (deadline && Date.now() + retryMs + 1500 > deadline)) {
      throw rateLimitError(retryMs);
    }
    await sleepImpl(retryMs);
  }
  throw rateLimitError(OSU_MAX_RETRY_WAIT_MS);
}

async function clearOsuToken(db) {
  tokenCache = { token: '', exp: 0 };
  if (!db) return;
  try {
    await db.prepare('DELETE FROM settings WHERE key = ?').bind(OSU_TOKEN_KEY).run();
  } catch {}
}

async function osuToken(env, db, opts = {}) {
  const now = Date.now();
  if (tokenCache.token && tokenCache.exp > now + 60000) return tokenCache.token;

  if (db) {
    try {
      const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(OSU_TOKEN_KEY).first();
      if (row && row.value) {
        const parsed = JSON.parse(row.value);
        if (parsed && parsed.token && Number(parsed.exp) > now + 60000) {
          tokenCache = { token: String(parsed.token), exp: Number(parsed.exp) };
          return tokenCache.token;
        }
      }
    } catch {}
  }

  const res = await osuFetch('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: env.OSU_CLIENT_ID,
      client_secret: env.OSU_CLIENT_SECRET,
      grant_type: 'client_credentials',
      scope: 'public'
    })
  }, opts);
  if (!res.ok) fail('osu! token request failed (' + res.status + ')', 502);

  const j = await res.json();
  tokenCache = { token: j.access_token, exp: now + (Number(j.expires_in) || 86400) * 1000 };
  if (db) {
    try {
      await db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).bind(OSU_TOKEN_KEY, JSON.stringify(tokenCache)).run();
    } catch {}
  }
  return tokenCache.token;
}

function mapBeatmapset(bs) {
  const covers = bs.covers || {};
  const diffs = (bs.beatmaps || []).slice()
    .sort((a, b) => (Number(a.difficulty_rating) || 0) - (Number(b.difficulty_rating) || 0))
    .map(d => ({
      id: d.id || 0,
      version: d.version || 'Normal',
      star: Number(d.difficulty_rating) || 0,
      cs: Number(d.cs) || 0,
      ar: Number(d.ar) || 0,
      od: Number(d.accuracy) || 0,
      hp: Number(d.drain) || 0,
      bpm: Number(d.bpm) || 0,
      length: Number(d.total_length) || 0
    }));

  return {
    id: String(bs.id),
    title: (bs.artist || '') + ' - ' + (bs.title || ''),
    creator: bs.creator || 'Unknown',
    coverUrl: covers['cover@2x'] || covers['cover'] || covers['list@2x'] ||
      ('https://assets.ppy.sh/beatmaps/' + bs.id + '/covers/cover@2x.jpg'),
    diffs,
    meta: {
      genre: (bs.genre && bs.genre.name) || 'Unspecified',
      lang: (bs.language && bs.language.name) || 'Unspecified'
    },
    status: bs.status || '',
    rankedDate: bs.ranked_date || bs.submitted_date || null,
    submittedDate: bs.submitted_date || null,
    playCount: Number(bs.play_count) || 0,
    favouriteCount: Number(bs.favourite_count) || 0
  };
}

async function fetchBeatmapset(env, input, opts = {}) {
  const id = parseId(input);
  if (!id) fail('Could not find a beatmapset id in: ' + input);
  const token = await osuToken(env, opts.db, opts);
  const url = 'https://osu.ppy.sh/api/v2/beatmapsets/' + id;
  let res = await osuFetch(url, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
  }, opts);
  if (res.status === 401 && opts.db) {
    await clearOsuToken(opts.db);
    const fresh = await osuToken(env, opts.db, opts);
    res = await osuFetch(url, {
      headers: { Authorization: 'Bearer ' + fresh, Accept: 'application/json' }
    }, opts);
  }
  if (!res.ok) fail('Beatmap lookup failed (' + res.status + '): ' + id, 502);
  return mapBeatmapset(await res.json());
}

function pageUrl(set) {
  const first = (set.diffs[0] || {}).id;
  return 'https://osu.ppy.sh/beatmapsets/' + set.id + (first ? '#osu/' + first : '');
}

// ================================================================ 读接口
async function apiBootstrap(ctx) {
  const pendingPromise = ctx.isAdmin
    ? ctx.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE column_id = ? AND deleted_at IS NULL').bind(PENDING).first()
    : Promise.resolve({ n: 0 });
  const cdPromise = (!ctx.isAdmin && ctx.session && ctx.session.uid)
    ? getMapperCooldown(ctx.db, ctx.session.uid)
    : Promise.resolve({ nextRequestAt: 0 });
  const [bgConfig, uiConfig, tags, columns, cards, linkedUser, pendingRow, cdInfo, rf] = await Promise.all([
    apiGetBg(ctx),
    apiGetUi(ctx),
    apiGetTags(ctx),
    apiGetColumns(ctx),
    allCards(ctx),
    apiGetLinkedUser(ctx),
    pendingPromise,
    cdPromise,
    loadRequestForms(ctx)
  ]);

  return {
    perm: {
      isAdmin: ctx.isAdmin,
      verified: !!ctx.isVerified,
      role: ctx.isAdmin ? 'admin' : (ctx.session ? 'mapper' : 'guest'),
      local: !!(ctx.env && ctx.env.LOCAL_ADMIN === '1'),
      user: ctx.session ? ctx.session.name : (ctx.isAdmin ? 'Local' : 'Guest'),
      avatar: (ctx.session && ctx.session.avatar) || '',
      nextRequestAt: Number(cdInfo && cdInfo.nextRequestAt) || 0
    },
    pendingCount: Number(pendingRow && pendingRow.n) || 0,
    bgConfig,
    uiConfig,
    tags,
    columns,
    cards,
    linkedUser,
    requestForms: visibleRequestForms(ctx, rf.forms),
    requestFormsVer: rf._t
  };
}

async function apiGetConfig(ctx) {
  const [bgConfig, uiConfig, tags] = await Promise.all([
    apiGetBg(ctx),
    apiGetUi(ctx),
    apiGetTags(ctx)
  ]);
  return {
    bgConfig,
    uiConfig,
    tags,
    isAdmin: ctx.isAdmin,
    user: ctx.session ? ctx.session.name : (ctx.isAdmin ? 'Local' : 'Guest')
  };
}

async function apiGetTags(ctx) {
  const res = await ctx.db.prepare('SELECT name, color FROM tags ORDER BY sort, name').all();
  return (res.results || []).map(r => ({ name: r.name, color: r.color }));
}

async function apiGetColumns(ctx) {
  const res = await ctx.db.prepare('SELECT id, name FROM board_columns ORDER BY sort, id').all();
  return (res.results || []).map(r => ({ id: r.id, name: r.name }));
}

async function apiLoadCards(ctx) {
  return allCards(ctx);
}

async function apiGetLinkedUser(ctx) {
  if (ctx.session) {
    return {
      id: String(ctx.session.uid),
      username: ctx.session.name,
      role: ctx.isAdmin ? 'admin' : 'mapper',
      avatar: ctx.session.avatar || ''
    };
  }
  if (ctx.isAdmin) return { id: 'local', username: 'Local', role: 'admin', avatar: '' };
  return { id: '', username: '' };
}

function apiGetAuthUrl() {
  return '/api/osu/login';
}

// ================================================================ 写接口
async function apiAddCardEx(ctx, url) {
  requireAdmin(ctx);

  const id = parseId(url);
  if (!id) fail('Invalid link — expected something like https://osu.ppy.sh/beatmapsets/1234567');

  const existing = await ctx.db.prepare('SELECT id, deleted_at FROM cards WHERE id = ?').bind(id).first();
  if (existing && !existing.deleted_at) {
    return { card: await getCard(ctx, id), duplicate: true };
  }

  const set = await fetchBeatmapset(ctx.env, id, { db: ctx.db });
  const sort = (await maxSort(ctx.db, INBOX)) + 10;

  if (existing && existing.deleted_at) {
    // 回收站里已有这张卡：恢复到 Inbox 并刷新元数据
    await ctx.db.prepare(
      `UPDATE cards SET title = ?, cover = ?, data = ?, column_id = ?, url = ?, host = ?, sort = ?,
        deleted_at = NULL, updated_at = datetime('now') WHERE id = ?`
    ).bind(
      set.title, set.coverUrl, serializeSetData(set), INBOX, pageUrl(set), set.creator, sort, set.id
    ).run();
    return { card: await getCard(ctx, set.id), duplicate: false, restored: true };
  }

  await ctx.db.prepare(
    `INSERT INTO cards (id, title, cover, data, column_id, url, status, host, second_bn, memo, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    set.id, set.title, set.coverUrl, serializeSetData(set),
    INBOX, pageUrl(set), DEFAULT_STATUS, set.creator, 'Open', '', sort
  ).run();

  return { card: await getCard(ctx, set.id), duplicate: false };
}

async function apiAddCard(ctx, url) {
  return (await apiAddCardEx(ctx, url)).card;
}

async function apiUpdateField(ctx, id, field, value) {
  requireAdmin(ctx);
  const col = FIELD_COLUMN[field];
  if (!col) fail('Unknown field type: ' + field);

  let v = String(value == null ? '' : value);
  if (col === 'memo' && v.length > 5000) v = v.slice(0, 5000);
  if (col === 'second_bn' && !v.trim()) v = 'None';

  const res = await ctx.db.prepare(
    `UPDATE cards SET ${col} = ?, updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`
  ).bind(v, String(id)).run();

  return !!(res && (res.meta ? res.meta.changes : res.changes));
}

/** 软删除：打上 deleted_at 时间戳进入回收站 */
async function apiDeleteCard(ctx, id) {
  requireAdmin(ctx);
  const res = await ctx.db.prepare(
    `UPDATE cards SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`
  ).bind(String(id)).run();
  return !!(res && (res.meta ? res.meta.changes : res.changes));
}

async function apiListTrash(ctx) {
  requireAdmin(ctx);
  const res = await ctx.db.prepare(
    'SELECT id,title,cover,data,column_id,url,status,host,second_bn,memo,created_at,updated_at,deleted_at ' +
    'FROM cards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id'
  ).all();
  return (res.results || []).map(r => rowToCard(r, true));
}

async function apiRestoreCards(ctx, ids) {
  requireAdmin(ctx);
  const list = normalizeIds(ids);
  if (!list.length) fail('No cards selected');

  const stmts = chunkList(list).map(part =>
    ctx.db.prepare(
      `UPDATE cards SET deleted_at = NULL,
        column_id = CASE WHEN column_id = ? THEN ? ELSE column_id END,
        updated_at = datetime('now')
       WHERE deleted_at IS NOT NULL AND id IN (${placeholders(part.length)})`
    ).bind(PENDING, INBOX, ...part)
  );
  const results = await ctx.db.batch(stmts);
  return { ok: true, restored: sumChanges(results) };
}

async function apiPurgeTrash(ctx, ids) {
  requireAdmin(ctx);
  if (Array.isArray(ids) && ids.length > 0) {
    const list = normalizeIds(ids);
    const stmts = chunkList(list).map(part =>
      ctx.db.prepare(
        `DELETE FROM cards WHERE deleted_at IS NOT NULL AND id IN (${placeholders(part.length)})`
      ).bind(...part)
    );
    const results = await ctx.db.batch(stmts);
    return { ok: true, purged: sumChanges(results) };
  }
  const res = await ctx.db.prepare('DELETE FROM cards WHERE deleted_at IS NOT NULL').run();
  return { ok: true, purged: Number(res && (res.meta ? res.meta.changes : res.changes)) || 0 };
}

async function apiRefreshCard(ctx, id) {
  requireAdmin(ctx);
  const row = await ctx.db.prepare('SELECT id, url, column_id, data FROM cards WHERE id = ? AND deleted_at IS NULL').bind(String(id)).first();
  if (!row) fail('Card not found: ' + id, 404);

  const prevData = parseData(row.data);
  if (prevData.syncedAt > 0 && Date.now() - prevData.syncedAt < CARD_REFRESH_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((CARD_REFRESH_COOLDOWN_MS - (Date.now() - prevData.syncedAt)) / 1000));
    fail(`This beatmap was just refreshed. Please wait ${waitSec}s before refreshing again.`, 429);
  }
  const reqMeta = extractReqMeta(prevData);
  const set = await fetchBeatmapset(ctx.env, row.url || row.id, { db: ctx.db });
  await ctx.db.prepare(
    `UPDATE cards SET title = ?, cover = ?, data = ?, url = ?, host = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).bind(
    set.title, set.coverUrl, serializeSetData(set, reqMeta), pageUrl(set), set.creator, row.id
  ).run();

  return {
    id: set.id, title: set.title, coverUrl: set.coverUrl, url: pageUrl(set),
    diffs: set.diffs, genre: set.meta.genre, lang: set.meta.lang, host: set.creator,
    submitted: set.submittedDate || '', playCount: set.playCount, favouriteCount: set.favouriteCount
  };
}

async function apiReorderCard(ctx, cardId, targetColId, nextCardId) {
  requireAdmin(ctx);

  const cid = String(cardId);
  const target = String(targetColId || INBOX);
  const row = await ctx.db.prepare('SELECT id FROM cards WHERE id = ? AND deleted_at IS NULL').bind(cid).first();
  if (!row) fail('Card not found: ' + cardId, 404);

  let newSort;
  if (nextCardId) {
    const next = await ctx.db.prepare('SELECT sort FROM cards WHERE id = ? AND deleted_at IS NULL').bind(String(nextCardId)).first();
    if (next) {
      const prev = await ctx.db.prepare(
        'SELECT COALESCE(MAX(sort), 0) AS m FROM cards WHERE column_id = ? AND sort < ? AND id <> ? AND deleted_at IS NULL'
      ).bind(target, next.sort, cid).first();
      newSort = Number(prev.m) > 0 ? (Number(prev.m) + Number(next.sort)) / 2 : Number(next.sort) - 1;
    }
  }
  if (newSort == null) newSort = (await maxSort(ctx.db, target)) + 10;

  await ctx.db.prepare(
    `UPDATE cards SET column_id = ?, sort = ?, updated_at = datetime('now') WHERE id = ?`
  ).bind(target, newSort, cid).run();

  return { ok: true, columnId: target, order: await orderedIds(ctx) };
}

/** 单列一键重排（C9 橱窗内按星级/时间/状态/标题排序）：按 80 条分片原子更新 sort */
async function apiReorderColumn(ctx, colId, orderedCardIds) {
  requireAdmin(ctx);
  const target = String(colId || '').trim();
  if (!target) fail('Missing target column');
  if (target !== INBOX) {
    const c = await ctx.db.prepare('SELECT id FROM board_columns WHERE id = ?').bind(target).first();
    if (!c) fail('Target column not found: ' + target);
  }
  const list = normalizeIds(orderedCardIds);
  if (!list.length) return { ok: true, updated: 0, order: await orderedIds(ctx) };

  let updated = 0;
  let sort = 10;
  for (const part of chunkList(list)) {
    const stmts = part.map(id => {
      const s = sort;
      sort += 10;
      return ctx.db.prepare(
        `UPDATE cards SET sort = ?, updated_at = datetime('now') WHERE id = ? AND column_id = ? AND deleted_at IS NULL`
      ).bind(s, id, target);
    });
    updated += sumChanges(await ctx.db.batch(stmts));
  }
  return { ok: true, updated, order: await orderedIds(ctx) };
}

async function apiDeleteColumn(ctx, colId) {
  requireAdmin(ctx);
  const cid = String(colId);

  const [moved] = await ctx.db.batch([
    ctx.db.prepare(`UPDATE cards SET column_id = ?, updated_at = datetime('now') WHERE column_id = ?`).bind(INBOX, cid),
    ctx.db.prepare('DELETE FROM board_columns WHERE id = ?').bind(cid)
  ]);

  return {
    ok: true,
    moved: Number(moved && (moved.meta ? moved.meta.changes : moved.changes)) || 0,
    columns: await apiGetColumns(ctx)
  };
}

async function apiSaveColumns(ctx, columns) {
  requireAdmin(ctx);
  const list = [];
  const seen = {};
  (columns || []).forEach(c => {
    const id = String(c && c.id || '').trim();
    if (!id || seen[id]) return;
    seen[id] = 1;
    list.push({ id, name: String(c.name || id).trim() });
  });
  if (!list.length) fail('Keep at least one list');

  const stmts = [ctx.db.prepare('DELETE FROM board_columns')];
  list.forEach((c, i) => {
    stmts.push(ctx.db.prepare('INSERT INTO board_columns (id, name, sort) VALUES (?, ?, ?)').bind(c.id, c.name, (i + 1) * 10));
  });
  await ctx.db.batch(stmts);
  return true;
}

/** 原子保存标签，并支持重命名级联更新卡片 status */
async function apiSaveTags(ctx, tags) {
  requireAdmin(ctx);
  const seen = new Set();
  const list = [];
  const renames = [];

  for (const t of tags || []) {
    const name = String((t && t.name) || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const color = String((t && t.color) || '#555555').trim();
    const oldName = String((t && t.oldName) || '').trim();
    list.push({ name, color });
    if (oldName && oldName !== name) renames.push({ from: oldName, to: name });
  }
  if (!list.length) fail('Keep at least one status tag');

  const stmts = [ctx.db.prepare('DELETE FROM tags')];
  list.forEach((t, i) => {
    stmts.push(ctx.db.prepare('INSERT INTO tags (name, color, sort) VALUES (?, ?, ?)').bind(t.name, t.color, (i + 1) * 10));
  });
  for (const r of renames) {
    // 只有旧名字不再存在于新标签列表里，才级联改名，避免两个标签互换/冲突时误改
    if (!seen.has(r.from)) {
      stmts.push(ctx.db.prepare(`UPDATE cards SET status = ?, updated_at = datetime('now') WHERE status = ?`).bind(r.to, r.from));
    }
  }
  await ctx.db.batch(stmts);
  return true;
}

const BG_DEFAULT = '{"url":"","blur":10,"size":"cover","position":"center"}';

function sanitizeBgRef(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (s === 'none' || /^anim:(?:endfield|classic)$/.test(s) || /^https?:\/\//i.test(s) || /^\/[^\/\\\s]/.test(s)) return s;
  return '';
}

function styleDefaultBgs(env) {
  const pick = (v, fb) => sanitizeBgRef(v) || fb;
  return {
    endfield: pick(env && env.DEFAULT_BG_ENDFIELD, 'anim:endfield'),
    classic:  pick(env && env.DEFAULT_BG_CLASSIC, 'anim:classic')
  };
}

function extraBgPresets(env) {
  const raw = env && env.EXTRA_BG_PRESETS;
  if (!raw || typeof raw !== 'string') return [];
  let list = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) list = parsed;
  } catch (e) { return []; }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = sanitizeBgRef(item.url);
    if (!url || url === 'none' || /^anim:/i.test(url) || seen.has(url)) continue;
    const name = String(item.name || '').trim().slice(0, 40);
    if (!name) continue;
    seen.add(url);
    out.push({ url, name });
    if (out.length >= 12) break;
  }
  return out;
}

async function apiGetBg(ctx) {
  const raw = await getSetting(ctx, 'bg', BG_DEFAULT);
  let base = {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object') base = v;
  } catch (e) {}
  return { ...base, styleDefaults: styleDefaultBgs(ctx.env), extraBgs: extraBgPresets(ctx.env) };
}

async function apiSaveBg(ctx, config) {
  requireAdmin(ctx);
  const url = sanitizeBgRef(config && config.url);
  const rawIcon = String(config && config.icon || '').trim();
  const icon = (
    (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(rawIcon) && rawIcon.length <= 400000) ||
    /^https?:\/\//i.test(rawIcon) ||
    /^\/[^\/\\\s]/.test(rawIcon)
  ) ? rawIcon : '';
  const payload = {
    url,
    blur: Math.max(0, Math.min(50, Number(config && config.blur) || 0)),
    dim: Math.max(20, Math.min(96, Number(config && config.dim) || 55)),
    size: String((config && config.size) || 'cover'),
    position: String((config && config.position) || 'center'),
    icon,
    _t: Date.now()
  };
  await setSetting(ctx, 'bg', JSON.stringify(payload));
  return { ...payload, styleDefaults: styleDefaultBgs(ctx.env), extraBgs: extraBgPresets(ctx.env) };
}

function sanitizeBannerSrc(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= MAX_FORM_BANNER_LEN) return s;
  if (/^https?:\/\/\S+$/i.test(s) && s.length <= 1024) return s;
  if (/^\/[^\/\\\s]\S*$/.test(s) && s.length <= 256) return s;
  return null;
}

function sanitizeRequestForms(rawList, { strict = false } = {}) {
  if (!Array.isArray(rawList)) {
    if (strict) fail('requestForms must be an array.', 400);
    return [];
  }
  if (strict && rawList.length > MAX_REQUEST_FORMS) {
    fail(`At most ${MAX_REQUEST_FORMS} Special Request Forms allowed.`, 400);
  }
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, MAX_REQUEST_FORMS)) {
    if (!item || typeof item !== 'object') {
      if (strict) fail('Invalid form item.', 400);
      continue;
    }
    const id = String(item.id == null ? '' : item.id).trim().toLowerCase();
    if (!id || id === 'all' || !REQUEST_SLUG_RE.test(id)) {
      if (strict) fail(`Invalid form ID "${id || '(empty)'}" — use 1-32 lowercase letters, numbers, "-" or "_" (cannot be "all").`, 400);
      continue;
    }
    if (seen.has(id)) {
      if (strict) fail(`Duplicate form ID "${id}".`, 400);
      continue;
    }
    const title = String(item.title == null ? '' : item.title).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!title) {
      if (strict) fail(`Form "${id}" needs a title.`, 400);
      continue;
    }
    const subtitle = String(item.subtitle == null ? '' : item.subtitle).replace(/\s+/g, ' ').trim().slice(0, 100);
    const rawBanner = String(item.banner == null ? '' : item.banner).trim();
    const banner = sanitizeBannerSrc(rawBanner);
    if (banner === null) {
      if (strict) fail(`Form "${title}" has an invalid or oversized banner (use http(s) URL, /path, or image <= 220 KB).`, 400);
    }
    const rawAccent = String(item.accent == null ? '' : item.accent).trim();
    let accent = '';
    if (rawAccent) {
      if (/^#[0-9a-f]{6}$/i.test(rawAccent)) accent = rawAccent.toLowerCase();
      else if (strict) fail(`Form "${title}" accent must be empty or #rrggbb hex color.`, 400);
    }
    const rules = String(item.rules == null ? '' : item.rules).replace(/\r\n?/g, '\n').trim().slice(0, 600);
    const refLabel = String(item.refLabel == null ? '' : item.refLabel).replace(/\s+/g, ' ').trim().slice(0, 48);
    const rawRefUrl = String(item.refUrl == null ? '' : item.refUrl).trim();
    let refUrl = '';
    if (rawRefUrl) {
      if (/^https?:\/\/\S+$/i.test(rawRefUrl) && rawRefUrl.length <= 512) refUrl = rawRefUrl;
      else if (strict) fail(`Form "${title}" reference URL must start with http:// or https://.`, 400);
    }
    const tagLabel = String(item.tagLabel == null ? '' : item.tagLabel).replace(/\s+/g, ' ').trim().slice(0, 40);
    const rawTags = Array.isArray(item.tags)
      ? item.tags
      : String(item.tags == null ? '' : item.tags).split(/[,，\n]/);
    const tags = [];
    const seenTags = new Set();
    for (const t of rawTags) {
      const clean = String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 32);
      if (!clean || seenTags.has(clean)) continue;
      seenTags.add(clean);
      tags.push(clean);
      if (tags.length >= 24) break;
    }
    const minLenRaw = Number(item.minLengthSec);
    const minLengthSec = Number.isFinite(minLenRaw) ? Math.max(0, Math.min(3600, Math.round(minLenRaw))) : 0;
    const enabled = item.enabled !== false;

    seen.add(id);
    out.push({
      id,
      title,
      subtitle,
      banner: banner || '',
      accent,
      rules,
      refLabel,
      refUrl,
      tagLabel,
      tags,
      minLengthSec,
      enabled
    });
  }
  return out;
}

async function loadRequestForms(ctx) {
  const row = await ctx.db.prepare('SELECT value FROM settings WHERE key = ?').bind(REQUEST_FORMS_KEY).first();
  if (row && row.value != null) {
    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) return { forms: sanitizeRequestForms(parsed), _t: 0 };
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.forms)) {
        return { forms: sanitizeRequestForms(parsed.forms), _t: Number(parsed._t) || 0 };
      }
    } catch (e) {}
  }
  const envRaw = ctx.env && ctx.env.DEFAULT_REQUEST_FORMS;
  if (envRaw && typeof envRaw === 'string') {
    try {
      const parsed = JSON.parse(envRaw);
      if (Array.isArray(parsed)) {
        return { forms: sanitizeRequestForms(parsed), _t: 0 };
      }
    } catch (e) {}
  }
  return {
    forms: DEFAULT_OPEN_SOURCE_FORMS.map(f => ({ ...f, tags: f.tags.slice() })),
    _t: 0
  };
}

function visibleRequestForms(ctx, forms) {
  const list = Array.isArray(forms) ? forms : [];
  return ctx.isAdmin ? list : list.filter(f => f && f.enabled);
}

async function apiGetRequestForms(ctx) {
  const rf = await loadRequestForms(ctx);
  return visibleRequestForms(ctx, rf.forms);
}

async function apiSaveRequestForms(ctx, rawForms) {
  requireAdmin(ctx);
  const forms = sanitizeRequestForms(rawForms, { strict: true });
  const _t = Date.now();
  const rawJson = JSON.stringify({ forms, _t });
  if (rawJson.length > MAX_FORMS_JSON_BYTES) {
    fail('Request forms data too large — reduce uploaded banner image sizes or counts.', 413);
  }
  await setSetting(ctx, REQUEST_FORMS_KEY, rawJson);
  return { forms, _t };
}

// ---------------------------------------------------------------- UI 偏好（多设备同一份）
const UI_STYLES = { endfield: 1, classic: 1 };
const UI_THEMES = { dark: 1, light: 1, auto: 1 };
const UI_ACCENTS = {
  yellow: 1, green: 1, ice: 1, fire: 1, nature: 1, magenta: 1,
  blue: 1, violet: 1, teal: 1, amber: 1, rose: 1
};
const UI_VIEWS = { grid: 1, list: 1 };
const UI_SIZES = { s: 1, m: 1, l: 1 };

function defaultSiteTitle(env) {
  return String((env && env.SITE_TITLE) || '').trim().slice(0, 48) || 'BN log';
}

async function apiGetUi(ctx) {
  const raw = await getSetting(ctx, 'ui', '{}');
  let base = {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object') base = v;
  } catch (e) {}
  return { ...base, defaultSiteTitle: defaultSiteTitle(ctx.env) };
}

function sanitizeUi(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const out = {};

  if (UI_STYLES[src.style]) out.style = src.style;
  if (UI_THEMES[src.theme]) out.theme = src.theme;
  if (UI_ACCENTS[src.accent]) out.accent = src.accent;
  if (UI_VIEWS[src.view]) out.view = src.view;
  if (typeof src.sidebar === 'boolean') out.sidebar = src.sidebar;
  if (typeof src.siteTitle === 'string') out.siteTitle = src.siteTitle.trim().slice(0, 48);

  if (src.windows && typeof src.windows === 'object') {
    const map = {};
    Object.keys(src.windows).slice(0, 80).forEach(id => {
      const e = src.windows[id];
      if (!e || typeof e !== 'object' || !id) return;
      const item = {
        x: Math.max(0, Math.min(20000, Math.round(Number(e.x) || 0))),
        y: Math.max(0, Math.min(20000, Math.round(Number(e.y) || 0))),
        size: UI_SIZES[e.size] ? e.size : 'm'
      };
      const h = Number(e.h);
      if (Number.isFinite(h) && h >= 180) {
        item.h = Math.max(180, Math.min(2400, Math.round(h)));
      }
      map[String(id)] = item;
    });
    out.windows = map;
  }

  if (src.stats && typeof src.stats === 'object') {
    const st = {};
    const p = src.stats.pos;
    if (p && typeof p === 'object' && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
      st.pos = { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) };
    }
    if (Array.isArray(src.stats.mods)) st.mods = src.stats.mods.slice(0, 20).map(m => String(m)).filter(Boolean);
    out.stats = st;
  }

  if (src.fold && typeof src.fold === 'object') {
    const fold = {};
    Object.keys(src.fold).slice(0, 80).forEach(id => { if (id) fold[String(id)] = 1; });
    out.fold = fold;
  }

  if (src.deskFold && typeof src.deskFold === 'object') {
    const deskFold = {};
    Object.keys(src.deskFold).slice(0, 80).forEach(id => { if (id) deskFold[String(id)] = 1; });
    out.deskFold = deskFold;
  }

  return out;
}

async function apiGetPrefs(ctx) {
  const [ui, bg, rf] = await Promise.all([apiGetUi(ctx), apiGetBg(ctx), loadRequestForms(ctx)]);
  return { ui, bg, requestForms: visibleRequestForms(ctx, rf.forms), requestFormsVer: rf._t };
}

async function apiSaveUi(ctx, patch) {
  requireAdmin(ctx);
  const next = Object.assign(await apiGetUi(ctx), sanitizeUi(patch));
  delete next.defaultSiteTitle;
  next._t = Date.now();
  await setSetting(ctx, 'ui', JSON.stringify(next));
  return { ...next, defaultSiteTitle: defaultSiteTitle(ctx.env) };
}

function normalizeIds(ids) {
  const out = [];
  const seen = {};
  (ids || []).forEach(x => {
    const s = String(x == null ? '' : x).trim();
    if (!s || seen[s]) return;
    seen[s] = 1;
    out.push(s);
  });
  if (out.length > MAX_BULK) fail('At most ' + MAX_BULK + ' cards per operation');
  return out;
}

function placeholders(n) {
  return new Array(n).fill('?').join(',');
}

async function apiBulkUpdate(ctx, ids, field, value) {
  requireAdmin(ctx);
  const col = FIELD_COLUMN[field];
  if (!col) fail('Unknown field type: ' + field);
  const list = normalizeIds(ids);
  if (!list.length) fail('No cards selected');

  let v = String(value == null ? '' : value);
  if (col === 'memo' && v.length > 5000) v = v.slice(0, 5000);
  if (col === 'second_bn' && !v.trim()) v = 'None';

  const stmts = chunkList(list).map(part =>
    ctx.db.prepare(
      `UPDATE cards SET ${col} = ?, updated_at = datetime('now') WHERE deleted_at IS NULL AND id IN (${placeholders(part.length)})`
    ).bind(v, ...part)
  );
  const results = await ctx.db.batch(stmts);
  return { ok: true, updated: sumChanges(results), missing: [] };
}

async function apiBulkMove(ctx, ids, colId) {
  requireAdmin(ctx);
  const target = String(colId || '').trim();
  if (!target) fail('Missing target column');

  if (target !== INBOX) {
    const c = await ctx.db.prepare('SELECT id FROM board_columns WHERE id = ?').bind(target).first();
    if (!c) fail('Target column not found: ' + target);
  }

  const list = normalizeIds(ids);
  if (!list.length) fail('No cards selected');

  let sort = (await maxSort(ctx.db, target)) + 10;
  let moved = 0;
  for (const part of chunkList(list)) {
    const stmts = part.map(id => {
      const s = sort;
      sort += 10;
      return ctx.db.prepare(
        `UPDATE cards SET column_id = ?, sort = ?, updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`
      ).bind(target, s, id);
    });
    moved += sumChanges(await ctx.db.batch(stmts));
  }
  return { ok: true, moved, missing: [], columnId: target };
}

/** 批量软删除（按 D1 参数上限分片） */
async function apiBulkDelete(ctx, ids) {
  requireAdmin(ctx);
  const list = normalizeIds(ids);
  if (!list.length) fail('No cards selected');

  const stmts = chunkList(list).map(part =>
    ctx.db.prepare(
      `UPDATE cards SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE deleted_at IS NULL AND id IN (${placeholders(part.length)})`
    ).bind(...part)
  );
  const results = await ctx.db.batch(stmts);
  return { ok: true, deleted: sumChanges(results) };
}

async function apiSyncBatch(ctx, ids, budgetMs) {
  requireAdmin(ctx);
  const list = (ids || []).map(x => String(x));
  if (!list.length) {
    return { done: true, processed: 0, updated: 0, skipped: 0, remaining: [], failures: [], rateLimited: false, retryAfter: 0, nextDelayMs: 0 };
  }

  const budget = Math.min(Number(budgetMs) || 20000, 24000);
  const deadline = Date.now() + budget;
  const failures = [];
  let processed = 0;
  let updated = 0;
  let skipped = 0;
  let rateLimited = false;
  let retryAfter = 0;
  let lastFetchAt = 0;
  let i = 0;

  for (; i < list.length; i++) {
    const id = list[i];
    const row = await ctx.db.prepare('SELECT id, url, status, data FROM cards WHERE id = ? AND deleted_at IS NULL').bind(id).first();
    if (!row) {
      processed++;
      failures.push({ id, error: 'row not found' });
      continue;
    }

    const prevData = parseData(row.data);
    if (String(row.status || '').toLowerCase() === 'ranked' || (prevData.syncedAt > 0 && Date.now() - prevData.syncedAt < SYNC_FRESH_MS)) {
      processed++;
      skipped++;
      continue;
    }

    if (lastFetchAt > 0) {
      const wait = OSU_MIN_INTERVAL_MS - (Date.now() - lastFetchAt);
      if (Date.now() + Math.max(0, wait) + 1500 > deadline) break;
      if (wait > 0) await sleep(wait);
    } else if (Date.now() > deadline) {
      break;
    }

    lastFetchAt = Date.now();
    try {
      const set = await fetchBeatmapset(ctx.env, row.url || id, { db: ctx.db, deadline });
      await ctx.db.prepare(
        `UPDATE cards SET title = ?, cover = ?, data = ?, url = ?, host = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).bind(
        set.title, set.coverUrl, serializeSetData(set, extractReqMeta(prevData)), pageUrl(set), set.creator, id
      ).run();
      processed++;
      updated++;
    } catch (e) {
      if (e && (e.code === 'OSU_RATE_LIMIT' || e.status === 429)) {
        rateLimited = true;
        retryAfter = Number(e.retryAfter) || 10;
        break;
      }
      processed++;
      failures.push({ id, error: (e && e.message) || String(e) });
    }
  }

  const nextDelayMs = lastFetchAt ? Math.max(0, OSU_MIN_INTERVAL_MS - (Date.now() - lastFetchAt)) : 0;
  return {
    done: !rateLimited && i >= list.length,
    processed,
    updated,
    skipped,
    remaining: list.slice(i),
    failures,
    rateLimited,
    retryAfter,
    nextDelayMs
  };
}

async function apiScanAndImport(ctx) {
  requireAdmin(ctx);
  const uid = ctx.session && ctx.session.uid;
  if (!uid) fail('Sign in with osu! first to scan your nominated maps', 401);
  let token = await osuToken(ctx.env, ctx.db);

  const found = [];
  let offset = 0;
  const limit = 50;
  let pageIdx = 0;
  const deadline = Date.now() + 25000;
  try {
    while (true) {
      if (pageIdx > 0) {
        if (Date.now() + OSU_MIN_INTERVAL_MS + 1500 > deadline) break;
        await sleep(OSU_MIN_INTERVAL_MS);
      }
      pageIdx++;
      const url = 'https://osu.ppy.sh/api/v2/users/' + uid + '/beatmapsets/nominated?limit=' + limit + '&offset=' + offset;
      let res = await osuFetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } }, { deadline });
      if (res.status === 401) {
        await clearOsuToken(ctx.db);
        token = await osuToken(ctx.env, ctx.db, { deadline });
        res = await osuFetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } }, { deadline });
      }
      if (res.status === 404) break;
      if (!res.ok) fail('osu! API request failed (' + res.status + ')', 502);

      const page = await res.json();
      if (!page || !page.length) break;
      page.forEach(x => found.push(x));
      if (page.length < limit || found.length >= 3000) break;
      offset += limit;
    }
  } catch (e) {
    if (e && (e.code === 'OSU_RATE_LIMIT' || e.status === 429)) {
      fail(`osu! API rate limit reached — please wait ~${e.retryAfter || 10}s and try again.`, 429);
    }
    throw e;
  }

  const ranked = found.filter(bs => bs.status === 'ranked' || bs.status === 'approved');
  if (!ranked.length) return { success: true, added: 0, skipped: 0, total: 0, message: 'No ranked maps found.' };

  // 一次查全现有 ID，避免 N+1 查询超时
  const [existingRes, savedTarget, cols] = await Promise.all([
    ctx.db.prepare('SELECT id FROM cards').all(),
    getSetting(ctx, 'import_column', ''),
    apiGetColumns(ctx)
  ]);
  const existingSet = new Set((existingRes.results || []).map(r => String(r.id)));

  let target = savedTarget;
  if (!target) {
    const hit = cols.find(c => /rank/i.test(c.name));
    target = hit ? hit.id : (cols[0] ? cols[0].id : INBOX);
  }

  let sort = (await maxSort(ctx.db, target)) + 10;
  const toInsert = [];
  let skipped = 0;
  for (const bs of ranked) {
    const id = String(bs.id);
    if (existingSet.has(id)) { skipped++; continue; }
    existingSet.add(id);
    toInsert.push(mapBeatmapset(bs));
  }

  for (const part of chunkList(toInsert, 100)) {
    const stmts = part.map(set => {
      const s = sort;
      sort += 10;
      return ctx.db.prepare(
        `INSERT INTO cards (id, title, cover, data, column_id, url, status, host, second_bn, memo, sort)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        set.id, set.title, set.coverUrl, serializeSetData(set),
        target, pageUrl(set), 'Ranked', set.creator, 'Open', '', s
      );
    });
    await ctx.db.batch(stmts);
  }

  return {
    success: true, added: toInsert.length, skipped, total: ranked.length,
    message: 'Found ' + ranked.length + ', imported ' + toInsert.length + ', skipped ' + skipped + '.'
  };
}

async function apiUnlinkUser(ctx) {
  requireAdmin(ctx);
  return true;
}

// ================================================================ Mapper Request 与审核队列
/**
 * 非管理员（已验证 osu! 身份）提交 Special Form 谱面链接（表单配置驱动）：
 * 严格只接收纯 beatmapset URL + 预设单选标签枚举，零自由文本，入库到 __PENDING__ 仅管理员可见队列。
 */
async function apiSubmitRequest(ctx, rawUrl, rawChannel, rawTag) {
  if (!ctx.isVerified) fail('Please verify with your osu! account first', 401);

  const ch = String(rawChannel == null ? '' : rawChannel).trim().toLowerCase();
  const rf = await loadRequestForms(ctx);
  const form = rf.forms.find(f => f.id === ch && f.enabled);
  if (!form) {
    fail('This Special Form is unavailable or disabled.', 400);
  }
  const tag = String(rawTag == null ? '' : rawTag).trim();
  const allowedTags = Array.isArray(form.tags) ? form.tags : [];
  if (tag) {
    if (!allowedTags.length) fail('This form does not accept extra tags or text.', 400);
    if (!allowedTags.includes(tag)) fail('Invalid tag selection — choose one of the preset options.', 400);
  }

  if (!ctx.isAdmin && ctx.session && ctx.session.uid) {
    const cd = await getMapperCooldown(ctx.db, ctx.session.uid);
    if (cd.active) {
      fail(`You can only submit 1 beatmap request every 24 hours. Try again in ${formatWait(cd.waitSec)}.`, 429);
    }
  }

  const id = parseStrictBeatmapUrl(rawUrl);
  const existing = await ctx.db.prepare('SELECT id, column_id, deleted_at FROM cards WHERE id = ?').bind(id).first();
  if (existing && !existing.deleted_at) {
    fail(existing.column_id === PENDING
      ? 'This beatmap is already pending review.'
      : 'This beatmap is already on the BN log.', 409);
  }

  let set;
  if (ctx.env && ctx.env.LOCAL_MOCK_OSU === '1' && !ctx.env.OSU_CLIENT_SECRET) {
    const mockLen = form.minLengthSec > 0 ? form.minLengthSec + 15 : 195;
    set = {
      id,
      title: `Mock Mapper Beatmap #${id}`,
      creator: (ctx.session && ctx.session.name) || 'DemoMapper',
      coverUrl: '',
      diffs: [{ id: Number(id) * 10 + 1, version: 'Insane', star: 5.2, cs: 4, ar: 9.2, od: 8, hp: 5, bpm: 180, length: mockLen }],
      meta: { genre: tag || 'Electronic', lang: 'Instrumental' },
      submittedDate: new Date().toISOString().slice(0, 10),
      playCount: 100,
      favouriteCount: 12
    };
  } else {
    set = await fetchBeatmapset(ctx.env, id, { db: ctx.db });
  }

  const reqMeta = {
    reqBy: (ctx.session && ctx.session.name) || 'Local',
    reqUid: (ctx.session && String(ctx.session.uid)) || 'local',
    reqAt: new Date().toISOString(),
    reqChannel: ch,
    reqGenre: tag
  };
  const sort = (await maxSort(ctx.db, PENDING)) + 10;

  if (existing && existing.deleted_at) {
    await ctx.db.prepare(
      `UPDATE cards SET title = ?, cover = ?, data = ?, column_id = ?, url = ?, status = ?, host = ?, second_bn = ?, memo = '', sort = ?,
        deleted_at = NULL, updated_at = datetime('now') WHERE id = ?`
    ).bind(
      set.title, set.coverUrl, serializeSetData(set, reqMeta), PENDING, pageUrl(set),
      DEFAULT_STATUS, set.creator, 'Open', sort, set.id
    ).run();
  } else {
    await ctx.db.prepare(
      `INSERT INTO cards (id, title, cover, data, column_id, url, status, host, second_bn, memo, sort)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
    ).bind(
      set.id, set.title, set.coverUrl, serializeSetData(set, reqMeta),
      PENDING, pageUrl(set), DEFAULT_STATUS, set.creator, 'Open', sort
    ).run();
  }

  let nextRequestAt = 0;
  if (!ctx.isAdmin && ctx.session && ctx.session.uid) {
    const exp = Math.floor(Date.now() / 1000) + MAPPER_COOLDOWN_SEC;
    await ctx.db.prepare(
      'INSERT INTO rate_limit (key, count, exp) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, exp = excluded.exp'
    ).bind(cdKey(ctx.session.uid), exp).run();
    nextRequestAt = exp * 1000;
  }

  const lengthSec = Math.max(0, ...(set.diffs || []).map(d => Number(d.length) || 0));
  return {
    id: set.id,
    title: set.title,
    coverUrl: set.coverUrl,
    host: set.creator,
    url: pageUrl(set),
    channel: ch,
    genre: tag,
    lengthSec,
    nextRequestAt
  };
}

async function apiListRequests(ctx) {
  requireAdmin(ctx);
  const res = await ctx.db.prepare(
    `SELECT id,title,cover,data,column_id,url,status,host,second_bn,memo,created_at,updated_at,deleted_at
     FROM cards WHERE column_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, created_at DESC, id DESC`
  ).bind(PENDING).all();
  return (res.results || []).map(r => rowToCard(r, true));
}

async function apiAcceptRequest(ctx, id) {
  requireAdmin(ctx);
  const cid = String(id || '');
  const row = await ctx.db.prepare(
    'SELECT id FROM cards WHERE id = ? AND column_id = ? AND deleted_at IS NULL'
  ).bind(cid, PENDING).first();
  if (!row) fail('Pending request not found: ' + cid, 404);

  const [topRow, tagRow] = await Promise.all([
    ctx.db.prepare('SELECT COALESCE(MIN(sort), 10) - 10 AS s FROM cards WHERE column_id = ? AND deleted_at IS NULL').bind(INBOX).first(),
    ctx.db.prepare('SELECT name FROM tags ORDER BY sort, name LIMIT 1').first()
  ]);
  const topSort = Number(topRow && topRow.s) || 0;
  const firstTag = (tagRow && tagRow.name) || DEFAULT_STATUS;

  await ctx.db.prepare(
    `UPDATE cards SET column_id = ?, sort = ?, status = ?, updated_at = datetime('now')
     WHERE id = ? AND column_id = ? AND deleted_at IS NULL`
  ).bind(INBOX, topSort, firstTag, cid, PENDING).run();

  return { ok: true, card: await getCard(ctx, cid) };
}

async function apiRejectRequest(ctx, id) {
  requireAdmin(ctx);
  const cid = String(id || '');
  const res = await ctx.db.prepare(
    `UPDATE cards SET deleted_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND column_id = ? AND deleted_at IS NULL`
  ).bind(cid, PENDING).run();
  const changed = !!(res && (res.meta ? res.meta.changes : res.changes));
  if (!changed) fail('Pending request not found: ' + cid, 404);
  return { ok: true, id: cid };
}

// ---------------------------------------------------------------- 导出
export const handlers = {
  apiBootstrap, apiGetConfig, apiGetTags, apiGetColumns, apiLoadCards,
  apiAddCard, apiAddCardEx, apiUpdateField, apiDeleteCard, apiRefreshCard,
  apiReorderCard, apiReorderColumn, apiDeleteColumn, apiSaveColumns, apiSaveTags, apiSaveBg,
  apiGetUi, apiSaveUi, apiGetPrefs,
  apiSaveGlobalBg: apiSaveBg,
  apiBulkUpdate, apiBulkMove, apiBulkDelete, apiSyncBatch,
  apiListTrash, apiRestoreCards, apiPurgeTrash,
  apiSubmitRequest, apiListRequests, apiAcceptRequest, apiRejectRequest,
  apiGetRequestForms, apiSaveRequestForms,
  apiGetLinkedUser, apiGetAuthUrl, apiUnlinkUser, apiScanAndImport
};

export const _testHelpers = {
  parseRetryAfterMs,
  osuFetch,
  extractReqMeta,
  OSU_MIN_INTERVAL_MS,
  SYNC_FRESH_MS,
  CARD_REFRESH_COOLDOWN_MS
};
