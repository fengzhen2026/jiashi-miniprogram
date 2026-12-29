// 家序 · 日期展示组合（相对词 + 周几 + 绝对日期）回归测试
// 运行：node _test_due_display.js
// 重点覆盖：周几衰减窗口边界（-8/-7/0/+14/+15）、done 态保留周几、
//           相对词与周几同源（不出现「明天·周四」错配）、无 dueAt 返回空。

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

// 基准：2026-12-12 是周六（当前系统日期），17:30。
const now = at(2026, 12, 12, 17, 30);

console.log('[1] 周几衰减窗口边界（week 字段）');
eq(due.toDueDisplay(at(2026, 12, 4, 9, 0), now, 'todo').week, '', '过去第 8 天（-8）不显示周几');
eq(due.toDueDisplay(at(2026, 12, 5, 9, 0), now, 'todo').week, '上周六', '过去第 7 天（-7）跨周用上周X消歧');
eq(due.toDueDisplay(at(2026, 12, 11, 9, 0), now, 'todo').week, '周五', '过去同周逾期保持裸周几不加限定');
eq(due.toDueDisplay(at(2026, 12, 26, 9, 0), now, 'todo').week, '下下周六', '未来第 14 天（+14，rel空）显示跨周限定「下下周六」');
eq(due.toDueDisplay(at(2026, 12, 27, 9, 0), now, 'todo').week, '', '未来第 15 天（+15）不显示周几');

console.log('[2] combo 组合规则');
eq(due.toDueDisplay(at(2026, 12, 13, 9, 0), now, 'todo').combo, '明天 · 周日', 'rel 与 week 都在 → 拼接');
eq(due.toDueDisplay(at(2026, 12, 26, 9, 0), now, 'todo').combo, '下下周六', 'rel 空 + 跨周 → 单周限定标签');
// 过去 -8 天：rel 有「逾期8天」，但超出周几窗口（-7），week 为空 → 仅 rel。
eq(due.toDueDisplay(at(2026, 12, 4, 9, 0), now, 'todo').combo, '逾期8天', '仅 rel 在（过去>7天无周几）→ 单相对词');

console.log('[3] 绝对日期（date 字段）');
eq(due.toDueDisplay(at(2026, 12, 13, 9, 0), now, 'todo').date, '12月13日', 'date 始终为绝对日期');
eq(due.toDueDisplay(at(2026, 12, 13, 9, 0), now, 'todo').rel, '明天', 'rel 与 toRelativeDay 同源');

console.log('[4] done 态保留周几（撤回旧「完成态置空」决定）');
eq(due.toDueDisplay(at(2026, 12, 11, 9, 0), now, 'done').week, '周五', 'done 且 -1 天显示周几');
eq(due.toDueDisplay(at(2026, 12, 5, 9, 0), now, 'done').week, '周六', 'done 且 -7 天仍显示周几');
eq(due.toDueDisplay(at(2026, 12, 11, 9, 0), now, 'done').combo, '昨天 · 周五', 'done 显示「昨天 · 周五」');

console.log('[5] 同源性：相对词与周几不会错配');
// 12-13 确实是周日，rel=明天，week=周日，二者应自洽。
const d13 = due.toDueDisplay(at(2026, 12, 13, 9, 0), now, 'todo');
eq(d13.rel + '/' + d13.week, '明天/周日', '同一 dueAt 当天，rel 与 week 指向同一日');
// 跨零点：12-12 23:59 的 now 与 12-13 00:01 的 dueAt 仍是明天，非同一天。
eq(due.toDueDisplay(at(2026, 12, 13, 0, 1), at(2026, 12, 12, 23, 59), 'todo').combo, '明天 · 周日', '跨零点时刻差不影响自然日归属');

console.log('[6] 无 dueAt / 非法入参');
const empty = due.toDueDisplay(0, now, 'todo');
eq(empty.rel + '|' + empty.week + '|' + empty.date + '|' + empty.combo, '|||', 'dueAt=0 全空');
const bad = due.toDueDisplay(NaN, now, 'todo');
eq(bad.combo, '', 'NaN 入参返回空 combo');

// 基准二：2026-12-14 是周一，复现截图「12/22 应显示下周二」的场景。
const mon = at(2026, 12, 14, 10, 0);

console.log('[7] 跨周限定标签 toWeekScopedLabel（基准 12-14 周一）');
eq(due.toWeekScopedLabel(at(2026, 12, 22, 9, 0), mon), '下周二', '截图场景：+8 天显示「下周二」，非裸「周二」');
eq(due.toWeekScopedLabel(at(2026, 12, 28, 9, 0), mon), '下下周一', '+14 天显示「下下周一」');
eq(due.toWeekScopedLabel(at(2026, 12, 14, 9, 0), mon), '周一', '同周（今天）裸「周一」');
eq(due.toWeekScopedLabel(at(2026, 12, 13, 9, 0), mon), '上周日', '过去跨周显示「上周日」');
eq(due.toWeekScopedLabel(at(2026, 12, 7, 9, 0), mon), '上周一', '过去 -7 天显示「上周一」');
eq(due.toWeekScopedLabel(at(2026, 12, 6, 9, 0), mon), '', '过去 -8 天衰减为空');

console.log('[8] 歧义带 combo：rel 空时用限定，rel 非空时保持裸周几');
eq(due.toDueDisplay(at(2026, 12, 22, 9, 0), mon, 'todo').combo, '下周二', '+8 天 rel 空 → combo 用「下周二」');
eq(due.toDueDisplay(at(2026, 12, 15, 9, 0), mon, 'todo').combo, '明天 · 周二', '明天 rel 非空 → 保持裸「周二」不啰嗦');
eq(due.toDueDisplay(at(2026, 12, 17, 9, 0), mon, 'todo').combo, '3天后 · 周四', '同周 +3 天 → 裸周几');

console.log('[9] 跨月 / 跨年周差');
const yearEnd = at(2026, 12, 31, 10, 0); // 12-31 周四，本周一为 12-28
eq(due.toWeekScopedLabel(at(2027, 1, 4, 9, 0), yearEnd), '下周一', '跨年 +4 天到下周一');
eq(due.toWeekScopedLabel(at(2026, 12, 28, 9, 0), yearEnd), '周一', '同周周一（12-28）裸周几，非上周');
const newYear = at(2027, 1, 2, 10, 0); // 2027-01-02 周六，本周一为 2026-12-28
eq(due.toWeekScopedLabel(at(2026, 12, 26, 9, 0), newYear), '上周六', '跨年回溯 -7 天显示「上周六」');

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
