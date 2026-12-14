-- 0001：基线。
-- 表结构本身由 schema.sql（整库 DROP+CREATE）建立；这个文件只把版本表建出来，
-- 让 -Migrate 能在一个从没跑过迁移的库上直接开始记录。之后的迁移从 0002 起写。
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
