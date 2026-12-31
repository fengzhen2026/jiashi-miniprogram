-- 家序 · 回收站二期：4 张档案表统一加软删列 deleted_at + 部分索引
-- 只改表结构，不开 RLS、不改任何既有策略（4 表 UPDATE / DELETE 均已是 owner_id = auth.uid()，语义不变）。
-- deleted_at = 0 表示正常；> 0 为软删毫秒时间戳，回收站展示 30 天内，超期由客户端 best-effort 清理。
-- 幂等：可重复执行。

DO $$
BEGIN
  ALTER TABLE public.home_items ADD COLUMN IF NOT EXISTS deleted_at BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE public.archive_lottery ADD COLUMN IF NOT EXISTS deleted_at BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE public.archive_gift ADD COLUMN IF NOT EXISTS deleted_at BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE public.archive_bills ADD COLUMN IF NOT EXISTS deleted_at BIGINT NOT NULL DEFAULT 0;

  CREATE INDEX IF NOT EXISTS idx_home_items_deleted ON public.home_items (deleted_at) WHERE deleted_at > 0;
  CREATE INDEX IF NOT EXISTS idx_archive_lottery_deleted ON public.archive_lottery (deleted_at) WHERE deleted_at > 0;
  CREATE INDEX IF NOT EXISTS idx_archive_gift_deleted ON public.archive_gift (deleted_at) WHERE deleted_at > 0;
  CREATE INDEX IF NOT EXISTS idx_archive_bills_deleted ON public.archive_bills (deleted_at) WHERE deleted_at > 0;
END $$;
