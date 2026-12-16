-- 家序 · 云端运行时配置初始化（天气凭据）
-- 边界：本脚本只初始化 app_config；tasks.deleted_at 与 tasks_delete RLS
--       见 scripts/migrate_recycle_bin.sql，勿在此混入事务表变更。
-- 用法：在 WorkBuddy 云服务的数据库工具中执行本文件；或在对话里说
--       「执行 scripts/init_app_config.sql」，由我通过云数据库工具执行。
--
-- 说明：
--   1) 幂等：重复执行不会报错，只会更新 value 和 updated_at；
--   2) 前端 utils/remote-config.js 从 app_config 读取 weather_key / weather_host，
--      不在代码里硬编码 key；任一字段缺失时天气降级到公共源；
--   3) 换 key 或重建云环境时，把下方 WEATHER_KEY_PLACEHOLDER 替换为真实 key 再执行。
--      不要把真实 key 提交进仓库：本文件特意只保留占位符。
--   4) app_config 已有 app_config_read_all（SELECT using true）策略，
--      登录前也能读，无需改动 RLS。

INSERT INTO app_config (config_key, value)
VALUES
  ('weather_key', 'WEATHER_KEY_PLACEHOLDER'),
  ('weather_host', 'j96422nd5b.re.qweatherapi.com')
ON CONFLICT (config_key) DO UPDATE
SET value = EXCLUDED.value, updated_at = now();

-- 验证：执行后应返回两行
-- SELECT config_key, value, updated_at FROM app_config ORDER BY config_key;
