-- 家藏 · 信息类双模板迁移（V1）
-- 内容：home_items 加 type / value / expire_at 三列 + expire_at 索引。
-- 幂等：可重复执行；RLS 策略不变（新列继承表级策略，读仍按 owner/家庭隔离）。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）。
-- 注意：老数据不回填 type（全部视为 item，前端按默认值兼容）；value 为信息类内容值，
--       敏感类（账号）默认不写入此列（只存小程序本地），开启「共享给家人」后才落云端。

-- 1) 记录类型：item 物品 / info 信息（默认 item，老数据平滑兼容）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS type text NOT NULL DEFAULT 'item';

-- 2) 信息内容值（非敏感值或已显式共享的敏感值；敏感且未共享时前端置空）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS value text;

-- 3) 有效期（ISO 日期串，如 2027-03-15；可空 = 无期限；物品保质期与信息到期日共用）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS expire_at text;

-- 4) 临期筛选索引（v1 仅被动展示，索引为后续按临期查询预留）
CREATE INDEX IF NOT EXISTS idx_home_items_expire ON home_items (expire_at) WHERE expire_at IS NOT NULL;
