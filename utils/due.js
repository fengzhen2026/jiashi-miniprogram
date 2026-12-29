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

// 自然日序号：按本地 0 点对齐求差，跨月跨年正确。
// 提取到模块级，供 toRelativeDay 与 toDueDisplay 共用，保证「相对词」与「周几」同源。
function dayIndex(d) {
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000);
}

// 相对日前缀。
// 未来按自然日 0 点对齐求差（今天/明天/后天/N天后），跨月与跨年正确。
// 未完成逾期：跨天一律按自然日说「昨天 / 逾期N天」，与 overdueUtil.overdueDays 同源一致；
// 「超时N小时/分钟」仅保留在当天过时刻（diff === 0）且含具体时刻的事项，避免「昨天的事显示超时20分钟」。
// 8 天以外的未来事项返回空串，保留绝对日期更有用。
function toRelativeDay(dueAt, now, state, hasClock) {
  if (!dueAt) return '';
  const a = new Date(dueAt);
  const b = now ? new Date(now) : new Date();
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return '';
  // dayIndex 在模块级定义，与 toDueDisplay 共用，保证相对词与周几同源。
  const diff = dayIndex(a) - dayIndex(b);
  const ms = b.getTime() - a.getTime();

  // 已完成：按日历日回答「哪天做完的」，与逾期口径无关
  if (state === 'done') {
    if (diff === 0) return '今天';
    if (diff === -1) return '昨天';
    if (diff === -2) return '前天';
    if (diff < -2 && diff >= -7) return (-diff) + '天前';
    return '';
  }

  // 未完成且当天已过具体时刻：用「超时N分钟/小时」表达当天紧急度。
  // 只对含具体时刻的事项生效——未写时刻的按 09:00 占位（见 compose），据此判超时会给出错误信息。
  if (hasClock && diff === 0 && ms >= 60000) {
    if (ms < 3600000) return '超时' + Math.floor(ms / 60000) + '分钟';
    return '超时' + Math.floor(ms / 3600000) + '小时';
  }

  if (diff === 0) return '今天';
  if (diff < 0) {
    const n = -diff;
    if (n === 1) return '昨天';
    // 超过 30 天不再逐日累加「逾期N天」（数字失真），统一说「长期未处理」，与绝对日期配合展示。
    if (n > 30) return '长期未处理';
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

// 周限定标签：按自然周给出「周X / 下周X / 下下周X / 上周X / 上上周X」。
// 中文习惯以周一为一周之首（与 ai.js 的周计算一致）。同周为裸「周X」，跨周才加限定词，
// 消除「周二到底是本周二还是下周二」的歧义。用于 rel 为空的歧义带（未来 +8~+14 天）
// 与操作日志时间（过去，跨周显示「上周X」）。
// 周序号：目标与今天的周一各自的自然日序号之差 ÷7，四舍五入，避免夏令时/精度误差。
function weekIndex(ms) {
  const d = new Date(ms);
  const idx = dayIndex(d);
  const dow = d.getDay(); // 0=周日 … 6=周六
  const back = (dow === 0 ? 6 : dow - 1); // 退回本周一
  return idx - back;
}
function toWeekScopedLabel(dueAt, now) {
  if (!dueAt) return '';
  const a = new Date(dueAt);
  const b = now ? new Date(now) : new Date();
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return '';
  // 衰减窗口 [-7,+14]，与 toDueDisplay 一致；超出返回空串（调用方无需再判窗口）。
  const diff = dayIndex(a) - dayIndex(b);
  if (diff < -7 || diff > 14) return '';
  const wdiff = Math.round((weekIndex(dueAt) - weekIndex(b.getTime())) / 7);
  const base = toWeekLabel(dueAt); // 裸「周X」
  if (!base) return '';
  const tail = base.slice(1); // 去掉「周」，剩「一二三四五六日」
  if (wdiff === 1) return '下周' + tail;
  if (wdiff === 2) return '下下周' + tail;
  if (wdiff === -1) return '上周' + tail;
  if (wdiff === -2) return '上上周' + tail;
  return base; // 本周或更远（更远已被窗口挡掉）返回裸周几
}

// 统一展示：由 dueAt 一次算出「相对词 + 周几 + 绝对日期」，供各展示位共用。
// 三者同源（同一 dueAt、同一 dayIndex），杜绝「明天·周四」这类错配。
// week 衰减窗口：过去 ≤7 天、未来 ≤14 天显示；超出只留绝对日期。done 态不例外。
// rel 为空时周几改用 toWeekScopedLabel（带跨周限定），消除裸「周X」歧义；
// rel 非空时相对词已消歧，保持裸「周X」不啰嗦。
// combos 规则：rel 与 week 都在时拼「rel · week」，否则取非空的一个；无 dueAt 返回空串。
function toDueDisplay(dueAt, now, state, hasClock) {
  if (!dueAt) return { rel: '', week: '', date: '', combo: '' };
  const a = new Date(dueAt);
  const b = now ? new Date(now) : new Date();
  if (isNaN(a.getTime()) || isNaN(b.getTime())) {
    return { rel: '', week: '', date: '', combo: '' };
  }
  const rel = toRelativeDay(dueAt, now, state, hasClock);
  const date = toDateLabel(dueAt);
  let week = '';
  const diff = dayIndex(a) - dayIndex(b);
  // 逾期相对词在 -7 天内跨周时用「上周X」消歧（如「逾期7天 · 上周二」）；同周自动回落裸「周X」。
  // 未来与 done 态保持裸「周X」，避免「昨天 · 上周二」式冗余或改动已完成口径。
  const isOdRel = diff < 0 && state !== 'done' && /^(逾期|超时)/.test(rel);
  if (diff >= -7 && diff <= 14) {
    week = (rel && !isOdRel) ? toWeekLabel(dueAt) : toWeekScopedLabel(dueAt, now);
  }
  const combo = (rel && week) ? (rel + ' · ' + week)
    : (rel || week || '');
  return { rel: rel, week: week, date: date, combo: combo };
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
  toWeekScopedLabel,
  toDueDisplay,
  compose,
  probeHasClock,
};
