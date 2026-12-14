// 一次性/按需回填脚本：给 RANKED 列表里未填 2nd BN（空 / Open / None）的谱面，
// 通过 osu! API v2 的 current_nominations + related_users 反查另一位提名 BN 并回填。
// 用法：node scripts/backfill-second-bn.mjs [--dry] [--col <colId>] [--self <uid>]
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'dev.sqlite');
const SECRETS = path.join(ROOT, '.secrets');
const OUT = path.join(ROOT, 'out', 'second-bn-backfill.sql');

const args = process.argv.slice(2);
const dry = args.includes('--dry');

function secrets() {
  const map = {};
  if (!fs.existsSync(SECRETS)) return map;
  for (const line of fs.readFileSync(SECRETS, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    map[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return map;
}

const env = secrets();
const selfIdx = args.indexOf('--self');
const selfUidRaw = (selfIdx >= 0 && args[selfIdx + 1])
  ? args[selfIdx + 1]
  : String(env.ADMIN_OSU_IDS || '').split(',')[0].trim();
const selfUid = Number(selfUidRaw) || 0;
if (!env.OSU_CLIENT_ID || !env.OSU_CLIENT_SECRET) {
  console.error('!! .secrets 缺少 OSU_CLIENT_ID / OSU_CLIENT_SECRET');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getToken() {
  const res = await fetch('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: env.OSU_CLIENT_ID,
      client_secret: env.OSU_CLIENT_SECRET,
      grant_type: 'client_credentials',
      scope: 'public'
    })
  });
  if (!res.ok) throw new Error('token ' + res.status);
  return (await res.json()).access_token;
}

const db = new DatabaseSync(DB);
const cols = db.prepare('SELECT id, name FROM board_columns ORDER BY sort').all();
const rankedCol = cols.find(c => /rank/i.test(c.name));
if (!rankedCol) throw new Error('找不到 RANKED 列');

const rows = db.prepare(
  `SELECT id, title, second_bn FROM cards
   WHERE column_id = ? AND deleted_at IS NULL
     AND (second_bn IS NULL OR trim(second_bn) = '' OR second_bn IN ('Open', 'None'))
   ORDER BY sort, id`
).all(rankedCol.id);

console.log(`target column: ${rankedCol.id} (${rankedCol.name}), missing 2nd BN: ${rows.length}`);
if (!rows.length) process.exit(0);

const tok = await getToken();
const userCache = new Map();

async function resolveUser(uid, relatedUsers) {
  const id = Number(uid);
  if (userCache.has(id)) return userCache.get(id);
  const hit = (relatedUsers || []).find(u => Number(u.id) === id);
  if (hit && hit.username) {
    userCache.set(id, hit.username);
    return hit.username;
  }
  const r = await fetch('https://osu.ppy.sh/api/v2/users/' + id, {
    headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }
  });
  if (r.ok) {
    const u = await r.json();
    if (u && u.username) {
      userCache.set(id, u.username);
      return u.username;
    }
  }
  return '';
}

let filled = 0, noNom = 0, failed = 0;
const sqlLines = [];
const details = [];

for (const row of rows) {
  try {
    const res = await fetch('https://osu.ppy.sh/api/v2/beatmapsets/' + row.id, {
      headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }
    });
    if (res.status === 429) {
      await sleep(4000);
      failed++;
      console.warn('  429', row.id);
      continue;
    }
    if (!res.ok) {
      failed++;
      console.warn('  fail', row.id, res.status);
      continue;
    }
    const bs = await res.json();
    const noms = (bs.current_nominations || []).filter(n => !n.reset && Number(n.user_id) !== selfUid);
    // 混合模式图如果有多名非本人提名者，优先取带 osu 模式的，否则保留全部
    const osuNoms = noms.filter(n => Array.isArray(n.rulesets) && n.rulesets.includes('osu'));
    const picked = osuNoms.length ? osuNoms : noms;
    const names = [];
    for (const n of picked) {
      const name = await resolveUser(n.user_id, bs.related_users);
      if (name && !names.includes(name)) names.push(name);
    }
    if (!names.length) {
      noNom++;
      console.log('  no-other-nom:', row.id, row.title, 'noms=', JSON.stringify(bs.current_nominations || []));
    } else {
      const bn = names.join(' / ');
      if (!dry) {
        db.prepare(`UPDATE cards SET second_bn = ?, updated_at = datetime('now') WHERE id = ?`).run(bn, row.id);
      }
      const idEsc = String(row.id).replace(/'/g, "''");
      const bnEsc = bn.replace(/'/g, "''");
      sqlLines.push(
        `UPDATE cards SET second_bn = '${bnEsc}', updated_at = datetime('now') WHERE id = '${idEsc}' AND (second_bn IS NULL OR trim(second_bn) = '' OR second_bn IN ('Open', 'None'));`
      );
      details.push({ id: row.id, title: row.title, bn });
      filled++;
      if (filled % 15 === 0) console.log(`  ... ${filled}/${rows.length}`);
    }
  } catch (e) {
    failed++;
    console.warn('  err', row.id, e.message);
  }
  await sleep(1100);
}

if (sqlLines.length) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, sqlLines.join('\n') + '\n', 'utf8');
  console.log('sql:', OUT, sqlLines.length, 'updates');
}

console.log('SUMMARY:', JSON.stringify({ total: rows.length, filled, noNom, failed }));
console.log('SAMPLE_FILLED:', JSON.stringify(details.slice(0, 8)));
