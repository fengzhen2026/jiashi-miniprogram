-- scripts/migrate_period_key.sql
-- 周期任务幂等键（period_key）迁移。上线前手工执行一次；IF NOT EXISTS 可重复跑。
--
-- 约定：
--   period_key = seriesId:token，seriesId 取首期任务 id，token 按周期刻度（YYYY-MM / YYYY-MM-DD / YYYY-Www / YYYY-SPRING|FALL）。
--   非周期任务 period_key = ''，不参与唯一约束；进回收站（deleted_at > 0）的行释放占位。
--   同一家庭的「每月10号还房贷」与「每月20号还物业费」因 seriesId 不同不会相互冲突。
--   本迁移不触碰任何金额：金额只存本机，云端无金额列。

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS period_key text DEFAULT '';

-- 并发收敛：同一家庭同一周期刻度只能有一条活跃任务
CREATE UNIQUE INDEX IF NOT EXISTS uniq_tasks_period_key
  ON public.tasks (family_id, period_key)
  WHERE period_key <> '' AND deleted_at = 0;

-- 写前查询的快速路径
CREATE INDEX IF NOT EXISTS idx_tasks_period_key
  ON public.tasks (period_key)
  WHERE period_key <> '';
