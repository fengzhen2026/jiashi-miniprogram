-- 家庭档案 P2-③ · 课程表
-- 新表 archive_schedule：一行 = 一个孩子的某一节课（孩子 / 学期 / 星期 / 节次 / 课程 / 教室 / 老师 / 上课时间）。
-- 金额、尾号、密码类信息一律不存本表；名字含密码/密钥词的整条拒收（客户端红线校验）。
-- 回收站：建表即带 deleted_at（0=正常，>0=软删毫秒时间戳）+ 部分索引，与回收站二期口径一致。
-- 幂等写法（可重复执行）。云库按单条 DO 块执行即可一次完成。

DO $$
BEGIN
  CREATE TABLE IF NOT EXISTS public.archive_schedule (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    owner_name TEXT,
    family_id BIGINT,
    visibility TEXT NOT NULL DEFAULT 'family',
    child_name TEXT NOT NULL DEFAULT '',
    term TEXT NOT NULL DEFAULT '',
    weekday INT NOT NULL DEFAULT 1,
    period INT NOT NULL DEFAULT 1,
    subject TEXT NOT NULL DEFAULT '',
    room TEXT NOT NULL DEFAULT '',
    teacher TEXT NOT NULL DEFAULT '',
    start_time TEXT NOT NULL DEFAULT '',
    remind_before INT,
    remind_off BOOLEAN NOT NULL DEFAULT false,
    note TEXT NOT NULL DEFAULT '',
    deleted_at BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS idx_archive_schedule_family_slot
    ON public.archive_schedule (family_id, weekday, period)
    WHERE family_id IS NOT NULL;

  CREATE INDEX IF NOT EXISTS idx_archive_schedule_deleted
    ON public.archive_schedule (deleted_at)
    WHERE deleted_at > 0;

  -- 权限：与 archive_gift / archive_bills 同口径（私密仅 owner 可读；共享条目家人可读、仅 owner 可写）。
  -- 平台安全策略禁止向 anon 授予写权，只授 authenticated；RLS 仍须显式开启。
  ALTER TABLE public.archive_schedule ENABLE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.archive_schedule TO authenticated;

  DROP POLICY IF EXISTS archive_schedule_read ON public.archive_schedule;
  CREATE POLICY archive_schedule_read ON public.archive_schedule FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR (visibility <> 'only_me' AND family_id IS NOT NULL AND is_family_member(family_id)));

  DROP POLICY IF EXISTS archive_schedule_insert ON public.archive_schedule;
  CREATE POLICY archive_schedule_insert ON public.archive_schedule FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_schedule_update ON public.archive_schedule;
  CREATE POLICY archive_schedule_update ON public.archive_schedule FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid() AND (visibility = 'only_me' OR (family_id IS NOT NULL AND is_family_member(family_id))));

  DROP POLICY IF EXISTS archive_schedule_delete ON public.archive_schedule;
  CREATE POLICY archive_schedule_delete ON public.archive_schedule FOR DELETE TO authenticated
  USING (owner_id = auth.uid());
END $$;
