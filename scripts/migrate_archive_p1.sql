-- 家序 · 家庭档案 P1：到期提醒字段 + 摇号记录表
-- 内容：
--   A) home_items 增加 4 列：remind_before / remind_to / remind_off / scene
--   B) 新表 archive_lottery（摇号记录，8 业务字段 + 权限四件套 + 提醒两列）
-- 幂等：全部 IF NOT EXISTS / DROP POLICY IF EXISTS；不改已有数据。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）；先跑本脚本再发版小程序。
-- 说明：到期提醒的派生待办落 tasks 表（kind='expire' / 'return' / 'draw' + source_id + source_seq），
--       tasks 四列已由 migrate_tasks_archive.sql 建好，本脚本不重复。

-- ============================================================
-- A. home_items 新增 4 列
-- ============================================================

-- 1) 到期提醒提前天数：NULL = 未开提醒；0 = 当天；其余为提前 N 天
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS remind_before integer;
COMMENT ON COLUMN home_items.remind_before IS '到期提醒提前天数：NULL=未开提醒，0=当天，N=提前N天；仅信息类有效';

-- 2) 提醒对象：owner=仅记录人 / family=家庭共享池 / 成员 owner_id；只能 ≤ 条目可见范围（INV-4）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS remind_to text NOT NULL DEFAULT 'owner';
COMMENT ON COLUMN home_items.remind_to IS '提醒对象：owner=仅记录人，family=家庭共享池，或已加入且非虚拟成员 owner_id；不得超出条目可见范围';

-- 3) 用户关闭提醒标记：删派生待办时置 true；之后改期不自动重开
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS remind_off boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN home_items.remind_off IS '用户关闭提醒标记：删派生待办时置 true；改期/续期不自动重开';

-- 4) 档案场景标记：borrow = 借阅卡卡面；其余 NULL
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS scene text;
COMMENT ON COLUMN home_items.scene IS '档案场景标记：borrow=借阅卡卡面；其余为 NULL';

-- 5) 索引：借阅卡卡面查询 + 有效期到期提醒候选
CREATE INDEX IF NOT EXISTS idx_home_items_scene ON home_items (scene) WHERE scene IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_home_items_expire ON home_items (expire_at) WHERE expire_at IS NOT NULL;

-- ============================================================
-- B. 新表 archive_lottery（摇号记录）
-- ============================================================
CREATE TABLE IF NOT EXISTS archive_lottery (
  id            BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id      TEXT        NOT NULL DEFAULT auth.uid(),
  owner_name    TEXT,
  family_id     BIGINT,
  visibility    TEXT        NOT NULL DEFAULT 'only_me',
  belong_to     TEXT        NOT NULL DEFAULT '',
  title         TEXT        NOT NULL,
  code          TEXT        NOT NULL DEFAULT '',
  draw_date     DATE,
  status        TEXT        NOT NULL DEFAULT 'pending',
  note          TEXT        NOT NULL DEFAULT '',
  remind_before integer,
  remind_off    boolean     NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE archive_lottery IS '家庭档案·摇号记录：事项名/编号/摇号日/结果状态；摇号日提醒派生 tasks(kind=draw)';
COMMENT ON COLUMN archive_lottery.status IS '摇号结果：pending=待出结果 / won=已中签 / lost=未中签；仅 owner 可改';
COMMENT ON COLUMN archive_lottery.remind_before IS '摇号日提醒提前天数：NULL=未开提醒，0=当天，1=提前1天';
COMMENT ON COLUMN archive_lottery.remind_off IS '用户关闭提醒标记：删派生待办时置 true';

-- 权限：与 home_items 同口径（私密仅 owner 可读；共享家庭成员可读、仅 owner 可写）
-- 平台安全策略禁止向 anon 授予写权（2026-12-31 实测拒绝），故只授 authenticated；RLS 仍需显式开启。
ALTER TABLE archive_lottery ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.archive_lottery TO authenticated;

DROP POLICY IF EXISTS archive_lottery_read ON archive_lottery;
CREATE POLICY archive_lottery_read ON archive_lottery FOR SELECT TO authenticated
USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

DROP POLICY IF EXISTS archive_lottery_insert ON archive_lottery;
CREATE POLICY archive_lottery_insert ON archive_lottery FOR INSERT TO authenticated
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS archive_lottery_update ON archive_lottery;
CREATE POLICY archive_lottery_update ON archive_lottery FOR UPDATE TO authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

DROP POLICY IF EXISTS archive_lottery_delete ON archive_lottery;
CREATE POLICY archive_lottery_delete ON archive_lottery FOR DELETE TO authenticated
USING (owner_id = auth.uid());

CREATE INDEX IF NOT EXISTS idx_archive_lottery_family ON archive_lottery (family_id) WHERE family_id IS NOT NULL;
