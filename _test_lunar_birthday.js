// 农历生日反查定向测试（LB1-LB12）
// 验证 lunar2solar（农历→公历）与 solarlunar@3.1.0 逐日往返一致，以及生日场景边界：
//   跨年动态日期、闰月降级、农历三十小月取月末、1900-2100 边界。
// 运行：node _test_lunar_birthday.js
const lunar = require('./utils/lunar');
const solarlunarMod = require('solarlunar');
const ref = solarlunarMod.default || solarlunarMod;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

// LB1 反查函数存在
ok(typeof lunar.lunar2solar === 'function', 'LB1 lunar2solar 已实现');

// LB2 逐日往返：solar → lunar → solar 应回到同一天（2000-2045 抽样每 7 天）
if (typeof lunar.lunar2solar === 'function') {
  let mismatch = [];
  const end = new Date(2045, 11, 31);
  for (let t = new Date(2000, 0, 1); t <= end; t.setDate(t.getDate() + 7)) {
    const l = lunar.solar2lunar(t.getFullYear(), t.getMonth() + 1, t.getDate());
    if (!l) continue;
    const back = lunar.lunar2solar(l.lYear, l.lMonth, l.lDay, l.isLeap);
    const key = t.getFullYear() + '-' + (t.getMonth() + 1) + '-' + t.getDate();
    const bkey = back ? back.cYear + '-' + back.cMonth + '-' + back.cDay : 'null';
    if (key !== bkey) mismatch.push(key + '→' + bkey);
  }
  ok(mismatch.length === 0, 'LB2 逐日往返一致（2000-2045 每7天）', mismatch.slice(0, 5).join('；'));
}

// LB3 与 solarlunar 反查逐点一致（抽样 2000-2045，每年 6 个农历日期）
if (typeof lunar.lunar2solar === 'function') {
  let diff = [];
  for (let y = 2000; y <= 2045; y++) {
    [[1, 1], [3, 15], [6, 8], [8, 10], [10, 30], [12, 23]].forEach(function (md) {
      const mine = lunar.lunar2solar(y, md[0], md[1], false);
      const theirs = ref.lunar2solar(y, md[0], md[1], false);
      // solarlunar 对「三十落小月」返回 undefined，本实现按方案降级月末（LB7 覆盖），跳过该点
      if (!theirs || theirs.cYear === undefined) return;
      if (!mine) { diff.push(y + '/' + md[0] + '/' + md[1] + ' mine=null'); return; }
      if (mine.cYear !== theirs.cYear || mine.cMonth !== theirs.cMonth || mine.cDay !== theirs.cDay) {
        diff.push(y + '/' + md[0] + '/' + md[1] + ' mine=' + mine.cMonth + '-' + mine.cDay + ' ref=' + theirs.cMonth + '-' + theirs.cDay);
      }
    });
  }
  ok(diff.length === 0, 'LB3 与 solarlunar 反查一致（276 个抽样点）', diff.slice(0, 5).join('；'));
}

// LB4 生日跨年动态：农历八月初十每年公历不同
if (typeof lunar.lunar2solar === 'function') {
  const days = [2024, 2025, 2026, 2027, 2028].map(function (y) {
    const r = lunar.lunar2solar(y, 8, 10, false);
    return r ? r.cMonth + '/' + r.cDay : 'null';
  });
  const uniq = new Set(days);
  ok(uniq.size >= 4, 'LB4 农历生日每年公历日期动态变化', days.join(', '));
}

// LB5 闰月生日：2025 闰六月存在，反查到闰六月初一
if (typeof lunar.lunar2solar === 'function') {
  const leap = lunar.leapMonth(2025);
  ok(leap === 6, 'LB5a 2025 闰六月', leap);
  const r = lunar.lunar2solar(2025, 6, 1, true);
  // 参照：solarlunar 闰六月初一
  const refR = ref.lunar2solar(2025, 6, 1, true);
  ok(r && refR && r.cYear === refR.cYear && r.cMonth === refR.cMonth && r.cDay === refR.cDay,
    'LB5b 闰六月初一反查与参照一致', { mine: r, ref: refR && [refR.cYear, refR.cMonth, refR.cDay] });
}

// LB6 闰月降级：非闰年请求闰月 → 退化为平月（方案决策：无闰月年份按平月庆祝）
if (typeof lunar.lunar2solar === 'function') {
  const r = lunar.lunar2solar(2026, 6, 1, true); // 2026 无闰六月
  const normal = lunar.lunar2solar(2026, 6, 1, false);
  ok(r && normal && r.cYear === normal.cYear && r.cMonth === normal.cMonth && r.cDay === normal.cDay,
    'LB6 非闰年请求闰月降级为平月', { leapReq: r, normal: normal });
}

// LB7 农历三十小月取月末：请求三十但该月只有 29 天 → 返回 29 日
if (typeof lunar.lunar2solar === 'function') {
  let found = false, check = null;
  for (let y = 2020; y <= 2030 && !found; y++) {
    for (let m = 1; m <= 12 && !found; m++) {
      if (lunar.monthDays(y, m) === 29) {
        const r30 = lunar.lunar2solar(y, m, 30, false);
        const r29 = lunar.lunar2solar(y, m, 29, false);
        check = { y, m, r30, r29 };
        found = r30 && r29 && r30.cYear === r29.cYear && r30.cMonth === r29.cMonth && r30.cDay === r29.cDay;
      }
    }
  }
  ok(found, 'LB7 农历三十在小月取月末（29日）', check);
}

// LB8 边界：1900 年之前 / 2100 年之后返回 null
if (typeof lunar.lunar2solar === 'function') {
  ok(lunar.lunar2solar(1899, 1, 1, false) === null, 'LB8a 1899 年越界返回 null');
  ok(lunar.lunar2solar(2101, 1, 1, false) === null, 'LB8b 2101 年越界返回 null');
}

// LB9 输出结构含 cYear/cMonth/cDay
if (typeof lunar.lunar2solar === 'function') {
  const r = lunar.lunar2solar(2026, 8, 10, false);
  ok(r && r.cYear === 2026 && r.cMonth > 0 && r.cDay > 0, 'LB9 输出结构 {cYear,cMonth,cDay}', r);
}

console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
