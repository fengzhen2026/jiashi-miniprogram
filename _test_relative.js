// 家序 · 列表相对日期前缀回归测试
// 运行：node _test_relative.js
// 重点覆盖：自然日对齐（时刻不影响）、跨月、跨年、界外返回空串。

const due = require('./utils/due');

let pass = 0;
let fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + ' → 期望 "' + expected + '"，实际 "' + actual + '"');
}

function at(y, m, d, h, mi) {
  return new Date(y, m - 1, d, h || 0, mi || 0, 0, 0).getTime();
}

const now = at(2026, 12, 8, 17, 30);

console.log('[1] 一周内的相对日');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now), '今天', '同日早于当前时刻仍算今天');
eq(due.toRelativeDay(at(2026, 12, 8, 23, 59), now), '今天', '同日深夜仍算今天');
eq(due.toRelativeDay(at(2026, 12, 9, 8, 0), now), '明天', '12-09 = 明天');
eq(due.toRelativeDay(at(2026, 12, 10, 8, 0), now), '后天', '12-10 = 后天');
eq(due.toRelativeDay(at(2026, 12, 11, 8, 0), now), '3天后', '12-11 = 3天后');
eq(due.toRelativeDay(at(2026, 12, 15, 23, 0), now), '7天后', '第 7 天仍给前缀');
eq(due.toRelativeDay(at(2026, 12, 16, 0, 30), now), '', '第 8 天回到绝对日期');

console.log('[2] 24 小时内已过时刻：超时N小时 / N分钟');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now, 'todo', true), '超时8小时', '09:00 到 17:30 = 超时8小时');
eq(due.toRelativeDay(at(2026, 12, 8, 6, 0), now, 'todo', true), '超时11小时', '06:00 = 超时11小时');
eq(due.toRelativeDay(at(2026, 12, 8, 0, 30), now, 'todo', true), '超时17小时', '当日零点后 17 小时');
eq(due.toRelativeDay(at(2026, 12, 8, 16, 45), now, 'todo', true), '超时45分钟', '不足 1 小时给分钟');
eq(due.toRelativeDay(at(2026, 12, 8, 17, 29), now, 'todo', true), '超时1分钟', '刚过 1 分钟');
eq(due.toRelativeDay(at(2026, 12, 8, 17, 30), now, 'todo', true), '今天', '刚到点不算超时');
eq(due.toRelativeDay(at(2026, 12, 8, 18, 0), now, 'todo', true), '今天', '未到点仍是今天');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now, 'done', true), '今天', '已完成不显示超时');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now, 'todo', false), '今天', '不含具体时刻的事项不算超时（09:00 是占位值）');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now, 'todo'), '今天', '缺省 hasClock 视为不含时刻');

console.log('[2b] 跨天一律「昨天」（含未满 24 小时，超时仅保留当天过点）');
eq(due.toRelativeDay(at(2026, 12, 7, 20, 0), now, 'todo', true), '昨天', '昨天 20:00（21.5h）也直接说昨天');
eq(due.toRelativeDay(at(2026, 12, 7, 18, 0), now, 'todo', true), '昨天', '昨天 18:00（23.5h）直接说昨天');
eq(due.toRelativeDay(at(2026, 12, 7, 17, 35), now, 'todo', true), '昨天', '昨天 17:35 跨天说昨天');
eq(due.toRelativeDay(at(2026, 12, 7, 23, 50), at(2026, 12, 8, 0, 20), 'todo', true), '昨天', '昨夜 23:50 到今 00:20 说昨天，不说超时30分钟');
eq(due.toRelativeDay(at(2026, 12, 7, 17, 30), now, 'todo', true), '昨天', '满 24h 昨天也说昨天');
eq(due.toRelativeDay(at(2026, 12, 7, 17, 0), now, 'todo', true), '昨天', '24.5h 昨天说昨天');
eq(due.toRelativeDay(at(2026, 12, 7, 20, 0), now, 'todo', false), '昨天', '未写时刻昨天直接说昨天');

console.log('[3] 过去：昨天说「昨天」，更早说「逾期N天」');
eq(due.toRelativeDay(at(2026, 12, 7, 10, 0), now, 'todo'), '昨天', '昨天 → 昨天');
eq(due.toRelativeDay(at(2026, 12, 6, 9, 0), now, 'todo'), '逾期2天', '12-06 → 逾期2天');
eq(due.toRelativeDay(at(2026, 12, 5, 9, 0), now, 'wait_other'), '逾期3天', '12-05 → 逾期3天');
eq(due.toRelativeDay(at(2026, 11, 8, 9, 0), now, 'follow_up'), '逾期30天', '第 30 天仍给前缀');
eq(due.toRelativeDay(at(2026, 11, 7, 9, 0), now, 'todo'), '长期未处理', '第 31 天改说长期未处理');
eq(due.toRelativeDay(at(2026, 12, 7, 10, 0), now), '昨天', '缺省 state 视为未完成');
eq(due.toRelativeDay(at(2026, 12, 7, 10, 0), now, 'done'), '昨天', '已完成的昨天不说「逾期」');

console.log('[4] 过去：已完成项说「昨天/前天/N天前」');
eq(due.toRelativeDay(at(2026, 12, 7, 20, 0), now, 'done'), '昨天', '昨天完成');
eq(due.toRelativeDay(at(2026, 12, 6, 20, 0), now, 'done'), '前天', '前天完成');
eq(due.toRelativeDay(at(2026, 12, 5, 20, 0), now, 'done'), '3天前', '3 天前完成');
eq(due.toRelativeDay(at(2026, 12, 1, 20, 0), now, 'done'), '7天前', '第 7 天仍给前缀');
eq(due.toRelativeDay(at(2026, 11, 30, 20, 0), now, 'done'), '', '第 8 天回到绝对日期');
eq(due.toRelativeDay(at(2026, 12, 8, 9, 0), now, 'done'), '今天', '今天完成仍是「今天」');

console.log('[5] 异常与缺省基准');
eq(due.toRelativeDay(0, now), '', '无 dueAt 返回空串');
eq(due.toRelativeDay(NaN, now), '', '非法时间戳返回空串');
const realNow = new Date();
const realDayAfterTomorrow = new Date(realNow.getFullYear(), realNow.getMonth(), realNow.getDate() + 2, 8, 0, 0, 0);
eq(due.toRelativeDay(realDayAfterTomorrow.getTime()), '后天', '缺省 now 时以当前时间为基准');

console.log('[6] 跨月 / 跨年');
eq(due.toRelativeDay(at(2027, 1, 1, 9, 0), at(2026, 12, 31, 20, 0)), '明天', '12-31 → 次年 01-01 = 明天');
eq(due.toRelativeDay(at(2027, 1, 2, 0, 10), at(2026, 12, 31, 23, 50)), '后天', '跨年零点和时刻差无关');
eq(due.toRelativeDay(at(2026, 3, 1, 9, 0), at(2026, 2, 28, 22, 0)), '明天', '平年 2-28 → 3-01 = 明天');
eq(due.toRelativeDay(at(2028, 2, 29, 9, 0), at(2028, 2, 28, 22, 0)), '明天', '闰年 2-28 → 2-29 = 明天');
eq(due.toRelativeDay(at(2025, 12, 31, 9, 0), at(2026, 1, 1, 8, 0), 'todo'), '昨天', '跨年昨天也按自然日说昨天');

console.log('[7] 与绝对日期同时可用');
const t = at(2026, 12, 10, 9, 0);
eq(due.toRelativeDay(t, now) + ' ' + due.toDateLabel(t), '后天 12月10日', '前缀 + 绝对日期可拼成完整语义');

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
