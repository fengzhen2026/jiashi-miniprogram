-- 家序 · memories 删除策略补齐（配合记忆页长按删除）
-- 背景：memories 自动沉淀家庭共享的人物/地点/偏好，读取范围是家庭粒度（is_family_member）。
-- 本策略允许家庭成员删除本家庭内的记忆条目；需在 Supabase SQL Editor 执行一次。
-- 若库中已有同名 DELETE 策略则覆盖，不影响 SELECT / INSERT / UPDATE 策略。

begin;

drop policy if exists memories_delete on public.memories;
create policy memories_delete on public.memories
  for delete to authenticated, anon
  using (family_id is not null and is_family_member(family_id));

commit;
