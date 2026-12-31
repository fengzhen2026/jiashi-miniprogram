-- 家庭档案 P2-① · 压岁钱礼薄
-- 新表 archive_gift：只存「给谁 / 谁给的 / 日期 / 备注」，表里没有 amount 列，任何写入路径不带金额。
-- 金额只落本机 storage（jiashi_archive_amount_v1 / demo_archive_amount_v1），见 utils/gift-store.js。
-- 幂等写法（可重复执行）。云库按单条 DO 块执行即可一次完成。

DO $$
BEGIN
  CREATE TABLE IF NOT EXISTS public.archive_gift (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    owner_name TEXT,
    family_id BIGINT,
    visibility TEXT NOT NULL DEFAULT 'family',
    belong_to TEXT NOT NULL DEFAULT '',
    belong_name TEXT NOT NULL DEFAULT '',
    giver TEXT NOT NULL DEFAULT '',
    gift_date DATE NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS idx_archive_gift_family_date
    ON public.archive_gift (family_id, gift_date)
    WHERE family_id IS NOT NULL;

  -- 权限：与 archive_lottery 同口径（私密仅 owner 可读；共享条目家人可读、仅 owner 可写）。
  -- 平台安全策略禁止向 anon 授予写权，只授 authenticated；RLS 仍须显式开启。
  ALTER TABLE public.archive_gift ENABLE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.archive_gift TO authenticated;

  DROP POLICY IF EXISTS archive_gift_read ON public.archive_gift;
  CREATE POLICY archive_gift_read ON public.archive_gift FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

  DROP POLICY IF EXISTS archive_gift_insert ON public.archive_gift;
  CREATE POLICY archive_gift_insert ON public.archive_gift FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_gift_update ON public.archive_gift;
  CREATE POLICY archive_gift_update ON public.archive_gift FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_gift_delete ON public.archive_gift;
  CREATE POLICY archive_gift_delete ON public.archive_gift FOR DELETE TO authenticated
  USING (owner_id = auth.uid());
END $$;
