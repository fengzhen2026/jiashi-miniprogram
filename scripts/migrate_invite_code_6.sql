-- 家序 · 邀请码 8 位 → 6 位（3+3 展示，存储/复制仍为纯 6 位码）与连字符输入兼容
-- 字符集：ABCDEFGHJKLMNPQRSTUVWXYZ23456789（32 字符，排除 O/0/I/1），6 位空间 32^6 ≈ 10.74 亿
-- 安全与兼容说明：
--   1) join_family 保留 invite_attempts 1 小时 5 次失败限流（6 位码空间 10.7 亿，5 次/小时爆破概率约 4.7e-7）。
--   2) 输入统一剥离连字符与空白并转大写：兼容展示格式 A7K-9M2 及用户粘贴带空格。
--   3) 格式同时接受新 6 位码与存量老家庭未重置前的 8 位码，老客户端建家传 8 位码不被 create_family 拦截。
-- 执行方式：以下 3 条 CREATE OR REPLACE 逐条单语句执行（MCP exec_sql 不支持多语句）。

-- 1) regenerate_invite_code：生成 6 位码（签名与权限校验不变）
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
    FOR i IN 1..6 LOOP
      v_code := v_code || SUBSTRING('ABCDEFGHJKLMNPQRSTUVWXYZ23456789' FROM (FLOOR(RANDOM()*32)::INT + 1) FOR 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM families WHERE invite_code = v_code);
  END LOOP;
  UPDATE families SET invite_code = v_code WHERE id = v_fam_id;
  RETURN v_code;
END;
$function$;

-- 2) join_family：邀请码去连字符/空白，兼容 6/8 位；保留 5 次/小时限流与成员幂等
CREATE OR REPLACE FUNCTION public.join_family(invite text, display text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_id BIGINT;
  v_fail_count INT;
  v_code TEXT := UPPER(REGEXP_REPLACE(BTRIM(COALESCE(invite, '')), '[-\s]', '', 'g'));
  v_display TEXT := LEFT(NULLIF(BTRIM(COALESCE(display, '')), ''), 12);
BEGIN
  IF v_code !~ '^[A-Z0-9]{6}$' AND v_code !~ '^[A-Z0-9]{8}$' THEN
    RAISE EXCEPTION '邀请码格式不正确（应为 6 位字母数字）';
  END IF;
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

-- 3) get_invite_info：邀请落地页查询同步去连字符/空白，兼容 6/8 位
CREATE OR REPLACE FUNCTION public.get_invite_info(p_invite text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_code text := UPPER(REGEXP_REPLACE(BTRIM(COALESCE(p_invite, '')), '[-\s]', '', 'g'));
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

-- 回滚参考：regenerate_invite_code 改回 1..8；join_family / get_invite_info 还原自 scripts/migrate_multi_family_rpc.sql 与 scripts/migrate_guest_members.sql
