-- 家庭档案 P2-② · 账单与订阅
-- 新表 archive_bills：只存「订阅 / 生活缴费」的结构字段，表里没有 amount / channel_tail / account_no 三列。
-- 金额落本机金额 map（jiashi_archive_amount_v1，键 b:<id>，与压岁钱 g:<id> 前缀隔离，见 utils/gift-store.js）；
-- 尾号落本机独立键 jiashi_archive_bill_tail_v1（仅 4 位数字）；
-- 户号不存本表，走家记·信息·账号（home_items）。
-- 幂等写法（可重复执行）。云库按单条 DO 块执行即可一次完成。

DO $$
BEGIN
  CREATE TABLE IF NOT EXISTS public.archive_bills (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    owner_name TEXT,
    family_id BIGINT,
    visibility TEXT NOT NULL DEFAULT 'family',
    bill_type TEXT NOT NULL DEFAULT 'subscription',
    title TEXT NOT NULL DEFAULT '',
    issuer TEXT NOT NULL DEFAULT '',
    period TEXT NOT NULL DEFAULT 'monthly',
    next_date DATE NOT NULL,
    trial_end DATE,
    auto_debit BOOLEAN NOT NULL DEFAULT false,
    remind_before INT NOT NULL DEFAULT 3,
    remind_off BOOLEAN NOT NULL DEFAULT false,
    anchor_day INT NOT NULL DEFAULT 1,
    channel TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- 兼容补列：若表已按旧稿建过（无 anchor_day），幂等补上
  ALTER TABLE public.archive_bills ADD COLUMN IF NOT EXISTS anchor_day INT NOT NULL DEFAULT 1;

  CREATE INDEX IF NOT EXISTS idx_archive_bills_family_date
    ON public.archive_bills (family_id, next_date)
    WHERE family_id IS NOT NULL;

  -- 权限：与 archive_gift / archive_lottery 同口径（私密仅 owner 可读；共享条目家人可读、仅 owner 可写）。
  -- 平台安全策略禁止向 anon 授予写权，只授 authenticated；RLS 仍须显式开启。
  ALTER TABLE public.archive_bills ENABLE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.archive_bills TO authenticated;

  DROP POLICY IF EXISTS archive_bills_read ON public.archive_bills;
  CREATE POLICY archive_bills_read ON public.archive_bills FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

  DROP POLICY IF EXISTS archive_bills_insert ON public.archive_bills;
  CREATE POLICY archive_bills_insert ON public.archive_bills FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_bills_update ON public.archive_bills;
  CREATE POLICY archive_bills_update ON public.archive_bills FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_bills_delete ON public.archive_bills;
  CREATE POLICY archive_bills_delete ON public.archive_bills FOR DELETE TO authenticated
  USING (owner_id = auth.uid());
END $$;
