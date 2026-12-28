-- 家藏 · 归属人标注迁移（P0）
-- 内容：home_items 加 belong_to 一列 + 归属筛选索引。
-- 幂等：可重复执行；RLS 策略不变（归属字段仅作标注与筛选，不参与权限判定）。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）。
-- 语义：belong_to = 家庭成员 owner_id / 'family'（全家共用） / ''（未指定，历史行兜底为记录人自己）。
--       与 owner_id（记录人，决定读写权）、visibility（可见范围）三轴分离，禁止用于权限过滤。

-- 1) 物品属于谁（纯标注字段，不参与 RLS）
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS belong_to text NOT NULL DEFAULT '';
COMMENT ON COLUMN home_items.belong_to IS '物品属于谁：家庭成员 owner_id / family（全家共用） / 空串（未指定，展示兜底为记录人）；仅标注与筛选，不参与 RLS';

-- 2) 按归属人筛选索引（按当前家庭+归属查询）
CREATE INDEX IF NOT EXISTS idx_home_items_belong ON home_items (belong_to);
