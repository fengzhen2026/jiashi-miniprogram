// 家序 · 时间选择工具
// 约束：dueText 永远由 ai.formatDue(dueAt, hasClock) 生成，不接受用户直接输入文本，
// 因此 picker 只负责产出 dueAt 与 hasClock 两个真值，避免双写不一致。

function pad(v) { return v < 10 ? '0' + v : String(v); }

// 时间戳 -> 'YYYY-MM-DD'（picker mode=date 的 value 格式）
function toDateStr(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

// 时间戳 -> 'X月X日'（中文展示，picker value 仍用 toDateStr）
function toDateLabel(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

// 时间戳 -> 'HH:mm'（picker mode=time 的 value 格式）
function toTimeStr(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// 今天 'YYYY-MM-DD'，用于 picker 初始值。
function todayStr() {
  return toDateStr(Date.now());
}

// 星期：'周一' … '周日'。中文产品用「周」而非「星期」，胶囊内更省宽。
const WEEK_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function toWeekLabel(ms) {
  const d = ms ? new Date(ms) : new Date();
  if (isNaN(d.getTime())) return '';
  return WEEK_LABELS[d.getDay()];
}

// 首页头部日期行：'12月8日 周一'
function toDateLine(ms) {
  const d = ms ? new Date(ms) : new Date();
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK_LABELS[d.getDay()];
}

// 当天 0 点的日期键，用于判断是否跨天（页面从后台返回时重算基准）
function dateKey(ms) {
  const d = ms ? new Date(ms) : new Date();
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 相对日前缀：今天 / 明天 / 后天 / N天后。
// 按自然日 0 点对齐求差，跨月（12月31日→1月1日）与跨年结果正确，不受时刻影响。
// 过去日期返回空串：逾期已由红色样式表达，再叠一层「昨天」会让同一行出现两种时间口径。
// 8 天以外返回空串：远期事项保留「12月20日」这种绝对日期更有用。
function toRelativeDay(dueAt, now, state, hasClock) {
  if (!dueAt) return '';
  const a = new Date(dueAt);
  const b = now ? new Date(now) : new Date();
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return '';
  const dayIndex = function (d) {
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000);
  };
  const diff = dayIndex(a) - dayIndex(b);
  if (diff === 0) {
    if (state === 'done') return '今天';
    // 当天已过时刻：直接给超时时长。只对含具体时刻的事项生效——
    // 未写时刻的事项按 09:00 占位（见 compose），据此判超时会给出错误信息。
    if (hasClock) {
      const ms = b.getTime() - a.getTime();
      if (ms >= 3600000) return '超时' + Math.floor(ms / 3600000) + '小时';
    }
    return '今天';
  }
  if (diff < 0) {
    const n = -diff;
    // 已完成：说「昨天/前天」，回答「什么时候做完的」
    if (state === 'done') {
      if (n === 1) return '昨天';
      if (n === 2) return '前天';
      if (n <= 7) return n + '天前';
      return '';
    }
    // 未完成逾期：说「逾期N天」，回答「欠了几天」——比「昨天」少一次心算
    if (n > 30) return '';
    return '逾期' + n + '天';
  }
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff <= 7) return diff + '天后';
  return '';
}

// 日期串 + 时刻串 -> 时间戳。hasClock 为假时按 09:00 占位，展示层不会显示钟点。
function compose(dateStr, timeStr, hasClock) {
  const dp = String(dateStr || '').split('-').map(function (v) { return parseInt(v, 10); });
  if (dp.length !== 3 || !dp[0] || isNaN(dp[1]) || isNaN(dp[2])) return 0;
  let h = 9;
  let m = 0;
  if (hasClock) {
    const tp = String(timeStr || '').split(':').map(function (v) { return parseInt(v, 10); });
    if (tp.length === 2 && !isNaN(tp[0]) && !isNaN(tp[1])) { h = tp[0]; m = tp[1]; }
  }
  return new Date(dp[0], dp[1] - 1, dp[2], h, m, 0, 0).getTime();
}

// 从已存 dueText 反推是否含具体时刻（'X月X日 19:30' 含，'X月X日' 不含）。
function probeHasClock(dueText) {
  return /:\d{2}/.test(String(dueText || ''));
}

module.exports = {
  toDateStr,
  toDateLabel,
  toTimeStr,
  todayStr,
  toWeekLabel,
  toDateLine,
  dateKey,
  toRelativeDay,
  compose,
  probeHasClock,
};
