// utils/repeat.js —— 周期规则统一引擎（纯函数：无 wx、无 setData、无副作用）
// 目标：日历投影、nextDueAt 递推、periodKey 幂等三处共用同一规则对象，避免「31 号漂移」。
// 兼容：旧任务只有 repeat 中文词、没有 repeatRule，读取时按 dueAt 懒推断锚点。

var DEFAULT_TERMS = [{ m: 9, d: 1 }, { m: 3, d: 1 }];
var lunarUtil = require('./lunar');

// 农历生日递推：从 fromTs 起找下一个农历(lunarMonth, lunarDay)对应的公历 9:00（严格大于 fromTs）。
// 该年无闰月由 lunar2solar 按平月降级；越界/无解返回 0（调用方回退公历 +12 月）。
function nextLunarBirthday(lunar, fromTs) {
  if (!lunar || !lunar.lunarMonth || !lunar.lunarDay) return 0;
  var baseYear = new Date(fromTs).getFullYear();
  for (var y = baseYear; y <= baseYear + 2; y++) {
    var conv = lunarUtil.lunar2solar(y, lunar.lunarMonth, lunar.lunarDay, !!lunar.isLeapMonth);
    if (!conv) continue;
    var ts = new Date(conv.cYear, conv.cMonth - 1, conv.cDay, 9, 0, 0).getTime();
    if (ts > fromTs) return ts;
  }
  return 0;
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

// m 为 1-12
function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }

// 按中文 repeat 词推断规则类型；不认识/不可递推 → null
function typeOfRepeat(text) {
  var s = String(text || '').trim();
  if (!s) return '';
  if (/每天|天天/.test(s)) return 'daily';
  if (/^每周[一二三四五六日天]$/.test(s)) return 'weekly';
  if (/每季度/.test(s)) return 'quarterly';
  if (/每半年/.test(s)) return 'semiannual';
  if (/每学期/.test(s)) return 'semester';
  if (/每年/.test(s)) return 'yearly';
  if (/每月/.test(s)) return 'monthly';
  return ''; // 「定期」「重复」等：需用户补选具体周期后才成立
}

// 规则对象 → 中文词（写回 repeat 字段保持双写兼容）
function textOfRule(rule) {
  if (!rule || !rule.type) return '';
  switch (rule.type) {
    case 'daily': return '每天';
    case 'weekly': return '每周' + (rule.weekday != null ? WEEK_CHARS[rule.weekday] : '一');
    case 'monthly': return '每月';
    case 'quarterly': return '每季度';
    case 'semiannual': return '每半年';
    case 'semester': return '每学期';
    case 'yearly': return '每年';
    default: return '';
  }
}
var WEEK_CHARS = ['日', '一', '二', '三', '四', '五', '六'];

// 解析：raw 可以是字符串（JSON 或中文词）、对象、空。
// dueTs 用于懒推断锚点（anchorDay / anchorMonth / weekday）。
// 返回 null 表示无周期；返回对象则保证带 type 与 anchorDay。
function parseRepeatRule(raw, dueTs) {
  var obj = null;
  if (raw && typeof raw === 'object') {
    obj = raw;
  } else if (typeof raw === 'string' && raw.charAt(0) === '{') {
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
  }
  var due = dueTs ? new Date(dueTs) : null;
  var validDue = due && !isNaN(due.getTime());
  var text = obj && obj.type ? textOfRule(obj) : String(raw || '');

  if (!obj) {
    var t = typeOfRepeat(raw);
    if (!t) return null;
    obj = { type: t };
  } else {
    obj.type = obj.type || typeOfRepeat(obj.text);
    if (!obj.type) return null;
  }

  // 补全锚点
  if (obj.type === 'weekly') {
    if (obj.weekday == null && validDue) {
      var wd = due.getDay();
      obj.weekday = wd;
    }
    if (obj.weekday == null) obj.weekday = 1;
  } else {
    if (obj.anchorDay == null && validDue) obj.anchorDay = due.getDate();
    if (obj.anchorDay == null) obj.anchorDay = 1;
    // 每季度 / 每半年 / 每年需要锚定月份
    if ((obj.type === 'quarterly' || obj.type === 'semiannual' || obj.type === 'yearly') &&
        obj.anchorMonth == null && validDue) {
      obj.anchorMonth = due.getMonth() + 1;
    }
    if (obj.type === 'semester' && (!obj.terms || !obj.terms.length)) {
      obj.terms = DEFAULT_TERMS.slice();
    }
  }
  obj.text = obj.text || text || textOfRule(obj);
  return obj;
}

// 统一递推：所有月份加减「先置 1 日再加月、最后取 min(anchorDay, 当月最后一天)」
function addMonths(fromTs, step, anchorDay, fixedMonth) {
  var d = new Date(fromTs);
  var y = d.getFullYear();
  var m = d.getMonth(); // 0-based
  var day = anchorDay || d.getDate();
  var hh = d.getHours(), mi = d.getMinutes(), ss = d.getSeconds();
  var targetMonth = m; // 0-based
  var targetYear = y;
  if (fixedMonth) {
    targetMonth = fixedMonth - 1;
    targetYear = y + (m >= targetMonth ? 1 : 0); // 季节节奏：过了就明年
  } else {
    var total = y * 12 + m + step;
    targetYear = Math.floor(total / 12);
    targetMonth = total % 12;
  }
  var last = daysInMonth(targetYear, targetMonth + 1);
  return new Date(targetYear, targetMonth, Math.min(day, last), hh, mi, ss, 0).getTime();
}

var STEP_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 };

// 下一次到期时间。fromTs 必须是有效时间戳；无规则或无法递推 → 0
function computeNextDue(ruleOrRaw, fromTs, fromDueTs, lunar) {
  if (!fromTs) return 0;
  var rule = (ruleOrRaw && typeof ruleOrRaw === 'object' && ruleOrRaw.type)
    ? ruleOrRaw
    : parseRepeatRule(ruleOrRaw, fromDueTs || fromTs);
  if (!rule) return 0;

  if (rule.type === 'daily' || rule.type === 'weekly') {
    var d = new Date(fromTs);
    d.setDate(d.getDate() + (rule.type === 'daily' ? 1 : 7));
    return d.getTime();
  }
  if (rule.type === 'monthly' || rule.type === 'quarterly' || rule.type === 'semiannual') {
    return addMonths(fromTs, STEP_MONTHS[rule.type], rule.anchorDay);
  }
  if (rule.type === 'yearly') {
    // 农历生日：按农历年重算公历日期（不按公历同日 +12 月，否则跨年错位）
    if (lunar && lunar.lunarMonth && lunar.lunarDay) {
      var lunarNext = nextLunarBirthday(lunar, fromTs);
      if (lunarNext) return lunarNext;
    }
    return addMonths(fromTs, 12, rule.anchorDay, rule.anchorMonth || (new Date(fromTs).getMonth() + 1));
  }
  if (rule.type === 'semester') {
    var terms = (rule.terms && rule.terms.length) ? rule.terms : DEFAULT_TERMS;
    var base = new Date(fromTs);
    var y = base.getFullYear();
    var hh = base.getHours(), mi = base.getMinutes();
    var best = 0;
    for (var i = -1; i <= 2; i++) {
      for (var j = 0; j < terms.length; j++) {
        var t = terms[j];
        var c = new Date(y + i, t.m - 1, t.d, hh, mi, 0, 0).getTime();
        if (c > fromTs && (!best || c < best)) best = c;
      }
    }
    return best;
  }
  return 0;
}

// ISO 周：返回 { year, week }，供「每周X」周期键用
function isoWeek(dateObj) {
  var t = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
  t.setDate(t.getDate() + 4 - (t.getDay() || 7));
  var yearStart = new Date(t.getFullYear(), 0, 1);
  var week = Math.ceil((((t - yearStart) / 86400000) + 1) / 7);
  return { year: t.getFullYear(), week: week };
}

// 周期键：seriesId:token。无规则/无 seriesId → ''（不参与唯一索引）
function buildPeriodKey(seriesId, ruleOrRaw, dueTs) {
  if (!seriesId || !dueTs) return '';
  var rule = (ruleOrRaw && typeof ruleOrRaw === 'object' && ruleOrRaw.type)
    ? ruleOrRaw
    : parseRepeatRule(ruleOrRaw, dueTs);
  if (!rule) return '';
  var d = new Date(dueTs);
  if (isNaN(d.getTime())) return '';
  var y = d.getFullYear(), m = d.getMonth() + 1;
  var token = '';
  if (rule.type === 'daily') {
    token = y + '-' + pad2(m) + '-' + pad2(d.getDate());
  } else if (rule.type === 'weekly') {
    var wk = isoWeek(d);
    token = wk.year + '-W' + pad2(wk.week);
  } else if (rule.type === 'semester') {
    // 开学季：8 月-次年 1 月归 FALL，2-7 月归 SPRING
    if (m >= 8) token = y + '-FALL';
    else if (m === 1) token = (y - 1) + '-FALL';
    else token = y + '-SPRING';
  } else if (rule.type === 'yearly') {
    token = y + '-' + pad2(m);
  } else {
    // 月 / 季 / 半年：该期起始月
    token = y + '-' + pad2(m);
  }
  return seriesId + ':' + token;
}

// 锚点日变更：编辑到期日时由调用方判断是否同步（本函数只返回新规则，不改入参）
function withNewAnchor(rule, dueTs) {
  if (!rule || !dueTs) return rule;
  var d = new Date(dueTs);
  if (isNaN(d.getTime())) return rule;
  var next = {};
  for (var k in rule) if (Object.prototype.hasOwnProperty.call(rule, k)) next[k] = rule[k];
  if (next.type === 'weekly') next.weekday = d.getDay();
  else if (next.type !== 'daily') { next.anchorDay = d.getDate(); if (next.type !== 'monthly' && next.type !== 'semester') next.anchorMonth = d.getMonth() + 1; }
  return next;
}

module.exports = {
  typeOfRepeat: typeOfRepeat,
  textOfRule: textOfRule,
  parseRepeatRule: parseRepeatRule,
  computeNextDue: computeNextDue,
  buildPeriodKey: buildPeriodKey,
  withNewAnchor: withNewAnchor,
  isoWeek: isoWeek,
  daysInMonth: daysInMonth
};
