// 家序 · 节气与头部日期工具回归测试
// 运行：node _test_solar.js
// 断言依据：公开节气表（2025 / 2026 实际日期），只校验「日期」不校验分秒，
// 因为低精度太阳公式的理论误差约 15 分钟，跨零点时不应让日期断言变得脆弱。

const solar = require('./utils/solar');
const due = require('./utils/due');
const weather = require('./utils/weather');

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name);
}

function keyOf(ms) {
  const d = new Date(ms);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function termKey(year, name) {
  const hit = solar.termsOfYear(year).filter(function (t) { return t.name === name; })[0];
  return hit ? keyOf(hit.at) : '';
}

console.log('[1] 节气日期与公开表对齐');
ok(termKey(2025, '立春') === '2/3', '2025 立春 = 2/3');
ok(termKey(2025, '大雪') === '12/7', '2025 大雪 = 12/7');
ok(termKey(2025, '冬至') === '12/21', '2025 冬至 = 12/21');
ok(termKey(2026, '小寒') === '1/5', '2026 小寒 = 1/5');
ok(termKey(2026, '立春') === '2/4', '2026 立春 = 2/4');
ok(termKey(2026, '春分') === '3/20', '2026 春分 = 3/20');
ok(termKey(2026, '清明') === '4/5', '2026 清明 = 4/5');
ok(termKey(2026, '夏至') === '6/21', '2026 夏至 = 6/21');
ok(termKey(2026, '立秋') === '8/7', '2026 立秋 = 8/7');
ok(termKey(2026, '秋分') === '9/23', '2026 秋分 = 9/23');
ok(termKey(2026, '大雪') === '12/7', '2026 大雪 = 12/7');
ok(termKey(2026, '冬至') === '12/22', '2026 冬至 = 12/22');

console.log('[2] 同日判定');
ok(solar.termOfDay(new Date(2026, 11, 7, 12, 0).getTime()) === '大雪', '2026-12-07 命中大雪');
ok(solar.termOfDay(new Date(2026, 11, 8, 12, 0).getTime()) === '', '2026-12-08 无节气');
ok(solar.termOfDay(new Date(2026, 11, 22, 0, 30).getTime()) === '冬至', '2026-12-22 命中冬至');

console.log('[3] 节气数量与顺序');
const list26 = solar.termsOfYear(2026);
ok(list26.length === 24, '一年 24 个节气');
ok(list26[0].name === '小寒' && list26[23].name === '冬至', '首尾为小寒/冬至');
let asc = true;
for (let i = 1; i < list26.length; i++) if (list26[i].at <= list26[i - 1].at) asc = false;
ok(asc, '24 个节气时间严格递增（无窗口错位）');

console.log('[4] 头部日期行');
ok(due.toWeekLabel(new Date(2026, 11, 8).getTime()) === '周二', '2026-12-08 是周二');
ok(due.toWeekLabel(new Date(2026, 11, 13).getTime()) === '周日', '2026-12-13 是周日');
ok(due.toDateLine(new Date(2026, 11, 8).getTime()) === '12月8日 周二', '日期行 = 12月8日 周二');
ok(due.dateKey(new Date(2026, 11, 8, 23, 59).getTime()) === '2026-12-8', '跨天日期键正确');

console.log('[5] 城市短名归一');
ok(weather.shortName('北京市') === '北京', '北京市 -> 北京');
ok(weather.shortName('广州市') === '广州', '广州市 -> 广州');
ok(weather.shortName('延边朝鲜族自治州') === '延边朝鲜族', '自治州后缀被去掉');
ok(weather.shortName('') === '', '空城市返回空串');

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
