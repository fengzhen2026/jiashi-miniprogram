// 家序 · 农历回归测试
// 运行：node _test_lunar.js
// 主校验：与独立实现 solarlunar@3.1.0 逐日比对全表范围 1900-01-31 ~ 2100-12-31 共约 7.3 万天，
//         任一天的年/月/日/闰月标记不一致即失败。起点取表基准（1900 正月初一），此前无农历数据。
// 辅校验：外部锚点（历书公开的春节日期）+ 胶囊文案规则。

const lunar = require('./utils/lunar');
const solarlunarMod = require('solarlunar');
const ref = solarlunarMod.default || solarlunarMod;

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra ? ' → ' + extra : ''));
}

console.log('[1] 逐日交叉比对 1900-01-31 ~ 2100-12-31（全表范围）');
let mismatch = [];
let day = new Date(1900, 0, 31);
const end = new Date(2100, 11, 31);
let count = 0;
while (day <= end) {
  const y = day.getFullYear();
  const m = day.getMonth() + 1;
  const d = day.getDate();
  const mine = lunar.solar2lunar(y, m, d);
  const theirs = ref.solar2lunar(y, m, d);
  count++;
  if (!mine || mine.lYear !== theirs.lYear || mine.lMonth !== theirs.lMonth
      || mine.lDay !== theirs.lDay || mine.isLeap !== theirs.isLeap) {
    mismatch.push(y + '-' + m + '-' + d + ' 我方 ' + (mine ? [mine.lYear, mine.lMonth, mine.lDay, mine.isLeap].join('/') : 'null')
      + ' 参照 ' + [theirs.lYear, theirs.lMonth, theirs.lDay, theirs.isLeap].join('/'));
  }
  day.setDate(day.getDate() + 1);
}
console.log('  比对天数：' + count);
ok(mismatch.length === 0, '全部日期一致', mismatch.length + ' 处不一致：' + mismatch.slice(0, 5).join('；'));

console.log('[2] 外部锚点：春节');
ok(lunar.solar2lunar(2024, 2, 10).lMonth === 1 && lunar.solar2lunar(2024, 2, 10).lDay === 1, '2024 春节 = 2月10日');
ok(lunar.solar2lunar(2025, 1, 29).lMonth === 1 && lunar.solar2lunar(2025, 1, 29).lDay === 1, '2025 春节 = 1月29日');
ok(lunar.solar2lunar(2026, 2, 17).lMonth === 1 && lunar.solar2lunar(2026, 2, 17).lDay === 1, '2026 春节 = 2月17日');
ok(lunar.dayLabel(2026, 2, 17) === '春节', '2月17日 胶囊文案 = 春节');
ok(lunar.dayLabel(2026, 2, 16) === '除夕', '2月16日 胶囊文案 = 除夕');

console.log('[3] 胶囊文案规则');
ok(lunar.dayLabel(2026, 12, 8) === '', '普通日（十月三十）默认不出农历，让位天气');
ok(lunar.dayLabel(2026, 12, 8, true) === '十月三十', '开启常显后为「十月三十」');

// 用参照库定位中秋/端午/腊八/初一的公历日期，再验证我方文案，避免把日期写死
function findSolar(lMonth, lDay, fromY, wantLeap) {
  for (let y = fromY; y <= fromY + 1; y++) {
    for (let m = 1; m <= 12; m++) {
      const dim = new Date(y, m, 0).getDate();
      for (let d = 1; d <= dim; d++) {
        const t = ref.solar2lunar(y, m, d);
        if (t.lMonth === lMonth && t.lDay === lDay && t.isLeap === !!wantLeap) return [y, m, d];
      }
    }
  }
  return null;
}

const shiwu = findSolar(10, 15, 2026);
ok(!!shiwu && lunar.dayLabel(shiwu[0], shiwu[1], shiwu[2]).indexOf('十五') >= 0, '十五会显示');

const mid = findSolar(8, 15, 2026);
ok(!!mid && lunar.dayLabel(mid[0], mid[1], mid[2]) === '中秋', '2026 中秋文案 = 中秋');
const duan = findSolar(5, 5, 2026);
ok(!!duan && lunar.dayLabel(duan[0], duan[1], duan[2]) === '端午', '2026 端午文案 = 端午');
const la = findSolar(12, 8, 2026);
ok(!!la && lunar.dayLabel(la[0], la[1], la[2]) === '腊八', '腊八文案 = 腊八');

console.log('[4] 闰月不误判节日');
// 2025 闰六月：闰六月初一与六月初一应区分，且闰月不认节日
const leapYear = 2025;
const lp = lunar.leapMonth(leapYear);
ok(lp === 6, '2025 闰六月（参照值 6）');
const leapFirst = findSolar(lp, 1, leapYear, true);
if (leapFirst) {
  const l = lunar.solar2lunar(leapFirst[0], leapFirst[1], leapFirst[2]);
  ok(l.isLeap === true, '闰月首日 isLeap = true', JSON.stringify(l));
  ok(lunar.dayLabel(leapFirst[0], leapFirst[1], leapFirst[2]) === '闰六月' + l.dayCn, '闰月首日文案带「闰」');
}

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
