// 一次性/按需回填脚本：从 osu! 谱面 API 抓取 submitted_date、play_count、favourite_count，
// 写入本地 dev.sqlite 并导出对线上 D1 安全合并的 json_set SQL（server/out/meta-backfill.sql）。
// 用法：node scripts/backfill-meta.mjs [--dry] [--force] [--limit N]
// 需要 .secrets 里的 OSU_CLIENT_ID / OSU_CLIENT_SECRET；走代理时设 NODE_USE_ENV_PROXY=1 + HTTPS_PROXY
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'dev.sqlite');
const SECRETS = path.join(ROOT, '.secrets');
const OUT = path.join(ROOT, 'out', 'meta-backfill.sql');

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const force = args.includes('--force');
const limitArg = args.indexOf('--limit');
const limit = limitArg >= 0 ? Number(args[limitArg + 1]) || 0 : 0;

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
const clientId = env.OSU_CLIENT_ID;
const clientSecret = env.OSU_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('!! .secrets 里缺 OSU_CLIENT_ID / OSU_CLIENT_SECRET');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function token() {
  const res = await fetch('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
      scope: 'public'
    })
  });
  if (!res.ok) throw new Error('token ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return (await res.json()).access_token;
}

const setIdOf = s => {
  const m = String(s || '').match(/beatmapsets\/(\d+)/) || String(s || '').match(/^(\d+)$/);
  return m ? m[1] : null;
};

const db = new DatabaseSync(DB);
const rows = db.prepare('SELECT id, url, data FROM cards WHERE deleted_at IS NULL ORDER BY id').all();
console.log('cards:', rows.length, 'db:', DB);

const tok = await token();
console.log('osu token ok');

let done = 0, skipped = 0, failed = 0;
const sqlLines = [];

for (const row of rows) {
  if (limit && done + skipped + failed >= limit) break;
  const setId = setIdOf(row.url) || setIdOf(row.id);
  if (!setId) { skipped++; continue; }

  let data = {};
  try { data = JSON.parse(row.data || '{}') || {}; } catch (e) { data = {}; }
  const hasAll = Boolean(data.submitted) && typeof data.plays === 'number' && typeof data.favs === 'number';
  if (!force && hasAll) { skipped++; continue; }

  try {
    const res = await fetch('https://osu.ppy.sh/api/v2/beatmapsets/' + setId, {
      headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }
    });
    if (res.status === 429) { await sleep(4000); failed++; continue; }
    if (!res.ok) { failed++; console.warn('  fail', setId, res.status); continue; }
    const bs = await res.json();
    const submitted = bs.submitted_date || data.submitted || '';
    const plays = Number(bs.play_count) || 0;
    const favs = Number(bs.favourite_count) || 0;
    data.submitted = submitted || null;
    data.plays = plays;
    data.favs = favs;
    if (!dry) db.prepare('UPDATE cards SET data = ? WHERE id = ?').run(JSON.stringify(data), row.id);
    const idEsc = String(row.id).replace(/'/g, "''");
    const subExpr = submitted ? `'${String(submitted).replace(/'/g, "''")}'` : 'NULL';
    sqlLines.push(
      `UPDATE cards SET data = json_set(data, '$.submitted', ${subExpr}, '$.plays', ${plays}, '$.favs', ${favs}) WHERE id = '${idEsc}';`
    );
    done++;
    if (done % 20 === 0) console.log('  ...', done);
  } catch (e) {
    failed++;
    console.warn('  err', setId, e.message);
  }
  await sleep(1100); // 60 req/min
}

if (sqlLines.length) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, sqlLines.join('\n') + '\n', 'utf8');
  console.log('sql:', OUT, sqlLines.length, 'updates');
}

console.log(JSON.stringify({ done, skipped, failed, sqlRows: sqlLines.length }));
