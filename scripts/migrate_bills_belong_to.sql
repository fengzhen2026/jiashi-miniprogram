-- 家庭盘点 P1-② 账单与订阅 · 归属成员（belong_to / belong_name）
-- 内容：archive_bills 加 belong_to、belong_name 两列（归属成员 id + 名字快照，对齐 archive_gift 口径）。
-- 幂等：可重复执行；单条 DO 块（云数据库工具一次只接受一条语句）；RLS 策略不变（不参与权限判定）。
-- 语义：belong_to = 成员 id（<=64 字）；belong_name = 名字快照（<=30 字，成员离开后仍可显示）；
--       历史行默认空串 = 全家共有（盘点投影层口径）；账单金额/尾号仍只在本机，不上云。
-- 注意：上线顺序 = 先执行本迁移，再发版小程序（未加列时写入会自动降级去列，不阻断保存）。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'archive_bills'
  ) THEN
    ALTER TABLE public.archive_bills ADD COLUMN IF NOT EXISTS belong_to text NOT NULL DEFAULT '';
    ALTER TABLE public.archive_bills ADD COLUMN IF NOT EXISTS belong_name text NOT NULL DEFAULT '';
    COMMENT ON COLUMN public.archive_bills.belong_to IS '归属成员 id（family_members.id，<=64字）；空=全家共有；不参与 RLS';
    COMMENT ON COLUMN public.archive_bills.belong_name IS '归属成员名字快照（<=30字）；成员离开后展示用；不参与 RLS';
  ELSE
    RAISE EXCEPTION 'archive_bills 表不存在，请先执行基础建表迁移';
  END IF;
END $$;
