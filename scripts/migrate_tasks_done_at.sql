-- 家序 · tasks 增加 done_at（完成时间，毫秒时间戳）+ 历史已完成回填 + 索引
-- 背景：周报 / 家庭页摘要此前以 updated_at 近似完成时间（任何编辑都会改变它），
--       口径不准；done_at 单独记「最后一次标记完成的时间」，重新打开清 0。
-- 幂等写法（可重复执行）。云库按单条 DO 块执行即可。
--
-- 口径：
--   * 新数据：detail 完成事务 → update state='done' 时由数据层写 done_at；
--             reopen / 改回其它状态 → done_at 清 0。
--   * 历史数据：state='done' 且 done_at=0 → 取 logs 里最后一条 type='complete' 的 at，
--            没有完成日志则退回 updated_at 毫秒（近似值，已在总表 §15 注明）。
--   * 软删 / 恢复 / 回收站不触碰 done_at；RLS 零改动（tasks 既有策略已覆盖新列）。

DO $$
BEGIN
  ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS done_at BIGINT NOT NULL DEFAULT 0;
END $$;

-- 回填历史已完成任务（仅尚未写过 done_at 的行；logs 中 at 非纯数字时忽略该条）
UPDATE public.tasks t
SET done_at = COALESCE(
  (
    SELECT MAX(CASE WHEN (l->>'at') ~ '^[0-9]+$' THEN (l->>'at')::BIGINT END)
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(t.logs::jsonb) = 'array' THEN t.logs::jsonb ELSE '[]'::jsonb END
    ) AS l
    WHERE l->>'type' = 'complete'
  ),
  (EXTRACT(EPOCH FROM t.updated_at) * 1000)::BIGINT
)
WHERE t.state = 'done'
  AND COALESCE(t.done_at, 0) = 0;

-- 按周报 / 本周完成统计走 (family_id, done_at) 部分索引
CREATE INDEX IF NOT EXISTS idx_tasks_family_done_at
  ON public.tasks (family_id, done_at)
  WHERE done_at > 0;
