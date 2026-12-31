-- 家序 · S1 云端起名与徽章落库
-- 1) families 新增 family_icon text（存量 NULL，客户端回退 hashColor(完整家庭名) 首字色块；零数据迁移）
-- 2) 独立 set_family_icon(p_family_id, p_icon)：不做重载，避免 RPC 匹配歧义；19 枚独立硬编码白名单（含 VS16）
-- 3) create_family / rename_family 重定义（签名不变）：空白归一化 BTRIM + 合并连续空白；本人家庭内完全同名硬拦
-- 4) 权限与 RLS 不变；同名只查本人参与家庭（m.owner_id = auth.uid()），不加全库 UNIQUE，防枚举
-- 执行方式：逐条单语句执行（MCP exec_sql 不支持多语句），共 4 条业务语句。

-- [1/4] 新增徽章列
ALTER TABLE public.families ADD COLUMN IF NOT EXISTS family_icon text;

-- [2/4] 独立徽章 RPC
CREATE OR REPLACE FUNCTION public.set_family_icon(p_family_id bigint, p_icon text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_icon text := NULLIF(BTRIM(COALESCE(p_icon, '')), '');
BEGIN
  IF p_family_id IS NULL OR NOT public.is_family_member(p_family_id) THEN
    RAISE EXCEPTION '你不是这个家庭的成员';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM families WHERE id = p_family_id AND owner_id = auth.uid()) THEN
    RAISE EXCEPTION '仅本家庭创建者可修改家庭徽章';
  END IF;
  -- 独立硬编码白名单（19 枚完整字符串，含 VS16），严禁由被校验对象自身派生
  IF v_icon IS NOT NULL AND v_icon NOT IN (
    '🏠','🌸','☀️','🐾','①','②','③',
    '❤️','🎉','🐶','🐱','🌙','⭐','🍀','🎀','📚','🚗','🍼','🎈'
  ) THEN
    RAISE EXCEPTION '徽章不在可选范围内';
  END IF;
  UPDATE public.families SET family_icon = v_icon WHERE id = p_family_id;
  RETURN COALESCE(v_icon, '');
END;
$function$;

-- [3/4] create_family：空白归一化 + 本人家庭内同名硬拦（签名不变）
CREATE OR REPLACE FUNCTION public.create_family(family_name text, family_invite_code text, display text DEFAULT NULL::text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_id BIGINT;
  who TEXT;
  fam_name TEXT := REGEXP_REPLACE(BTRIM(COALESCE(family_name, '')), '\s+', ' ', 'g');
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
  IF EXISTS (
    SELECT 1 FROM family_members m JOIN families f ON f.id = m.family_id
    WHERE m.owner_id = auth.uid() AND REGEXP_REPLACE(BTRIM(COALESCE(f.name, '')), '\s+', ' ', 'g') = fam_name
  ) THEN
    RAISE EXCEPTION '你已有一个叫「%」的家，换个名字或加个小后缀吧', fam_name;
  END IF;
  INSERT INTO families (owner_id, name, invite_code)
    VALUES (auth.uid(), fam_name, family_invite_code)
    RETURNING id INTO new_id;
  INSERT INTO family_members (family_id, owner_id, display_name, role)
    VALUES (new_id, auth.uid(), who, 'admin');
  RETURN new_id;
END;
$function$;

-- [4/4] rename_family：空白归一化 + 本人家庭内同名硬拦（排除自身，签名不变）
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
  v_name := REGEXP_REPLACE(BTRIM(COALESCE(p_new_name, '')), '\s+', ' ', 'g');
  IF v_name IS NULL OR v_name = '' OR CHAR_LENGTH(v_name) > 20 THEN
    RAISE EXCEPTION '家庭名需为 1–20 个字';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM families WHERE id = p_family_id AND owner_id = auth.uid()) THEN
    RAISE EXCEPTION '仅本家庭创建者可修改家庭名';
  END IF;
  IF EXISTS (
    SELECT 1 FROM family_members m JOIN families f ON f.id = m.family_id
    WHERE m.owner_id = auth.uid() AND f.id <> p_family_id
      AND REGEXP_REPLACE(BTRIM(COALESCE(f.name, '')), '\s+', ' ', 'g') = v_name
  ) THEN
    RAISE EXCEPTION '你已有一个叫「%」的家，换个名字或加个小后缀吧', v_name;
  END IF;
  UPDATE families SET name = v_name WHERE id = p_family_id;
  RETURN v_name;
END;
$function$;

-- 回滚（如需）：
-- ALTER TABLE public.families DROP COLUMN IF EXISTS family_icon;
-- DROP FUNCTION IF EXISTS public.set_family_icon(bigint, text);
-- create_family / rename_family 需还原为 scripts/migrate_name_length_guard.sql 与 scripts/migrate_multi_family_rpc.sql 中的旧版定义
