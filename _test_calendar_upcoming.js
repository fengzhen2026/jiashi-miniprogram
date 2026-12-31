// 即将到期列表定向测试（CU1-CU16）· P0 方案 v2 · 2026-12-31
// 验证 utils/calendar.js 的 taskDaysInMonth + collectUpcoming：
//   窗口跨月/跨3月边界、nextDue 去重、无 repeat/每学期原始 dueAt 兜底、
//   done/isClosed 排除、wait_other 保留、remind 缺省兼容、空态、5条截断、同日状态排序。
const calendar = require('./utils/calendar');
const lunar = require('./utils/lunar');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
}

const DAY = 24 * 60 * 60 * 1000;
const RANK = { todo: 0, follow_up: 1, wait_other: 2, done: 3 };
function opts() {
  return {
    windowDays: 30, maxRows: 5,
    isClosed: function (t) { return !!t.closed; },
    rank: function (vt) { return RANK[vt] !== undefined ? RANK[vt] : 9; },
  };
}
function d(y, m, day, hh, mm) { return new Date(y, m - 1, day, hh || 0, mm || 0, 0).getTime(); }
function labels(rows) { return rows.map(function (r) { return r.dayLabel; }); }

// now 固定 2026-12-31 15:20（含时刻，验证窗口按 0 点起算）
const NOW = new Date(2026, 11, 31, 15, 20, 0);

// CU1 今天命中：无 repeat、dueAt 今天上午 → dayLabel=今天
let up = calendar.collectUpcoming([{ id: 'a', title: '今天的事', dueAt: d(2026, 12, 31, 9), viewType: 'todo' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '今天' && up.total === 1,
  'CU1 今天命中', up);

// CU2 明天
up = calendar.collectUpcoming([{ id: 'b', title: '明天的事', dueAt: d(2027, 1, 1, 18), viewType: 'todo' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '明天', 'CU2 明天命中', up);

// CU3 跨月窗口：now=12/31 → 1/15 命中
up = calendar.collectUpcoming([{ id: 'c', title: '1月中', dueAt: d(2027, 1, 15, 10), viewType: 'todo' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '1月15日', 'CU3 跨月窗口命中下月', up);

// CU4 跨 3 月边界：now=1/31 → 窗口至 3/2，无 repeat 任务 dueAt 3/1 命中（v2 修正点）
up = calendar.collectUpcoming([{ id: 'd', title: '3月初', dueAt: d(2027, 3, 1, 9), viewType: 'todo' }], new Date(2027, 0, 31, 10), opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '3月1日', 'CU4 跨3月边界（1/31→3/2）', up);

// CU4b 跨 3 月中间月：now=1/31 → 窗口含 2 月全月，2/15 任务必须命中（月份集合须连续枚举，不可只取首尾月）
up = calendar.collectUpcoming([{ id: 'd2', title: '2月中', dueAt: d(2027, 2, 15, 9), viewType: 'todo' }], new Date(2027, 0, 31, 10), opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '2月15日', 'CU4b 跨3月中间月（2月）不漏', up);

// CU5 每周去重：每周三，30 天窗口多次命中 → 仅 1 行，nextDue=最近一个周三（2027-01-06）
up = calendar.collectUpcoming([{ id: 'e', title: '每周三还书', dueAt: d(2026, 12, 30, 9), repeat: '每周三', viewType: 'todo' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].dueTs === d(2027, 1, 6) && up.rows[0].dayLabel === '1月6日',
  'CU5 每周任务去重取 nextDue', up);

// CU6 无 repeat 逾期排除：dueAt 昨天 → 不进列表（归顶部提示条）
up = calendar.collectUpcoming([{ id: 'f', title: '昨天逾期', dueAt: d(2026, 12, 30, 9), viewType: 'todo' }], NOW, opts());
ok(up.total === 0 && up.rows.length === 0, 'CU6 无repeat逾期不进列表', up);

// CU7 done 排除
up = calendar.collectUpcoming([{ id: 'g', title: '已完成', dueAt: d(2027, 1, 2), viewType: 'done' }], NOW, opts());
ok(up.total === 0, 'CU7 done 排除', up);

// CU8 isClosed 排除
up = calendar.collectUpcoming([{ id: 'h', title: '已作废', dueAt: d(2027, 1, 2), viewType: 'todo', closed: true }], NOW, opts());
ok(up.total === 0, 'CU8 isClosed 排除', up);

// CU9 等对方保留
up = calendar.collectUpcoming([{ id: 'i', title: '等对方办', dueAt: d(2027, 1, 5), viewType: 'wait_other' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].viewType === 'wait_other', 'CU9 wait_other 保留', up);

// CU10 每学期兜底：expandRepeat 返回空 → 原始 dueAt 当天命中一次
up = calendar.collectUpcoming([{ id: 'j', title: '每学期', dueAt: d(2027, 1, 20, 8), repeat: '每学期', viewType: 'todo' }], NOW, opts());
ok(up.rows.length === 1 && up.rows[0].dayLabel === '1月20日', 'CU10 每学期原始dueAt兜底', up);

// CU11 remind 标记：active 显示 label；非 active / 缺省 → 空串
const remindOn = { scene: 'A', rules: [{ kind: 'offset', offsetMinutes: -2880, channel: 'push+inbox', label: '提前2天' }], states: ['pending'], status: 'active' };
up = calendar.collectUpcoming([{ id: 'k1', title: '有提醒', dueAt: d(2027, 1, 4), viewType: 'todo', remind: remindOn }], NOW, opts());
ok(up.rows[0].remindLabel === '提前2天', 'CU11a remind active 显示label', up.rows[0]);
up = calendar.collectUpcoming([{ id: 'k2', title: '无remind', dueAt: d(2027, 1, 4), viewType: 'todo' }], NOW, opts());
ok(up.rows[0].remindLabel === '', 'CU11b remind 缺省不显示', up.rows[0]);
up = calendar.collectUpcoming([{ id: 'k3', title: '提醒停用', dueAt: d(2027, 1, 4), viewType: 'todo', remind: { status: 'off', rules: [{ label: '提前2天' }] } }], NOW, opts());
ok(up.rows[0].remindLabel === '', 'CU11c remind 非 active 不显示', up.rows[0]);

// CU12 空窗口：全部被排除 → rows 空
up = calendar.collectUpcoming([{ id: 'l', title: '逾期', dueAt: d(2026, 12, 1), viewType: 'todo' }], NOW, opts());
ok(up.total === 0 && up.rows.length === 0 && up.more === 0, 'CU12 空窗口', up);

// CU13 截断：7 条不同日 → 前 5 条 + more=2
const many = [];
for (let i = 0; i < 7; i++) many.push({ id: 'm' + i, title: '任务' + i, dueAt: d(2027, 1, 2 + i, 9), viewType: 'todo' });
up = calendar.collectUpcoming(many, NOW, opts());
ok(up.rows.length === 5 && up.total === 7 && up.more === 2, 'CU13 5条截断与more计数', { rows: up.rows.length, total: up.total, more: up.more });

// CU14 排序：日期升序；同日按状态权重（todo 在 wait_other 前）
up = calendar.collectUpcoming([
  { id: 'n1', title: '等对方', dueAt: d(2027, 1, 2, 8), viewType: 'wait_other' },
  { id: 'n2', title: '待办', dueAt: d(2027, 1, 2, 20), viewType: 'todo' },
  { id: 'n3', title: '更晚', dueAt: d(2027, 1, 9), viewType: 'todo' },
], NOW, opts());
ok(up.rows[0].id === 'n2' && up.rows[1].id === 'n1' && up.rows[2].id === 'n3',
  'CU14 日期升序+同日状态权重', labels(up.rows));

// CU15 农历生日：正月十五动态投影进窗口（日期由 lunar2solar 计算，不硬编码）
const conv2027 = lunar.lunar2solar(2027, 1, 15, false);
const bdayTs = d(conv2027.cYear, conv2027.cMonth, conv2027.cDay);
const nowNear = new Date(bdayTs - 10 * DAY);
up = calendar.collectUpcoming([{ id: 'o', title: '女儿生日', dueAt: d(2026, 6, 1), repeat: '每年', viewType: 'todo',
  calendarType: 'lunar', lunarMonth: 1, lunarDay: 15, isLeapMonth: false }], nowNear, opts());
ok(up.rows.length === 1 && up.rows[0].dueTs === bdayTs, 'CU15 农历生日投影进窗口', { conv: conv2027, up: up.rows });

// CU16 taskDaysInMonth 与月网格口径等价：无 repeat 当月命中；无效 dueAt 空
ok(JSON.stringify(calendar.taskDaysInMonth(d(2027, 1, 15, 9), '', 2027, 1)) === '[15]', 'CU16a 无repeat当月命中');
ok(calendar.taskDaysInMonth(null, '', 2027, 1).length === 0 && calendar.taskDaysInMonth(NaN, '', 2027, 1).length === 0, 'CU16b 无效dueAt为空');
ok(JSON.stringify(calendar.taskDaysInMonth(d(2026, 12, 30), '每周三', 2027, 1)) === '[6,13,20,27]', 'CU16c 每周投影2027年1月', calendar.taskDaysInMonth(d(2026, 12, 30), '每周三', 2027, 1));

console.log('----');
console.log('PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail > 0 ? 1 : 0);
