-- 家序 · 阶段 0.2 多家庭 RPC 参数化（已执行于云端）
-- 背景：regenerate_invite_code() 按 owner_id=auth.uid() LIMIT 1 取「第一家」，
--       一人多家庭时会重置错家的邀请码。改为显式 p_family_id 并双校验（owner + 成员身份）。
--       新建 rename_family(p_family_id, p_new_name) 供本家管理员改家庭名。
--       join_family 保留 (family_id, owner_id) 幂等，不新增 display_name 唯一硬拦
--       （一人多号允许可区分称呼，重复称呼由 family 页 dupHint 提示）；补 trim/长度收口。

CREATE OR REPLACE FUNCTION public.regenerate_invite_code(p_family_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_fam_id BIGINT;
  v_code TEXT;
  i INT;
BEGIN
  IF p_family_id IS NULL THEN
    RAISE EXCEPTION '缺少家庭标识';
  END IF;
  IF NOT public.is_family_member(p_family_id) THEN
    RAISE EXCEPTION '你不是这个家庭的成员';
  END IF;
  SELECT id INTO v_fam_id FROM families WHERE id = p_family_id AND owner_id = auth.uid();
  IF v_fam_id IS NULL THEN
    RAISE EXCEPTION '仅本家庭创建者可重置邀请码';
  END IF;
  LOOP
    v_code := '';
    FOR i IN 1..8 LOOP
      v_code := v_code || SUBSTRING('ABCDEFGHJKLMNPQRSTUVWXYZ23456789' FROM (FLOOR(RANDOM()*32)::INT + 1) FOR 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM families WHERE invite_code = v_code);
  END LOOP;
  UPDATE families SET invite_code = v_code WHERE id = v_fam_id;
  RETURN v_code;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rename_family(p_family_id bigint, p_new_name text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_name TEXT;
BEGIN
  IF p_family_id IS NULL THEN
    RAISE EXCEPTION '缺少家庭标识';
  END IF;
  IF NOT public.is_family_member(p_family_id) THEN
    RAISE EXCEPTION '你不是这个家庭的成员';
  END IF;
  v_name := NULLIF(BTRIM(COALESCE(p_new_name, '')), '');
  IF v_name IS NULL OR CHAR_LENGTH(v_name) > 20 THEN
    RAISE EXCEPTION '家庭名需为 1–20 个字';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM families WHERE id = p_family_id AND owner_id = auth.uid()) THEN
    RAISE EXCEPTION '仅本家庭创建者可修改家庭名';
  END IF;
  UPDATE families SET name = v_name WHERE id = p_family_id;
  RETURN v_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.join_family(invite text, display text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_id BIGINT;
  v_fail_count INT;
  v_code TEXT := UPPER(BTRIM(COALESCE(invite, '')));
  v_display TEXT := LEFT(NULLIF(BTRIM(COALESCE(display, '')), ''), 12);
BEGIN
  SELECT count(*) INTO v_fail_count FROM invite_attempts
    WHERE attempter = auth.uid() AND succeeded = false AND created_at > now() - INTERVAL '1 hour';
  IF v_fail_count >= 5 THEN
    RAISE EXCEPTION '尝试次数过多，请 30 分钟后再试';
  END IF;
  SELECT id INTO target_id FROM families WHERE UPPER(invite_code) = v_code;
  IF target_id IS NULL THEN
    INSERT INTO invite_attempts (attempter, invite_tried, succeeded) VALUES (auth.uid(), v_code, false);
    RAISE EXCEPTION '邀请码无效';
  END IF;
  DELETE FROM invite_attempts WHERE attempter = auth.uid() AND succeeded = false;
  INSERT INTO family_members (family_id, owner_id, display_name, role)
    VALUES (target_id, auth.uid(), COALESCE(v_display, '家人'), 'member')
    ON CONFLICT (family_id, owner_id) DO NOTHING;
  RETURN target_id;
END;
$function$;

-- 删除无参重载，杜绝多家庭下误重置「第一家」邀请码
DROP FUNCTION IF EXISTS public.regenerate_invite_code();
