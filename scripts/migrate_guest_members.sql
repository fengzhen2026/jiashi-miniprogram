-- 家庭占位（虚拟）成员 + 邀请卡信息 RPC 迁移（2026-12-28）
-- 说明：2026-12-28 已在生产云库逐条执行验证通过（PostgreSQL / WorkBuddy 云数据库）。
-- 执行约定：工具单次只执行一条语句，请按分号分段逐条执行；全部幂等可重复。
-- 安全约定：
--   1) 占位成员 owner_id 使用合成 'guest_<md5hex>'，永不可能等于 auth.uid()（真实成员为 'wx:...' 或 uuid），
--      因此 is_family_member() 与全部既有 RLS 策略零改动、零越权。
--   2) 所有写占位行的操作走 SECURITY DEFINER RPC，内部显式校验调用者 auth.uid() 是本家庭正式 user 成员。
--   3) 删除占位：名下未删任务释放为未指派（assignee_id=''，viewerViewType 归入待办可接）。
--   4) 认领合并：占位名下全部任务 assignee_id/assignee_name 原子转给目标已加入真实成员，再删占位行。

-- 1) 成员类型列：user = 微信已加入成员；guest = 未加入占位成员。存量行默认 user，零数据迁移。
ALTER TABLE family_members ADD COLUMN IF NOT EXISTS member_kind text NOT NULL DEFAULT 'user';

-- 2) 新建占位成员（幂等：同名 user/guest 已存在则直接返回已有行，不重复建）
CREATE OR REPLACE FUNCTION public.add_guest_member(p_family_id bigint, p_name text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := auth.uid();
  v_raw text := BTRIM(COALESCE(p_name, ''));
  v_id bigint;
  v_owner text;
  v_row record;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM family_members WHERE family_id = p_family_id AND owner_id = v_uid AND COALESCE(member_kind, 'user') = 'user') THEN
    RAISE EXCEPTION '无权操作该家庭';
  END IF;
  IF v_raw = '' THEN
    RAISE EXCEPTION '请填写家人称呼';
  END IF;
  IF char_length(v_raw) > 12 THEN
    RAISE EXCEPTION '称呼请控制在 12 个字以内';
  END IF;
  SELECT * INTO v_row FROM family_members
    WHERE family_id = p_family_id AND BTRIM(COALESCE(display_name, '')) = v_raw
    ORDER BY (COALESCE(member_kind, 'user') = 'user') DESC, id ASC LIMIT 1;
  IF FOUND THEN
    RETURN json_build_object('id', v_row.id, 'ownerId', v_row.owner_id, 'name', v_row.display_name, 'isVirtual', COALESCE(v_row.member_kind, 'user') = 'guest');
  END IF;
  v_owner := 'guest_' || md5(random()::text || clock_timestamp()::text || v_uid);
  INSERT INTO family_members (family_id, owner_id, display_name, role, member_kind)
  VALUES (p_family_id, v_owner, v_raw, 'member', 'guest')
  RETURNING id INTO v_id;
  RETURN json_build_object('id', v_id, 'ownerId', v_owner, 'name', v_raw, 'isVirtual', true);
END;
$function$;

-- 3) 移除占位成员（任务释放为待认领）
CREATE OR REPLACE FUNCTION public.remove_guest_member(p_member_id bigint)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := auth.uid();
  v_row record;
  v_tasks int := 0;
BEGIN
  SELECT * INTO v_row FROM family_members WHERE id = p_member_id;
  IF NOT FOUND THEN
    RETURN json_build_object('removed', false, 'tasksReleased', 0);
  END IF;
  IF COALESCE(v_row.member_kind, 'user') <> 'guest' THEN
    RAISE EXCEPTION '只能移除非正式占位成员';
  END IF;
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM family_members WHERE family_id = v_row.family_id AND owner_id = v_uid AND COALESCE(member_kind, 'user') = 'user') THEN
    RAISE EXCEPTION '无权操作该家庭';
  END IF;
  UPDATE tasks SET assignee_id = '', assignee_name = '', updated_at = now()
    WHERE family_id = v_row.family_id AND assignee_id = v_row.owner_id AND COALESCE(deleted_at, 0) = 0;
  GET DIAGNOSTICS v_tasks = ROW_COUNT;
  DELETE FROM family_members WHERE id = p_member_id AND COALESCE(member_kind, 'user') = 'guest';
  RETURN json_build_object('removed', true, 'tasksReleased', v_tasks);
END;
$function$;

-- 4) 认领合并占位成员（p_target_owner_id 缺省为本人 auth.uid()，也可指定家庭内任一真实 user）
CREATE OR REPLACE FUNCTION public.claim_guest_member(p_guest_member_id bigint, p_target_owner_id text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := auth.uid();
  v_row record;
  v_target text := COALESCE(NULLIF(BTRIM(COALESCE(p_target_owner_id, '')), ''), v_uid);
  v_target_row record;
  v_tasks int := 0;
BEGIN
  SELECT * INTO v_row FROM family_members WHERE id = p_guest_member_id;
  IF NOT FOUND THEN
    RETURN json_build_object('claimed', false, 'movedTasks', 0);
  END IF;
  IF COALESCE(v_row.member_kind, 'user') <> 'guest' THEN
    RAISE EXCEPTION '该成员已是正式成员，无需认领';
  END IF;
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM family_members WHERE family_id = v_row.family_id AND owner_id = v_uid AND COALESCE(member_kind, 'user') = 'user') THEN
    RAISE EXCEPTION '无权操作该家庭';
  END IF;
  SELECT * INTO v_target_row FROM family_members
    WHERE family_id = v_row.family_id AND owner_id = v_target AND COALESCE(member_kind, 'user') = 'user'
    LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION '认领目标必须是本家庭已加入的微信成员';
  END IF;
  UPDATE tasks SET assignee_id = v_target_row.owner_id, assignee_name = v_target_row.display_name, updated_at = now()
    WHERE family_id = v_row.family_id AND assignee_id = v_row.owner_id;
  GET DIAGNOSTICS v_tasks = ROW_COUNT;
  DELETE FROM family_members WHERE id = p_guest_member_id AND COALESCE(member_kind, 'user') = 'guest';
  RETURN json_build_object('claimed', true, 'movedTasks', v_tasks, 'targetOwnerId', v_target_row.owner_id, 'targetName', v_target_row.display_name);
END;
$function$;

-- 5) 邀请卡信息（非成员受 families_read RLS 限制查不到家庭名，由本函数最小披露家庭名与管理员昵称）
CREATE OR REPLACE FUNCTION public.get_invite_info(p_invite text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := UPPER(BTRIM(COALESCE(p_invite, '')));
  v_fam record;
  v_owner_name text := '';
BEGIN
  IF v_code = '' THEN
    RETURN json_build_object('valid', false);
  END IF;
  SELECT id, name, owner_id INTO v_fam FROM families WHERE UPPER(invite_code) = v_code LIMIT 1;
  IF NOT FOUND THEN
    RETURN json_build_object('valid', false);
  END IF;
  SELECT display_name INTO v_owner_name FROM family_members WHERE family_id = v_fam.id AND role = 'admin' ORDER BY id ASC LIMIT 1;
  RETURN json_build_object('valid', true, 'familyId', v_fam.id, 'familyName', COALESCE(v_fam.name, '我们的家'), 'inviterName', COALESCE(v_owner_name, '家人'));
END;
$function$;

-- 回滚参考（需先在云端确认无占位数据）：
-- DROP FUNCTION IF EXISTS public.get_invite_info(text);
-- DROP FUNCTION IF EXISTS public.claim_guest_member(bigint, text);
-- DROP FUNCTION IF EXISTS public.remove_guest_member(bigint);
-- DROP FUNCTION IF EXISTS public.add_guest_member(bigint, text);
-- 占位数据清理后再执行：ALTER TABLE family_members DROP COLUMN IF EXISTS member_kind;
