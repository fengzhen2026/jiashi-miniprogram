-- 家庭档案 P2-① · 压岁钱「记给」迁移（direction）
-- 内容：archive_gift 加 direction 一列，区分收到（in，缺省，兼容存量行）与给出（out）。
-- 幂等：可重复执行；单条 DO 块（云数据库工具一次只接受一条语句）；RLS 策略不变（direction 不参与权限判定）。
-- 语义：direction in = 收到（giver 为「谁给的」，belong_to/belong_name 为自家孩子）；
--       direction out = 给出（giver 为「给谁的」，belong_to/belong_name 恒为空串，只留名字 + 备注）。
--       历史行默认 'in'，无需数据回填；金额仍只存本机（jiashi_archive_amount_v1，键 g:<id>）。
-- 注意：上线顺序 = 先执行本迁移，再发版小程序（未加列时写入 direction 会报缺列，客户端不做静默降级，避免给出被存成收到）。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'archive_gift'
  ) THEN
    ALTER TABLE public.archive_gift ADD COLUMN IF NOT EXISTS direction text NOT NULL DEFAULT 'in';
    COMMENT ON COLUMN public.archive_gift.direction IS '方向：in=收到（默认，复用 giver 为「谁给的」），out=给出（复用 giver 为「给谁的」，belong_to/belong_name 恒为空）';
  ELSE
    RAISE EXCEPTION 'archive_gift 表不存在，请先执行 scripts/migrate_archive_gift.sql';
  END IF;
END $$;
