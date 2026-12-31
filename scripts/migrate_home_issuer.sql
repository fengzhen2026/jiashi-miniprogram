-- 家藏 · 平台 / 发卡方迁移（issuer）
-- 内容：home_items 加 issuer 一列（平台 / 发卡方 / 品牌 / 机构，与分类正交）。
-- 幂等：可重复执行；RLS 策略不变（issuer 仅作检索、辨认与去重，不参与权限判定）。
-- 用法：每条语句单独在云数据库执行（工具不支持多语句）。
-- 语义：issuer = 自由文本 <= 20 字（中石化 / 特来电 / 腾讯视频 / iCloud / 人保 / 自如…）；
--       历史行默认空串（前端显示「未填平台」，不反解析标题猜平台）；仅信息类写入，物品恒为空串。
-- 注意：上线顺序 = 先执行本迁移，再发版小程序（未加列时写入 issuer 会报列不存在）。

-- 1) 平台 / 发卡方
ALTER TABLE home_items ADD COLUMN IF NOT EXISTS issuer text NOT NULL DEFAULT '';
COMMENT ON COLUMN home_items.issuer IS '平台/发卡方：卡券=发卡平台、会员=品牌、保单=保险公司、合同=对方、证件=发证机关；<=20字自由文本，仅检索/辨认/去重，不参与 RLS';

-- 2) 平台筛选索引（按平台查同平台的卡券）；（WHERE issuer <> ''）部分索引只覆盖非空值
CREATE INDEX IF NOT EXISTS idx_home_items_issuer ON home_items (issuer) WHERE issuer <> '';
