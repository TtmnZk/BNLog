-- ============================================================================
--  BN log — Cloudflare D1 (SQLite) schema
--  在本地用 node:sqlite 跑同一份文件，云端用 wrangler d1 execute 执行
-- ============================================================================

-- 卡片：取代 BN_Schedule 表
DROP TABLE IF EXISTS cards;
CREATE TABLE cards (
  id         TEXT PRIMARY KEY,              -- beatmapset id
  title      TEXT NOT NULL DEFAULT '',
  cover      TEXT NOT NULL DEFAULT '',
  data       TEXT NOT NULL DEFAULT '{}',    -- JSON: { diffs, genre, lang, submitted, plays, favs }
  column_id  TEXT NOT NULL DEFAULT 'Inbox',
  url        TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'Pending',
  host       TEXT NOT NULL DEFAULT 'Unknown',
  second_bn  TEXT NOT NULL DEFAULT 'Open',
  memo       TEXT NOT NULL DEFAULT '',
  sort       REAL NOT NULL DEFAULT 0,       -- 列内排序（浮点，插中间取平均）
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT DEFAULT NULL
);
CREATE INDEX idx_cards_column_sort ON cards (column_id, sort);
CREATE INDEX idx_cards_deleted ON cards (deleted_at);

-- 列定义：取代 Columns 表
DROP TABLE IF EXISTS board_columns;
CREATE TABLE board_columns (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort REAL NOT NULL DEFAULT 0
);

-- 状态标签：取代 Settings 的 A/B 列
DROP TABLE IF EXISTS tags;
CREATE TABLE tags (
  name  TEXT PRIMARY KEY,
  color TEXT NOT NULL DEFAULT '#555555',
  sort  REAL NOT NULL DEFAULT 0
);

-- 杂项设置：背景配置、绑定的 osu 账号等
DROP TABLE IF EXISTS settings;
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

-- 限流计数（阶段3）：一分钟一个桶，过期由 cron 顺手清。
-- 注意：这一张用 IF NOT EXISTS —— 它是后来补的，重建库时不该因为忘了删而报错，
-- 也不允许任何人拿「重跑 schema」去清空线上数据（cards 那几张确实是 DROP 的）。
CREATE TABLE IF NOT EXISTS rate_limit (
  key   TEXT PRIMARY KEY,                   -- 形如 write:<ip>:<bucket>
  count INTEGER NOT NULL DEFAULT 0,
  exp   INTEGER NOT NULL DEFAULT 0          -- unix 秒，过了就能删
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_exp ON rate_limit (exp);
