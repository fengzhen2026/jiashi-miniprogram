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
eq(due.toDueDisplay(at(2026, 12, 5, 9, 0), now, 'todo').week, '周六', '过去第 7 天（-7）显示周几');
eq(due.toDueDisplay(at(2026, 12, 26, 9, 0), now, 'todo').week, '周六', '未来第 14 天（+14）显示周几');
eq(due.toDueDisplay(at(2026, 12, 27, 9, 0), now, 'todo').week, '', '未来第 15 天（+15）不显示周几');

console.log('[2] combo 组合规则');
eq(due.toDueDisplay(at(2026, 12, 13, 9, 0), now, 'todo').combo, '明天 · 周日', 'rel 与 week 都在 → 拼接');
eq(due.toDueDisplay(at(2026, 12, 26, 9, 0), now, 'todo').combo, '周六', '仅 week 在（超相对词窗口）→ 单周几');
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

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
