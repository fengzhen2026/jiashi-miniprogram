-- 家藏 · 变更历史与权限收口（V1）
-- 边界：本脚本只管理家藏历史表，不涉及 tasks.deleted_at；事务软删除见
--       scripts/migrate_recycle_bin.sql，勿在此混入事务表变更。
-- 幂等；逐条执行。执行前先确认 home_items / home_item_moves 已存在。
-- owner_id 默认 auth.uid()，前端不传；RLS 决定私密/共享可见性。

-- 1. 既有表加字段（不加 DEFAULT：存量行由前端回退 owner_name）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS updated_by TEXT;
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS updated_by_name TEXT;
COMMENT ON COLUMN home_items.updated_by IS '最后修改人 uid（RLS owner-only 编辑，通常与 owner_id 相同）';
COMMENT ON COLUMN home_items.updated_by_name IS '最后修改人显示名，仅展示用途';

-- 2. 通用变更日志表（新建，不动 home_item_moves 的批量撤销链路）
CREATE TABLE IF NOT EXISTS home_item_history (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id      BIGINT      NOT NULL,
  owner_id     TEXT        NOT NULL DEFAULT auth.uid(),
  family_id    BIGINT,
  visibility   TEXT        NOT NULL DEFAULT 'only_me',
  action       TEXT        NOT NULL,
  field        TEXT,
  from_value   TEXT,
  to_value     TEXT,
  actor_name   TEXT,
  batch_id     TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE home_item_history IS '家藏通用变更日志：create/edit/visibility/delete；批量位置变更仍写 home_item_moves';
COMMENT ON COLUMN home_item_history.action IS 'create | edit | visibility | delete';
COMMENT ON COLUMN home_item_history.field IS 'title | location | space | category | note | visibility | belong_to';

-- 3. RLS + 权限
ALTER TABLE home_item_history ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.home_item_history TO authenticated, anon;

-- 私密仅 owner；共享需家庭成员
DROP POLICY IF EXISTS home_hist_read ON home_item_history;
CREATE POLICY home_hist_read ON home_item_history FOR SELECT TO authenticated, anon
  USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL
        AND is_family_member(family_id)));

DROP POLICY IF EXISTS home_hist_insert ON home_item_history;
CREATE POLICY home_hist_insert ON home_item_history FOR INSERT TO authenticated, anon
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me'
        OR (family_id IS NOT NULL AND is_family_member(family_id))));

-- 可见性降级同步需要 UPDATE 自己的历史；前端不暴露逐条编辑入口
DROP POLICY IF EXISTS home_hist_update ON home_item_history;
CREATE POLICY home_hist_update ON home_item_history FOR UPDATE TO authenticated, anon
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS home_hist_delete ON home_item_history;
CREATE POLICY home_hist_delete ON home_item_history FOR DELETE TO authenticated, anon
  USING (owner_id = auth.uid());

-- 4. 索引
CREATE INDEX IF NOT EXISTS idx_home_hist_item ON home_item_history (item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_home_hist_owner ON home_item_history (owner_id, visibility);
CREATE INDEX IF NOT EXISTS idx_home_hist_batch ON home_item_history (batch_id);
