-- 家序 · 到期提醒分发（P0）字段迁移
-- remind_json：任务级提醒结构 {scene, rules[], states[], status}，随行存储（TEXT）。
-- 生成/联动/解析逻辑见 utils/remind.js（initRemindJsonForCreate / patchRemindJson / parseRemindJson）。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）；幂等（IF NOT EXISTS），重复执行安全。
-- 旧任务列为空串 → parseRemindJson 返回 null → 端内不提醒，天然兼容历史数据。

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS remind_json TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN tasks.remind_json IS '到期提醒分发结构（utils/remind.js）：scene/rules/states/status，空串=无提醒';
