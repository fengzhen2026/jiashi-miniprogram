// 生日日历投影定向测试（CB1-CB12）
// 验证 calendar.expandRepeat 的「每年」分支 + 农历动态投影（extra 参数）。
// 边界：闰月降级、农历三十小月、跨年惰性重算、公历生日、物品模式零回归。
const calendar = require('./utils/calendar');
const lunar = require('./utils/lunar');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
}

// 基准 dueAt：某年生日当天（用固定值避免时间炸弹）
const due = new Date(2026, 1, 17, 9, 0, 0).getTime(); // 2026-02-17

// CB1 公历「每年」：固定月日投影到目标年同月日
ok(JSON.stringify(calendar.expandRepeat(due, '每年', 2027, 2)) === '[17]',
  'CB1 公历每年生日投影到次年同月日', calendar.expandRepeat(due, '每年', 2027, 2));

// CB2 公历「每年」：非生日月份返回空
ok(calendar.expandRepeat(due, '每年', 2027, 3).length === 0,
  'CB2 公历每年非生日月为空', calendar.expandRepeat(due, '每年', 2027, 3));

// CB3 公历「每年」：起始月前不投影（沿用现有约定，不回溯到创建前）
ok(calendar.expandRepeat(due, '每年', 2025, 2).length === 0,
  'CB3 公历每年不回溯到起始月前', calendar.expandRepeat(due, '每年', 2025, 2));

// CB4 公历「每年」：闰日 2/29 平年取月末 2/28
const leapDue = new Date(2024, 1, 29, 9, 0, 0).getTime();
ok(JSON.stringify(calendar.expandRepeat(leapDue, '每年', 2027, 2)) === '[28]',
  'CB4 公历闰日平年取月末', calendar.expandRepeat(leapDue, '每年', 2027, 2));

// CB5 农历生日：动态转换到目标年公历
// 农历八月初十 2026→公历9/20，2027→公历8/30（由 lunar2solar 算）
const lunarExtra = { calendarType: 'lunar', lunarMonth: 8, lunarDay: 10, isLeapMonth: false };
const r2026 = lunar.lunar2solar(2026, 8, 10, false);
const r2027 = lunar.lunar2solar(2027, 8, 10, false);
const got2026 = calendar.expandRepeat(due, '每年', 2026, r2026.cMonth, lunarExtra);
const got2027 = calendar.expandRepeat(due, '每年', 2027, r2027.cMonth, lunarExtra);
ok(JSON.stringify(got2026) === '[' + r2026.cDay + ']', 'CB5a 农历生日 2026 投影正确', { got: got2026, want: r2026 });
ok(JSON.stringify(got2027) === '[' + r2027.cDay + ']', 'CB5b 农历生日 2027 投影动态变化', { got: got2027, want: r2027 });

// CB6 农历生日：整年每个月只在其公历月命中一次（12个月扫一遍）
let hits = 0;
for (let m = 1; m <= 12; m++) {
  const days = calendar.expandRepeat(due, '每年', 2027, m, lunarExtra);
  if (days.length) hits += days.length;
}
ok(hits === 1, 'CB6 农历生日全年仅命中一次', hits);

// CB7 农历闰月降级：非闰年请求闰六月 → 按平六月投影
const leapExtra = { calendarType: 'lunar', lunarMonth: 6, lunarDay: 1, isLeapMonth: true };
const rNorm = lunar.lunar2solar(2026, 6, 1, false);
const gotLeap = calendar.expandRepeat(due, '每年', 2026, rNorm.cMonth, leapExtra);
ok(JSON.stringify(gotLeap) === '[' + rNorm.cDay + ']', 'CB7 闰月生日非闰年降级平月', { got: gotLeap, want: rNorm });

// CB8 农历三十小月：请求三十 → 取月末，且当月命中
const smallExtra = { calendarType: 'lunar', lunarMonth: 10, lunarDay: 30, isLeapMonth: false };
// 找一个该农历月只有29天的年份
let smallYear = null;
for (let y = 2026; y <= 2036; y++) { // 必须 ≥ 起始年 2026，否则被「不回溯」规则拦截
  if (lunar.monthDays(y, 10) === 29) { smallYear = y; break; }
}
if (smallYear) {
  const rSmall = lunar.lunar2solar(smallYear, 10, 30, false);
  const r29 = lunar.lunar2solar(smallYear, 10, 29, false);
  ok(rSmall.cDay === r29.cDay, 'CB8a 农历三十小月取月末', { r30: rSmall, r29: r29 });
  const gotSmall = calendar.expandRepeat(due, '每年', smallYear, rSmall.cMonth, smallExtra);
  ok(JSON.stringify(gotSmall) === '[' + rSmall.cDay + ']', 'CB8b 小月三十投影到月末', { got: gotSmall, want: rSmall });
} else {
  ok(false, 'CB8 未找到小月样本');
}

// CB9 现有规则零回归：每天/每周/每月/每季度/每学期行为不变
ok(calendar.expandRepeat(due, '每天', 2027, 2).length === 28, 'CB9a 每天不变');
ok(calendar.expandRepeat(due, '每月', 2027, 3).length === 1, 'CB9b 每月不变');
ok(calendar.expandRepeat(due, '每季度', 2027, 2).length === 1, 'CB9c 每季度不变');
// CB9d 每学期投影升级（设计稿：以 dueAt 月日为第一档、±6 个月为第二档，默认 9/1 与 3/1）
ok(JSON.stringify(calendar.expandRepeat(due, '每学期', 2027, 2)) === '[17]' &&
   JSON.stringify(calendar.expandRepeat(due, '每学期', 2027, 8)) === '[17]' &&
   calendar.expandRepeat(due, '每学期', 2027, 4).length === 0, 'CB9d 每学期成对投影(2月/8月)');
ok(JSON.stringify(calendar.expandRepeat(due, '每半年', 2027, 8)) === '[17]' &&
   calendar.expandRepeat(due, '每半年', 2027, 5).length === 0, 'CB9e 每半年成对投影');

// CB10 无 extra 时「每年」走公历（兼容旧数据）
ok(JSON.stringify(calendar.expandRepeat(due, '每年', 2027, 2)) === '[17]', 'CB10 无extra时公历每年');

// CB11 起始月同月不投影早于 dueAt 的日子（沿用 lowerBound）
const rSame = lunar.lunar2solar(2026, 8, 10, false);
ok(calendar.expandRepeat(due, '每年', 2026, rSame.cMonth, lunarExtra).every(d => d >= rSame.cDay),
  'CB11 起始月只投影生日当天及之后', calendar.expandRepeat(due, '每年', 2026, rSame.cMonth, lunarExtra));

// CB12 越界年份农历生日返回空（1900前/2100后降级）
const got1899 = calendar.expandRepeat(due, '每年', 1899, 1, lunarExtra);
const got2101 = calendar.expandRepeat(due, '每年', 2101, 1, lunarExtra);
ok(got1899.length === 0 && got2101.length === 0, 'CB12 越界年份返回空', { got1899, got2101 });

console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
