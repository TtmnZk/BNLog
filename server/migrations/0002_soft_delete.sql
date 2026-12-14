-- 0002: 卡片软删除（回收站）
-- 对线上 D1 非破坏性追加列：push-d1.ps1 -Migrate
ALTER TABLE cards ADD COLUMN deleted_at TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_deleted ON cards (deleted_at);
