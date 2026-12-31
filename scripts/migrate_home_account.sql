-- 家藏 · 平台账号迁移（account）
-- 内容：home_items 加 account 一列（会员 / 卡券 / 平台注册账号的登录名，与平台 issuer 正交）。
-- 幂等：可重复执行；单条 DO 块（云数据库工具一次只接受一条语句）；RLS 策略不变（account 不参与权限判定）。
-- 语义：account = 自由文本 <= 40 字（手机号 / 邮箱 / 微信号 / 宽带账号…），只记登录名不记密码；
--       历史行默认空串；仅信息类且露出条件满足（卡券；或账号分类填了平台 / 标题含账号）时写入，其余恒为空串。
--       展示层手机号默认脱敏（138****5678），库内存用户原始输入；不建索引、不参与搜索与筛选。
-- 注意：上线顺序 = 先执行本迁移，再发版小程序（未加列时写入 account 会自动降级去列，不阻断保存）。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'home_items'
  ) THEN
    ALTER TABLE public.home_items ADD COLUMN IF NOT EXISTS account text NOT NULL DEFAULT '';
    COMMENT ON COLUMN public.home_items.account IS '平台账号：会员/卡券/平台注册账号的登录名（手机号/邮箱/微信号/宽带账号等，<=40字）；只记登录名不记密码；手机号展示默认脱敏，不参与搜索，不参与 RLS';
  ELSE
    RAISE EXCEPTION 'home_items 表不存在，请先执行基础建表迁移';
  END IF;
END $$;
