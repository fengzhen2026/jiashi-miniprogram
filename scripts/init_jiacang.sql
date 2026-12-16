-- 家序 · 家藏模块建表与 RLS 初始化
-- 边界：本脚本只管理家藏三表，不涉及 tasks.deleted_at；事务软删除与
--       tasks_delete RLS 见 scripts/migrate_recycle_bin.sql，勿在此混入事务表变更。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）。
-- 幂等：CREATE TABLE IF NOT EXISTS + DROP POLICY IF EXISTS；重复执行安全。
-- 安全边界：
--   私密（visibility='only_me'）→ 仅 owner 可读，不依赖家庭（family_id 可为空）
--   共享（visibility<>'only_me'）→ 家庭成员可读，仅 owner 可写
--   owner_id 默认 auth.uid()，前端不传；WITH CHECK 阻止伪造。

-- ============================================================
-- 表 1：家藏条目（只存当前位置；搜索与展示的唯一主源）
-- ============================================================
CREATE TABLE IF NOT EXISTS home_items (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id     TEXT        NOT NULL DEFAULT auth.uid(),
  owner_name   TEXT,
  family_id    BIGINT,
  title        TEXT        NOT NULL,
  location     TEXT        NOT NULL DEFAULT '',
  space        TEXT        NOT NULL DEFAULT '',
  category     TEXT,
  note         TEXT,
  photo_key    TEXT,
  visibility   TEXT        NOT NULL DEFAULT 'only_me',
  verified_at  TIMESTAMPTZ,
  view_count   BIGINT      NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE home_items IS '家藏条目：物品/信息的位置记录，默认私密，按空间主索引';

-- ============================================================
-- 表 2：移动日志（批次驱动，支持整批撤销；追加不删除）
-- ============================================================
CREATE TABLE IF NOT EXISTS home_item_moves (
  id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id       TEXT        NOT NULL DEFAULT auth.uid(),
  family_id      BIGINT,
  item_id        BIGINT      NOT NULL,
  batch_id       TEXT        NOT NULL,
  from_location  TEXT,
  to_location    TEXT,
  from_space     TEXT,
  to_space       TEXT,
  visibility     TEXT        NOT NULL DEFAULT 'only_me',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE home_item_moves IS '家藏移动日志：记录 from→to 与批次，整批撤销按 batch_id 回滚';

-- ============================================================
-- 表 3：旧位置索引（搜旧地方也能找到当前条目）
-- ============================================================
CREATE TABLE IF NOT EXISTS home_item_old_locations (
  id            BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id      TEXT        NOT NULL DEFAULT auth.uid(),
  family_id     BIGINT,
  item_id       BIGINT      NOT NULL,
  batch_id      TEXT,
  old_location  TEXT        NOT NULL,
  old_space     TEXT,
  visibility    TEXT        NOT NULL DEFAULT 'only_me',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE home_item_old_locations IS '家藏旧位置索引：历史位置指向当前条目，命中后提示已迁移；batch_id 支撑按批次回滚';

-- ============================================================
-- 启用 RLS + 授权（两道门，缺一即 42501）
-- ============================================================
ALTER TABLE home_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE home_item_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE home_item_old_locations ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.home_items TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.home_item_moves TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.home_item_old_locations TO authenticated, anon;

-- ============================================================
-- RLS：家藏条目
--   read  = 自己的全部记录 OR（共享 且 属于家庭 且 是家庭成员）
--   write = 仅 owner；共享记录还要求家庭成员身份
-- ============================================================
DROP POLICY IF EXISTS home_items_read ON home_items;
CREATE POLICY home_items_read ON home_items FOR SELECT TO authenticated, anon
USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

DROP POLICY IF EXISTS home_items_insert ON home_items;
CREATE POLICY home_items_insert ON home_items FOR INSERT TO authenticated, anon
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS home_items_update ON home_items;
CREATE POLICY home_items_update ON home_items FOR UPDATE TO authenticated, anon
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS home_items_delete ON home_items;
CREATE POLICY home_items_delete ON home_items FOR DELETE TO authenticated, anon
USING (owner_id = auth.uid());

-- ============================================================
-- RLS：移动日志（visibility 冗余跟随主记录，供策略判定）
-- ============================================================
DROP POLICY IF EXISTS home_moves_read ON home_item_moves;
CREATE POLICY home_moves_read ON home_item_moves FOR SELECT TO authenticated, anon
USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

DROP POLICY IF EXISTS home_moves_insert ON home_item_moves;
CREATE POLICY home_moves_insert ON home_item_moves FOR INSERT TO authenticated, anon
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS home_moves_update ON home_item_moves;
CREATE POLICY home_moves_update ON home_item_moves FOR UPDATE TO authenticated, anon
USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS home_moves_delete ON home_item_moves;
CREATE POLICY home_moves_delete ON home_item_moves FOR DELETE TO authenticated, anon
USING (owner_id = auth.uid());

-- ============================================================
-- RLS：旧位置索引
-- ============================================================
DROP POLICY IF EXISTS home_old_read ON home_item_old_locations;
CREATE POLICY home_old_read ON home_item_old_locations FOR SELECT TO authenticated, anon
USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

DROP POLICY IF EXISTS home_old_insert ON home_item_old_locations;
CREATE POLICY home_old_insert ON home_item_old_locations FOR INSERT TO authenticated, anon
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS home_old_update ON home_item_old_locations;
CREATE POLICY home_old_update ON home_item_old_locations FOR UPDATE TO authenticated, anon
USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS home_old_delete ON home_item_old_locations;
CREATE POLICY home_old_delete ON home_item_old_locations FOR DELETE TO authenticated, anon
USING (owner_id = auth.uid());

-- ============================================================
-- 索引
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_home_items_owner ON home_items (owner_id);
CREATE INDEX IF NOT EXISTS idx_home_items_family_vis ON home_items (family_id, visibility);
CREATE INDEX IF NOT EXISTS idx_home_items_space ON home_items (owner_id, space);
CREATE INDEX IF NOT EXISTS idx_home_moves_batch ON home_item_moves (batch_id);
CREATE INDEX IF NOT EXISTS idx_home_moves_item ON home_item_moves (item_id);
CREATE INDEX IF NOT EXISTS idx_home_old_item ON home_item_old_locations (item_id);
