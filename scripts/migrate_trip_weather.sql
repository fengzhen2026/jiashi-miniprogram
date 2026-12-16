-- 家序 · 目的地天气提醒 DB 变更（幂等，2026-12-15）
--
-- 用法：在 WorkBuddy 云数据库工具中逐条执行（每次只执行一条语句）。
--       也可在对话里说「执行 scripts/migrate_trip_weather.sql」，由我逐条执行。
--
-- 说明：
--   1) 已在当前应用执行完毕，两条 ALTER 均返回成功，复查 information_schema 确认列存在；
--   2) 本脚本不新增 RLS policy。tasks_read / tasks_insert / tasks_update 按
--      is_family_member(family_id) 做家庭隔离；tasks_delete 已于 2026-12-16
--      重建为 USING (is_family_member(family_id))，并新增 deleted_at 软删除列，
--      详见 scripts/migrate_recycle_bin.sql。权限判断一律以 db_list_rls 实测为准，
--      不要依据本文件历史注释推断；新增列自动继承表级权限。
--      方案 v2 里曾建议新建 USING (true) 的 FOR ALL 策略，那会绕过家庭隔离，已废弃，切勿执行；
--   3) 表级 GRANT SELECT,INSERT,UPDATE ON tasks TO authenticated,anon 已存在，无需重发；
--   4) 旧数据不迁移：trip 为 NULL、trip_date 为 0，前端按标题只读回填展示。

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS trip jsonb DEFAULT NULL;

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS trip_date bigint DEFAULT 0;

-- 验证（只读）：
-- SELECT column_name, data_type, column_default
-- FROM information_schema.columns
-- WHERE table_name = 'tasks' AND column_name IN ('trip', 'trip_date')
-- ORDER BY column_name;
-- 预期：trip jsonb NULL；trip_date bigint 0
