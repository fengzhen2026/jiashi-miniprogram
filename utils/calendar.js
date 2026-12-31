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

// ============ 即将到期列表（P0 · 2026-12-31 方案 v2） ============

var ONE_DAY = 24 * 60 * 60 * 1000;

// 某事务在某年某月命中的「日」数组（1..N）。
// 与 pages/index/index.js 的月网格口径完全一致：有 repeat 走 expandRepeat 投影，
// 投影为空（如每学期）或无 repeat 时保留原始 dueAt 当天兜底，不丢项。
function taskDaysInMonth(dueAt, repeat, year, month, extra) {
  if (!dueAt) return [];
  const dueDate = new Date(dueAt);
  if (isNaN(dueDate.getTime())) return [];
  const r = String(repeat || '');
  if (r) {
    const days = expandRepeat(dueAt, r, year, month, extra || null);
    if (days.length === 0) {
      if (dueDate.getFullYear() === year && dueDate.getMonth() + 1 === month) return [dueDate.getDate()];
      return [];
    }
    return days;
  }
  if (dueDate.getFullYear() === year && dueDate.getMonth() + 1 === month) return [dueDate.getDate()];
  return [];
}

/**
 * 「即将到期」聚合（纯函数）：从今天起未来 windowDays 天内、每事务取最近一次命中日。
 * 口径（2026-12-31 拍板，方案 v2）：
 *   - 每任务只取 nextDue（窗口内最早命中日），重复任务天然去重；
 *   - 窗口固定 [今天0点, 今天+windowDays)，不随日历翻月变化；
 *   - 投影覆盖窗口首尾日所属月份集合（最多 3 个自然月，如 1/31 + 30 天 = 3/2）；
 *   - 排除：无/无效 dueAt、viewType=done、isClosed(t)（作废/软删/关闭）；
 *     「等对方」保留；无 repeat 逾期事务因命中日早于今天自然落窗外（归顶部提示条）。
 * options: { windowDays=30, maxRows=5, isClosed(t)->bool, rank(viewType)->number }
 * 返回 { rows:[{ id, title, dueTs, dayLabel, viewType, remindLabel }], total, more }
 */
function collectUpcoming(tasks, now, options) {
  const opt = options || {};
  const windowDays = opt.windowDays || 30;
  const maxRows = opt.maxRows || 5;
  const isClosed = opt.isClosed || function () { return false; };
  const rank = opt.rank || function () { return 9; };

  const start0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endExclusive = start0 + windowDays * ONE_DAY;

  // 窗口覆盖的月份集合：从首日到末日连续枚举（≤3 个自然月）。
  // 注意不可只取首尾两月：如 1/31 + 30 天 = 3/2，中间的 2 月全月都在窗口内。
  const months = [];
  const sd = new Date(start0);
  const ed = new Date(endExclusive - 1);
  let my = sd.getFullYear();
  let mm = sd.getMonth();
  for (;;) {
    months.push({ key: my * 12 + mm, year: my, month: mm + 1 });
    if (my * 12 + mm >= ed.getFullYear() * 12 + ed.getMonth()) break;
    mm++;
    if (mm > 11) { mm = 0; my++; }
  }

  const todayStart = start0;
  const tomorrowStart = start0 + ONE_DAY;
  const list = [];
  const arr = tasks || [];
  for (let i = 0; i < arr.length; i++) {
    const t = arr[i];
    if (!t || !t.dueAt || t.dueAt <= 0) continue;
    if (t.viewType === 'done') continue;
    if (isClosed(t)) continue;

    // 生日字段透传，与月网格口径一致（农历生日每年公历日期动态投影）
    const extra = (t.calendarType === 'lunar' && t.lunarMonth)
      ? { calendarType: 'lunar', lunarMonth: t.lunarMonth, lunarDay: t.lunarDay, isLeapMonth: t.isLeapMonth }
      : null;

    let nextDue = 0;
    for (let m = 0; m < months.length; m++) {
      const days = taskDaysInMonth(t.dueAt, t.repeat, months[m].year, months[m].month, extra);
      for (let k = 0; k < days.length; k++) {
        const ts0 = new Date(months[m].year, months[m].month - 1, days[k]).getTime();
        if (ts0 < todayStart || ts0 >= endExclusive) continue;
        if (!nextDue || ts0 < nextDue) nextDue = ts0;
      }
    }
    if (!nextDue) continue;

    // 日期徽标：今天 / 明天 / M月D日
    let dayLabel;
    if (nextDue === todayStart) dayLabel = '今天';
    else if (nextDue === tomorrowStart) dayLabel = '明天';
    else {
      const nd = new Date(nextDue);
      dayLabel = (nd.getMonth() + 1) + '月' + nd.getDate() + '日';
    }

    // 提醒标记：remind.rules[0].label 且 status='active'；缺失/损坏不显示
    let remindLabel = '';
    const rj = t.remind;
    if (rj && rj.status === 'active' && rj.rules && rj.rules.length && rj.rules[0] && rj.rules[0].label) {
      remindLabel = rj.rules[0].label;
    }

    list.push({ id: t.id, title: t.title || '', dueTs: nextDue, dayLabel: dayLabel, viewType: t.viewType || 'todo', remindLabel: remindLabel });
  }

  // 排序：nextDue 升序；同日按状态权重（rank 小者在前，由调用方注入与今日视图一致的口径）
  list.sort(function (a, b) {
    if (a.dueTs !== b.dueTs) return a.dueTs - b.dueTs;
    return rank(a.viewType) - rank(b.viewType);
  });

  const rows = list.slice(0, maxRows);
  return { rows: rows, total: list.length, more: Math.max(0, list.length - maxRows) };
}

module.exports = {
  WEEK_MAP,
  daysInMonth,
  expandRepeat,
  monthGridMeta,
  taskDaysInMonth,
  collectUpcoming,
};
