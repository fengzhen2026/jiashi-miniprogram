-- 家序 · 占位（待加入）成员改名 RPC：rename_guest_member(p_member_id bigint, p_new_name text)
-- 规则：
--   1) 权限与 add_guest_member / remove_guest_member 对齐：本家正式成员（member_kind='user'）即可操作，不限管理员。
--   2) 目标行必须是本表 member_kind='guest' 的占位成员；正式成员称呼只能本人通过 updateMyName 修改。
--   3) 称呼 BTRIM 后 1–12 码点（与 CHAR_LENGTH、trg_member_display_name 触发器口径一致）。
--   4) 禁止与本家其他成员（含真人与占位）BTRIM 后同名，避免 add_guest_member 同名幂等/认领混淆。
--   5) 只改 display_name 与 tasks.assignee_name（冗余负责人名），不动 owner_id（guest_xxx），任务与家藏归属不断链。
-- 执行方式：逐条单语句执行（MCP exec_sql 不支持多语句），文件含 1 条 CREATE OR REPLACE。

CREATE OR REPLACE FUNCTION public.rename_guest_member(p_member_id bigint, p_new_name text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := auth.uid();
  v_raw text := BTRIM(COALESCE(p_new_name, ''));
  v_row record;
  v_tasks int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录后再操作';
  END IF;
  IF p_member_id IS NULL THEN
    RAISE EXCEPTION '成员参数无效';
  END IF;
  SELECT * INTO v_row FROM family_members WHERE id = p_member_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION '该占位成员不存在或已被移除';
  END IF;
  IF COALESCE(v_row.member_kind, 'user') <> 'guest' THEN
    RAISE EXCEPTION '只能修改待加入占位成员的称呼，正式成员请本人修改';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM family_members
    WHERE family_id = v_row.family_id AND owner_id = v_uid AND COALESCE(member_kind, 'user') = 'user'
  ) THEN
    RAISE EXCEPTION '无权操作该家庭';
  END IF;
  IF v_raw = '' OR CHAR_LENGTH(v_raw) > 12 THEN
    RAISE EXCEPTION '称呼需为 1–12 个字';
  END IF;
  IF EXISTS (
    SELECT 1 FROM family_members
    WHERE family_id = v_row.family_id AND id <> p_member_id AND BTRIM(COALESCE(display_name, '')) = v_raw
  ) THEN
    RAISE EXCEPTION '本家已有同名成员「%」，请换一个称呼', v_raw;
  END IF;
  IF BTRIM(COALESCE(v_row.display_name, '')) = v_raw THEN
    RETURN json_build_object('renamed', true, 'unchanged', true, 'id', v_row.id, 'ownerId', v_row.owner_id, 'name', v_raw, 'updatedTasks', 0);
  END IF;
  UPDATE family_members SET display_name = v_raw
    WHERE id = p_member_id AND COALESCE(member_kind, 'user') = 'guest';
  UPDATE tasks SET assignee_name = v_raw, updated_at = now()
    WHERE family_id = v_row.family_id AND assignee_id = v_row.owner_id AND COALESCE(assignee_name, '') <> v_raw;
  GET DIAGNOSTICS v_tasks = ROW_COUNT;
  RETURN json_build_object('renamed', true, 'unchanged', false, 'id', v_row.id, 'ownerId', v_row.owner_id, 'name', v_raw, 'updatedTasks', v_tasks);
END;
$function$;

-- 回滚：
-- DROP FUNCTION IF EXISTS public.rename_guest_member(bigint, text);
