-- 家序 · 家庭档案 P0：tasks 增加档案/生日所需四列
-- 目标：cloud-store taskToRow/rowToTask 尚未落盘的生日事实（meta）与场景识别键（kind），
--       同时为 P1 派生待办预留 source_id / source_seq（P0 只留空，不写入逻辑）。
-- 幂等：全部 IF NOT EXISTS；仅增量列与索引，不改 RLS、不改已有数据。
-- 执行：云库迁移模式（管理员），单条执行；先跑本脚本再发版小程序。

-- 1) 生日 / 派生元数据：{relation, calendarType, lunarMonth, lunarDay, isLeapMonth, advanceDays}
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2) 任务类型键：'birthday' = 生日；P1 预留 'expire' / 'borrow' / 'lottery' / 'bill'
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT '';

-- 3) 派生待办指向源条目 id（home_items.id 或档案表 id），P0 留空
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT '';

-- 4) 改期「作废 + 新建」版本号，P1 去重用，P0 留 0
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_seq integer NOT NULL DEFAULT 0;

-- 5) 部分索引：非空才进索引
CREATE INDEX IF NOT EXISTS idx_tasks_kind ON tasks (kind) WHERE kind <> '';
CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks (source_id) WHERE source_id <> '';

-- 6) 列注释
COMMENT ON COLUMN tasks.meta IS '任务扩展元数据 jsonb：生日={relation,calendarType,lunarMonth,lunarDay,isLeapMonth,advanceDays}；派生待办={advanceDays,sourceType}；非档案任务为空对象';
COMMENT ON COLUMN tasks.kind IS '任务类型键：birthday=生日；P1 预留 expire/borrow/lottery/bill；空串=普通待办';
COMMENT ON COLUMN tasks.source_id IS '派生待办指向的源条目 id（home_items.id / 档案表 id）；空串=非派生任务';
COMMENT ON COLUMN tasks.source_seq IS '派生待办版本号：源条目改期时旧待办作废 + 新建序号 +1；0=未用';
