// 用线上备份（/api/backup 的 JSON）把本地 dev.sqlite 同步成线上状态（默认不改写被 Git 跟踪的 server/seed.sql）。
// 用法：
//   node scripts/sync-local.mjs [backup.json]              # 只重建本地 dev.sqlite（不碰 seed.sql）
//   node scripts/sync-local.mjs --write-seed [backup.json] # 显式更新脱敏后的 seed.sql + 重建 dev.sqlite
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BACKUP_DIR = path.join(ROOT, "..", "backups");

function latestBackup() {
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.endsWith(".json"))
    .map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!files.length) throw new Error("backups/ 里没有备份文件");
  return path.join(BACKUP_DIR, files[0].f);
}

function sanitizeCardDataForSeed(rawData) {
  try {
    const obj = JSON.parse(rawData || "{}");
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return rawData || "{}";
    const clone = { ...obj };
    delete clone.reqBy;
    delete clone.reqUid;
    delete clone.reqAt;
    delete clone.reqChannel;
    delete clone.reqGenre;
    return JSON.stringify(clone);
  } catch {
    return rawData || "{}";
  }
}

const args = process.argv.slice(2);
const writeSeed = args.includes("--write-seed");
const fileArg = args.find(a => a !== "--write-seed");
const file = fileArg ? path.resolve(fileArg) : latestBackup();
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const q = v => (v === null || v === undefined) ? "''" : "'" + String(v).replace(/'/g, "''") + "'";
const num = v => (v === null || v === undefined || v === "") ? "0" : String(Number(v) || 0);

const columns = data.columns || [];
const tags = data.tags || [];
const settings = data.settings || [];
const cards = data.cards || [];
if (!cards.length) throw new Error("备份里没有卡片");

// 1) 可选：仅当显式传 --write-seed 时更新脱敏后的 seed.sql（剔除私人 memo、待审核/已删卡、请求者元数据与 Token 缓存）
let seedMsg = "seed.sql 未改动（如需更新脱敏示例库请传 --write-seed）";
if (writeSeed) {
  const safeSettings = settings.filter(s => {
    const k = String(s.key);
    return k !== "osu_app_token" && k !== "request_forms";
  });
  const safeCards = cards.filter(c => String(c.column_id || "") !== "__PENDING__" && !c.deleted_at);
  const out = [];
  out.push("PRAGMA foreign_keys = OFF;");
  for (const c of columns) {
    out.push(`INSERT INTO board_columns (id, name, sort) VALUES (${q(c.id)}, ${q(c.name)}, ${num(c.sort)});`);
  }
  for (const t of tags) {
    out.push(`INSERT INTO tags (name, color, sort) VALUES (${q(t.name)}, ${q(t.color)}, ${num(t.sort)});`);
  }
  for (const s of safeSettings) {
    out.push(`INSERT INTO settings (key, value) VALUES (${q(s.key)}, ${q(s.value)});`);
  }
  for (const c of safeCards) {
    out.push(
      `INSERT INTO cards (id,title,cover,data,column_id,url,status,host,second_bn,memo,sort,deleted_at) ` +
      `VALUES (${q(c.id)},${q(c.title)},${q(c.cover)},${q(sanitizeCardDataForSeed(c.data))},${q(c.column_id)},${q(c.url)},${q(c.status)},${q(c.host)},${q(c.second_bn)},'',${num(c.sort)},NULL);`
    );
  }
  out.push(`-- cards: ${safeCards.length}, columns: ${columns.length}, tags: ${tags.length}`);
  fs.writeFileSync(path.join(ROOT, "seed.sql"), out.join("\n") + "\n", "utf8");
  seedMsg = `seed.sql 已脱敏更新（cards ${safeCards.length}）`;
}

// 2) dev.sqlite（直接按完整备份重建，便于本地立刻看到线上状态）
const dbFile = path.join(ROOT, "dev.sqlite");
for (const s of ["", "-wal", "-shm", "-journal", ".building"]) fs.rmSync(dbFile + s, { force: true });
const db = new DatabaseSync(dbFile);
db.exec(fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8"));
db.exec("BEGIN");
const insCol = db.prepare("INSERT INTO board_columns (id, name, sort) VALUES (?, ?, ?)");
for (const c of columns) insCol.run(String(c.id), String(c.name), Number(c.sort) || 0);
const insTag = db.prepare("INSERT INTO tags (name, color, sort) VALUES (?, ?, ?)");
for (const t of tags) insTag.run(String(t.name), String(t.color || "#555555"), Number(t.sort) || 0);
const insSet = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
for (const s of settings) insSet.run(String(s.key), String(s.value ?? ""));
const insCard = db.prepare(`INSERT INTO cards (id,title,cover,data,column_id,url,status,host,second_bn,memo,sort,created_at,updated_at,deleted_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
for (const c of cards) {
  insCard.run(String(c.id), c.title || "", c.cover || "", c.data || "{}", c.column_id || "Inbox",
    c.url || "", c.status || "Pending", c.host || "Unknown", c.second_bn || "Open", c.memo || "",
    Number(c.sort) || 0, c.created_at || "", c.updated_at || "", c.deleted_at || null);
}
db.exec("COMMIT");
db.close();

console.log(`同步完成：${path.basename(file)} → dev.sqlite（cards ${cards.length} / columns ${columns.length} / tags ${tags.length}）；${seedMsg}`);
