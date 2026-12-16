-- 家序 · 事务软删除与回收站迁移（幂等，2026-12-16）
--
-- 用途：补齐 scripts 中缺失的 deleted_at 变更，使新环境与线上一致。
-- 线上现状（已手工执行，勿重复操作）：tasks 已加 deleted_at bigint DEFAULT 0，
-- tasks_delete RLS 已重建为 USING (is_family_member(family_id))。
--
-- 重要：判断权限一律以 WorkBuddy 云数据库 db_list_rls 实测为准，
--       不要依据任何脚本注释（含本文件）推断线上策略。
-- 用法：逐条执行，每条均可重复运行。

-- 1. 软删除标记列：0 = 正常，>0 = 删除时间戳（毫秒）
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS deleted_at bigint DEFAULT 0;

-- 2. 回收站倒序查询索引：只索引已删除行，避免正常数据索引膨胀
CREATE INDEX IF NOT EXISTS idx_tasks_deleted_at ON public.tasks (deleted_at DESC)
  WHERE deleted_at > 0;

-- 3. 家庭成员可软删事务（线上已重建，此处用于新环境对齐）。
--    彻底删除（purge）由应用层按 owner_id 过滤；RLS 不区分软删与硬删。
DROP POLICY IF EXISTS tasks_delete ON public.tasks;
CREATE POLICY tasks_delete ON public.tasks
  FOR DELETE TO authenticated
  USING (is_family_member(family_id));

-- 4. 验证（只读）
-- SELECT column_name, data_type, column_default
-- FROM information_schema.columns
-- WHERE table_name = 'tasks' AND column_name = 'deleted_at';
-- 预期：deleted_at | bigint | 0
