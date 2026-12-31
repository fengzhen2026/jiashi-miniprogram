-- 家庭盘点 P1-① 课程表 · 孩子成员绑定（child_id）
-- 内容：archive_schedule 加 child_id 一列（指向 family_members.id，强匹配归属人）。
-- 幂等：可重复执行；单条 DO 块（云数据库工具一次只接受一条语句）；RLS 策略不变（child_id 不参与权限判定）。
-- 语义：child_id = 成员 id（<=64 字），与 child_name（手输展示文本）并存：
--       盘点投影层 child_id 存在即按成员强匹配；为空时按 child_name 名字弱匹配（P0 行为）。
--       历史行默认空串（继续走名字弱匹配，不丢数据）；手输文本保存时不写 child_id。
-- 注意：上线顺序 = 先执行本迁移，再发版小程序（未加列时写入 child_id 会自动降级去列，不阻断保存）。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'archive_schedule'
  ) THEN
    ALTER TABLE public.archive_schedule ADD COLUMN IF NOT EXISTS child_id text NOT NULL DEFAULT '';
    COMMENT ON COLUMN public.archive_schedule.child_id IS '课程归属成员 id（family_members.id，<=64字）；空=未绑定，投影层按 child_name 弱匹配；不参与 RLS';
  ELSE
    RAISE EXCEPTION 'archive_schedule 表不存在，请先执行基础建表迁移';
  END IF;
END $$;
