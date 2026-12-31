// 家序 · 月视图日历工具（纯函数，无副作用，便于单测）
// 职责：把一个事务的 dueAt + repeat 规则，展开成「某年某月」内命中的日期列表。
// 设计约定（2026-12-13 确认）：
//   - 重复事项在月视图做「投影」，即把规则展开到当月多个日期格；
//   - 每学期投影规则已升级：以 dueAt 月日为第一档、±6 个月为另一档（默认 9/1 与 3/1），
//     与 utils/repeat.js 的 semester 规则对齐；每半年同步支持。
//   - 投影不回溯到事务创建月之前（cur < 起始月直接返回空），避免「事还没记，日历上先有了」。

const WEEK_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0 };

function daysInMonth(year, month) {
  // month: 1-12；第 0 天即上月最后一天
  return new Date(year, month, 0).getDate();
}

// 某年某月第 day 天的 Date（本地 0 点）
function dayDate(year, month, day) {
  return new Date(year, month - 1, day);
}

// 返回当月命中的「日」数组（1..N，升序，已去重）
// params: dueAt(ms) repeat(string) year(4位) month(1-12) extra(可选，生日字段)
//   extra = { calendarType:'lunar'|'solar', lunarMonth, lunarDay, isLeapMonth }
//   农历生日每年公历日期不同，需用 lunar2solar 动态投影；不传 extra 走公历固定月日。
function expandRepeat(dueAt, repeat, year, month, extra) {
  const r = String(repeat || '');
  const total = daysInMonth(year, month);
  const dueDate = new Date(dueAt);
  const valid = !isNaN(dueDate.getTime());
  const dueY = valid ? dueDate.getFullYear() : 0;
  const dueM = valid ? dueDate.getMonth() + 1 : 0;
  const dueD = valid ? dueDate.getDate() : 0;
  const cur = year * 12 + (month - 1);
  const dm = valid ? (dueY * 12 + (dueM - 1)) : -Infinity;
  // 低于起始月：不投影；同月则只投影 dueD 及之后
  function lowerBound() { return cur === dm ? dueD : 1; }

  if (r === '每天') {
    const out = [];
    for (let d = lowerBound(); d <= total; d++) out.push(d);
    return out;
  }

  const wm = r.match(/^每周([一二三四五六日天])$/);
  if (wm) {
    if (cur < dm) return [];
    const target = WEEK_MAP[wm[1]];
    const lb = lowerBound();
    const out = [];
    for (let d = lb; d <= total; d++) {
      if (dayDate(year, month, d).getDay() === target) out.push(d);
    }
    return out;
  }

  if (!valid) return [];

  if (r === '每月') {
    if (cur < dm) return [];
    return [Math.min(dueD, total)];
  }

  if (r === '每季度') {
    if (cur < dm) return [];
    const diff = ((month - dueM) % 12 + 12) % 12;
    if (diff % 3 === 0) return [Math.min(dueD, total)];
    return [];
  }

  if (r === '每半年') {
    if (cur < dm) return [];
    const diff = ((month - dueM) % 12 + 12) % 12;
    if (diff % 6 === 0) return [Math.min(dueD, total)];
    return [];
  }

  // 每学期：以 dueAt 的月日为第一档，±6 个月为另一档（默认即 9/1 与 3/1）
  if (r === '每学期') {
    if (cur < dm) return [];
    const pairM = ((dueM + 5) % 12) + 1;
    if (month === dueM) return [Math.min(dueD, total)];
    if (month === pairM) return [Math.min(dueD, total)];
    return [];
  }

  if (r === '每年') {
    if (cur < dm) return []; // 不回溯到事务创建年之前
    let targetMonth = dueM;
    let targetDay = dueD;
    const ex = extra || {};
    if (ex.calendarType === 'lunar' && ex.lunarMonth && ex.lunarDay) {
      // 农历生日：每年动态转换为该年公历月日（闰月降级/三十小月由 lunar2solar 处理）
      const lunar = require('./lunar');
      const conv = lunar.lunar2solar(year, ex.lunarMonth, ex.lunarDay, !!ex.isLeapMonth);
      if (!conv) return []; // 越界年份降级：无投影
      targetMonth = conv.cMonth;
      targetDay = conv.cDay;
    }
    if (month !== targetMonth) return [];
    // 闰日 2/29 在平年取月末 2/28
    return [Math.min(targetDay, total)];
  }

  // 每学期 及其他未知规则：不投影（只保留原始 dueAt）
  return [];
}

// 构建「某年某月」的网格：周一为首列
// 返回 { leading: 前置空格数, days: [1..total] }
function monthGridMeta(year, month) {
  const total = daysInMonth(year, month);
  const first = dayDate(year, month, 1).getDay(); // 0=日..6=六
  const leading = (first + 6) % 7;               // 转成 周一=0 的偏移
  return { leading: leading, total: total };
}

module.exports = {
  WEEK_MAP,
  daysInMonth,
  expandRepeat,
  monthGridMeta,
};
