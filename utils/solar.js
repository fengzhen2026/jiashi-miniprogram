// 家序 · 二十四节气
// 实现方式：不内置节气表（表会随年份错、且要人工维护），改用太阳视黄经解算。
//   1) Meeus 低精度太阳位置公式求任意时刻的太阳视黄经 λ（误差约 0.01°，约 15 分钟）；
//   2) 节气定义是 λ 为 15° 的整数倍，用二分法在「名义日期 ±4 天」窗口内求 λ 穿越目标的时刻；
//   3) 结果按设备时区落日期，国内即北京时间（UTC+8），与是否跨时区无关。
// 成本：单年 24 次解算，结果按年缓存，一年只算一次。

const TERMS = [
  '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
  '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
  '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
  '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
];

const RAD = Math.PI / 180;
const DAY = 86400000;
const CST = 8 * 3600000;

function toJD(ms) { return ms / DAY + 2440587.5; }
function fromJD(jd) { return (jd - 2440587.5) * DAY; }

// 太阳视黄经（0-360 度），jd 为儒略日
function apparentLongitude(jd) {
  const t = (jd - 2451545.0) / 36525;
  const l0 = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
  const m = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) * RAD;
  const c = (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m)
    + (0.019993 - 0.000101 * t) * Math.sin(2 * m)
    + 0.000289 * Math.sin(3 * m);
  const omega = (125.04 - 1934.136 * t) * RAD;
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(omega);
  return ((lambda % 360) + 360) % 360;
}

// λ 与目标的差，折算到 (-180, 180]，保证穿越点两侧符号相反
function delta(jd, target) {
  let d = apparentLongitude(jd) - target;
  d = ((d % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

// 第 i 个节气（0 = 小寒）在指定年份的时刻（时间戳，毫秒）
function termAt(year, i) {
  const target = (285 + 15 * i) % 360;
  const month = Math.floor(i / 2);
  // 名义日期：偶数序约每月 6 日，奇数序约每月 21 日；实际浮动不超过 ±2 天
  const nominalDay = i % 2 === 0 ? 6 : 21;
  // 以北京时间当日 0 点为中心，开 ±4 天窗口
  const center = toJD(Date.UTC(year, month, nominalDay) - CST);
  let lo = center - 4;
  let hi = center + 4;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (delta(mid, target) < 0) lo = mid; else hi = mid;
  }
  return fromJD((lo + hi) / 2);
}

const yearCache = {};

// 某一年的 24 节气：{ name, at }[]
function termsOfYear(year) {
  if (yearCache[year]) return yearCache[year];
  const list = [];
  for (let i = 0; i < 24; i++) {
    list.push({ name: TERMS[i], at: termAt(year, i) });
  }
  yearCache[year] = list;
  return list;
}

function dateKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 指定时刻所在日期若是节气，返回节气名，否则返回空串
function termOfDay(ms) {
  const key = dateKey(ms || Date.now());
  const d = new Date(ms || Date.now());
  const list = termsOfYear(d.getFullYear());
  for (let i = 0; i < list.length; i++) {
    if (dateKey(list[i].at) === key) return list[i].name;
  }
  return '';
}

// 下一个节气：{ name, at, days }，用于「距冬至还有 3 天」这类文案
function nextTerm(ms) {
  const now = ms || Date.now();
  const y = new Date(now).getFullYear();
  const pool = termsOfYear(y).concat(termsOfYear(y + 1));
  for (let i = 0; i < pool.length; i++) {
    if (pool[i].at > now) {
      const days = Math.ceil((pool[i].at - now) / DAY);
      return { name: pool[i].name, at: pool[i].at, days: days };
    }
  }
  return null;
}

module.exports = {
  TERMS,
  termsOfYear,
  termOfDay,
  nextTerm,
};
