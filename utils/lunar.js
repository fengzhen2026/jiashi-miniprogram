// 家序 · 农历
// 数据：LUNAR_INFO 为 1900–2100 年农历月序表（每年一个整数，低 4 位为闰月月份，0 表示无闰月；
//       0x10000 位表示闰月为 30 天；bit15–bit5 表示 1–12 月是否为 30 天）。
// 基准：1900-01-31 为农历 1900 年正月初一，此后按年/月累减天数定位。
// 校验：与独立实现 solarlunar@3.1.0 逐日交叉比对 2000–2045 年全部日期（见 _test_lunar.js）。
// 为什么不自己算天文历：定朔与无中气置闰的边界极易出错，表 + 校验的确定性远高于现算。

const LUNAR_INFO = [0x4bd8, 0x4ae0, 0xa570, 0x54d5, 0xd260, 0xd950, 0x16554, 0x56a0, 0x9ad0, 0x55d2, 0x4ae0, 0xa5b6, 0xa4d0, 0xd250, 0x1d255, 0xb540, 0xd6a0, 0xada2, 0x95b0, 0x14977, 0x4970, 0xa4b0, 0xb4b5, 0x6a50, 0x6d40, 0x1ab54, 0x2b60, 0x9570, 0x52f2, 0x4970, 0x6566, 0xd4a0, 0xea50, 0x6e95, 0x5ad0, 0x2b60, 0x186e3, 0x92e0, 0x1c8d7, 0xc950, 0xd4a0, 0x1d8a6, 0xb550, 0x56a0, 0x1a5b4, 0x25d0, 0x92d0, 0xd2b2, 0xa950, 0xb557, 0x6ca0, 0xb550, 0x15355, 0x4da0, 0xa5b0, 0x14573, 0x52b0, 0xa9a8, 0xe950, 0x6aa0, 0xaea6, 0xab50, 0x4b60, 0xaae4, 0xa570, 0x5260, 0xf263, 0xd950, 0x5b57, 0x56a0, 0x96d0, 0x4dd5, 0x4ad0, 0xa4d0, 0xd4d4, 0xd250, 0xd558, 0xb540, 0xb6a0, 0x195a6, 0x95b0, 0x49b0, 0xa974, 0xa4b0, 0xb27a, 0x6a50, 0x6d40, 0xaf46, 0xab60, 0x9570, 0x4af5, 0x4970, 0x64b0, 0x74a3, 0xea50, 0x6b58, 0x5ac0, 0xab60, 0x96d5, 0x92e0, 0xc960, 0xd954, 0xd4a0, 0xda50, 0x7552, 0x56a0, 0xabb7, 0x25d0, 0x92d0, 0xcab5, 0xa950, 0xb4a0, 0xbaa4, 0xad50, 0x55d9, 0x4ba0, 0xa5b0, 0x15176, 0x52b0, 0xa930, 0x7954, 0x6aa0, 0xad50, 0x5b52, 0x4b60, 0xa6e6, 0xa4e0, 0xd260, 0xea65, 0xd530, 0x5aa0, 0x76a3, 0x96d0, 0x4afb, 0x4ad0, 0xa4d0, 0x1d0b6, 0xd250, 0xd520, 0xdd45, 0xb5a0, 0x56d0, 0x55b2, 0x49b0, 0xa577, 0xa4b0, 0xaa50, 0x1b255, 0x6d20, 0xada0, 0x14b63, 0x9370, 0x49f8, 0x4970, 0x64b0, 0x168a6, 0xea50, 0x6b20, 0x1a6c4, 0xaae0, 0x92e0, 0xd2e3, 0xc960, 0xd557, 0xd4a0, 0xda50, 0x5d55, 0x56a0, 0xa6d0, 0x55d4, 0x52d0, 0xa9b8, 0xa950, 0xb4a0, 0xb6a6, 0xad50, 0x55a0, 0xaba4, 0xa5b0, 0x52b0, 0xb273, 0x6930, 0x7337, 0x6aa0, 0xad50, 0x14b55, 0x4b60, 0xa570, 0x54e4, 0xd160, 0xe968, 0xd520, 0xdaa0, 0x16aa6, 0x56d0, 0x4ae0, 0xa9d4, 0xa4d0, 0xd150, 0xf252, 0xd520];

const BASE_MS = Date.UTC(1900, 0, 31);
const DAY_MS = 86400000;

const MONTH_CN = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
const DAY_CN = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];

// 农历节日（闰月不认，避免「闰五月初五」被当成端午）
const FESTIVALS = {
  '1-1': '春节',
  '1-15': '元宵',
  '2-2': '龙抬头',
  '5-5': '端午',
  '7-7': '七夕',
  '7-15': '中元',
  '8-15': '中秋',
  '9-9': '重阳',
  '12-8': '腊八',
  '12-23': '小年',
};

function infoOf(year) { return LUNAR_INFO[year - 1900]; }

function leapMonth(year) { return infoOf(year) & 0xf; }

function leapDays(year) {
  if (!leapMonth(year)) return 0;
  return (infoOf(year) & 0x10000) ? 30 : 29;
}

function monthDays(year, month) {
  return (infoOf(year) & (0x10000 >> month)) ? 30 : 29;
}

function yearDays(year) {
  let sum = 348;
  for (let i = 0x8000; i > 0x8; i >>= 1) sum += (infoOf(year) & i) ? 1 : 0;
  return sum + leapDays(year);
}

// 公历 -> 农历。入参为公历年月日（月从 1 开始），返回 lYear/lMonth/lDay/isLeap/monthCn/dayCn
function solar2lunar(y, m, d) {
  const target = Date.UTC(y, m - 1, d);
  if (isNaN(target)) return null;
  let offset = Math.round((target - BASE_MS) / DAY_MS);
  if (offset < 0) return null;

  let temp = 0;
  let i = 1900;
  for (; i < 2100 && offset > 0; i++) {
    temp = yearDays(i);
    offset -= temp;
  }
  if (offset < 0) {
    offset += temp;
    i--;
  }
  const lYear = i;

  const leap = leapMonth(lYear);
  let isLeap = false;
  let j = 1;
  for (; j < 13 && offset > 0; j++) {
    if (leap > 0 && j === leap + 1 && !isLeap) {
      j--;
      isLeap = true;
      temp = leapDays(lYear);
    } else {
      temp = monthDays(lYear, j);
    }
    if (isLeap && j === leap + 1) isLeap = false;
    offset -= temp;
  }
  if (offset === 0 && leap > 0 && j === leap + 1) {
    if (isLeap) { isLeap = false; } else { isLeap = true; j--; }
  }
  if (offset < 0) {
    offset += temp;
    j--;
  }

  const lMonth = j;
  const lDay = offset + 1;
  return {
    lYear: lYear,
    lMonth: lMonth,
    lDay: lDay,
    isLeap: isLeap,
    monthCn: MONTH_CN[lMonth - 1] + '月',
    dayCn: DAY_CN[lDay - 1],
  };
}

// 农历 -> 公历。入参农历年月日 + 是否闰月，返回 {cYear,cMonth,cDay}（公历，月从 1 开始）。
// 复用同一张 LUNAR_INFO 表反推，与 solar2lunar 严格互逆（见 _test_lunar_birthday.js 逐日往返）。
// 边界策略：
//   - 非闰年请求闰月 → 降级为同年平月（方案决策：无闰月年份按平月庆祝）
//   - 农历三十落在小月（该月只有 29 天）→ 取该月 29 日（月末）
//   - 超出 1900-2100 → 返回 null
function lunar2solar(lYear, lMonth, lDay, isLeap) {
  if (lYear < 1900 || lYear > 2100) return null;
  if (lMonth < 1 || lMonth > 12 || lDay < 1 || lDay > 30) return null;

  const leap = leapMonth(lYear);
  // 闰月降级：请求闰月但当年无此闰月 → 按平月
  let useLeap = !!isLeap;
  if (useLeap && leap !== lMonth) useLeap = false;

  // 日数修正：三十落在小月取月末
  const daysInTarget = useLeap ? leapDays(lYear) : monthDays(lYear, lMonth);
  const day = Math.min(lDay, daysInTarget);

  // 累加 1900 正月初一到目标农历年正月初一的偏移天数
  let offset = 0;
  for (let y = 1900; y < lYear; y++) offset += yearDays(y);

  // 累加目标年内、目标月之前的月份天数（含该年闰月插入位置）
  const lm = leapMonth(lYear);
  for (let m = 1; m < lMonth; m++) {
    offset += monthDays(lYear, m);
    if (lm > 0 && m === lm) offset += leapDays(lYear); // 闰月紧跟在 lm 月之后
  }
  // 目标月是闰月：先加平月天数
  if (useLeap) offset += monthDays(lYear, lMonth);
  // 目标为平月且位于闰月之后：上面循环已计入闰月（m 经过 lm 时）
  offset += day - 1;

  const target = BASE_MS + offset * DAY_MS;
  const d = new Date(target);
  if (isNaN(d.getTime())) return null;
  return { cYear: d.getUTCFullYear(), cMonth: d.getUTCMonth() + 1, cDay: d.getUTCDate() };
}

// 农历节日名（除夕需按当年腊月天数判断，单独处理），非节日返回空串
function festivalOf(l) {
  if (!l || l.isLeap) return '';
  const hit = FESTIVALS[l.lMonth + '-' + l.lDay];
  if (hit) return hit;
  if (l.lMonth === 12 && l.lDay === monthDays(l.lYear, 12)) return '除夕';
  return '';
}

// 胶囊附加位文案：节日 > 初一/十五 > （可选的）每日农历。
// 默认只在「有日子意义」的日子出现，普通日让位给天气，避免每天都塞「十月三十」挤掉实用信息。
function dayLabel(y, m, d, always) {
  const l = solar2lunar(y, m, d);
  if (!l) return '';
  const fest = festivalOf(l);
  if (fest) return fest;
  const full = (l.isLeap ? '闰' : '') + l.monthCn + l.dayCn;
  if (l.lDay === 1 || l.lDay === 15) return full;
  return always ? full : '';
}

module.exports = {
  solar2lunar,
  lunar2solar,
  festivalOf,
  dayLabel,
  monthDays,
  leapMonth,
  leapDays,
  yearDays,
};
