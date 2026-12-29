-- 家序 · 方案 B：家庭名与称呼长度口径云端收口
-- 口径：家庭名 trim 后 1–20 字（对齐 rename_family）；称呼 trim 后 1–12 字（对齐 join_family / add_guest_member）
-- 执行前已实查存量：families 最长 8 字、family_members.display_name 最长 2 字，无超长或空白行。

-- 1. create_family：家庭名 BTRIM + 1–20 字校验；创建者称呼 trim + ≤12 字校验（参数名保持不变，兼容客户端 RPC 契约）
CREATE OR REPLACE FUNCTION public.create_family(family_name text, family_invite_code text, display text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  new_id BIGINT;
  who TEXT;
  fam_name TEXT := BTRIM(COALESCE(family_name, ''));
BEGIN
  IF fam_name = '' OR CHAR_LENGTH(fam_name) > 20 THEN
    RAISE EXCEPTION '家庭名需为 1–20 个字';
  END IF;
  who := NULLIF(BTRIM(COALESCE(display, '')), '');
  IF who IS NULL THEN
    who := '管理员';
  END IF;
  IF CHAR_LENGTH(who) > 12 THEN
    RAISE EXCEPTION '称呼需为 1–12 个字';
  END IF;
  INSERT INTO families (owner_id, name, invite_code)
    VALUES (auth.uid(), fam_name, family_invite_code)
    RETURNING id INTO new_id;
  INSERT INTO family_members (family_id, owner_id, display_name, role)
    VALUES (new_id, auth.uid(), who, 'admin');
  RETURN new_id;
END;
$function$;

-- 2. family_members 统一触发器：updateMyName 直写表也受同一长度与 trim 约束保护
CREATE OR REPLACE FUNCTION public.enforce_member_display_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  NEW.display_name := BTRIM(COALESCE(NEW.display_name, ''));
  IF NEW.display_name = '' OR CHAR_LENGTH(NEW.display_name) > 12 THEN
    RAISE EXCEPTION '称呼需为 1–12 个字';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_member_display_name ON public.family_members;
CREATE TRIGGER trg_member_display_name
  BEFORE INSERT OR UPDATE ON public.family_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_member_display_name();
