/**
 * remind.js — 到期提醒分发 · 纯函数模块（P0 核心）
 *
 * 职责：场景模板(A–E) → remindRules 生成；规则时间解析；免打扰迁移；
 *       提醒级别状态机（pending/sent/cancelled）；完成/改期联动。
 * 约束：
 *  - 零 wx/页面依赖，全部纯函数，Node 可直接单测（_test_remind.js）；
 *  - 不碰 utils/ai.js 契约（aiStub 测试桩约定）；
 *  - 周期滚动复用 utils/local-store.js 的 nextDueAt(fromTs, repeat)，本模块不重复实现；
 *  - 免打扰迁移的结果 P1 服务端推送直接复用（端内提示不受静默约束）。
 *
 * remind 数据结构（挂在任务对象 task.remind 上，随行存储）：
 * {
 *   scene: 'A'|'B'|'C'|'D'|'E',
 *   rules: [{ kind:'offset'|'dayclock', offsetMinutes?, dayOffset?, clock?, channel, label }],
 *   states: ['pending'|'sent'|'cancelled', ...],   // 与 rules 一一对应
 *   status: 'active'|'cancelled'
 * }
 * 任务对象约定（cloud-store 映射口径）：{ id, title, dueAt, repeat, state }
 */

'use strict';
const overdueUtil = require('./overdue');

// ============ 场景模板（A–E，方案 v2 已拍板口径） ============
// channel: 'push+inbox' = 微信推送(P1)+端内；'inbox' = 仅端内
var SCENES = {
  // A. 硬截止·办理耗时型：提前30天(推) + 提前7天(端内) + 提前1天(推)
  A: { name: '硬截止·办理耗时', keywords: ['证件', '护照', '签证', '身份证', '驾照', '续保', '保险', '年检', '报名', '截止', '到期', '过户'],
    rules: [
      { kind: 'offset', offsetMinutes: -43200, channel: 'push+inbox', label: '提前30天' },
      { kind: 'offset', offsetMinutes: -10080, channel: 'inbox', label: '提前7天' },
      { kind: 'offset', offsetMinutes: -1440, channel: 'push+inbox', label: '提前1天' }
    ] },
  // B. 出行·需预订型：提前2天(推) + 出发当天(推)
  B: { name: '出行·需预订', keywords: ['订票', '买票', '车票', '机票', '火车票', '酒店', '出差', '出发', '行程', '值机'],
    rules: [
      { kind: 'offset', offsetMinutes: -2880, channel: 'push+inbox', label: '提前2天' },
      { kind: 'offset', offsetMinutes: 0, channel: 'push+inbox', label: '出发当天' }
    ] },
  // C. 准备·物料型：前一天20:30(推) + 当天07:30(端内)
  C: { name: '准备·物料', keywords: ['病历', '复诊', '看病', '带', '拿', '交材料', '采购', '买', '礼物', '准备', '物料'],
    rules: [
      { kind: 'dayclock', dayOffset: -1, clock: '20:30', channel: 'push+inbox', label: '前一天20:30' },
      { kind: 'dayclock', dayOffset: 0, clock: '07:30', channel: 'inbox', label: '当天07:30' }
    ] },
  // D. 固定时刻·无需准备型：任务时刻前30分钟(推)。周末晨静默由 migrate 兜住（提前到前一天21:00）
  D: { name: '固定时刻·无需准备', keywords: ['接送', '接娃', '放学', '家长会', '快递', '取件', '取货', '缴费', '水电', '燃气', '物业'],
    rules: [
      { kind: 'offset', offsetMinutes: -30, channel: 'push+inbox', label: '前30分钟' }
    ] },
  // E. 软性·弹性型：当天一次，仅端内
  E: { name: '软性·弹性', keywords: [], rules: [
      { kind: 'offset', offsetMinutes: 0, channel: 'inbox', label: '当天' }
    ] }
};

var SCENE_PRIORITY = ['A', 'B', 'C', 'D'];

// ============ 工具 ============
function DAY() { return 86400000; }

function dayStart(ts) {
  var d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function atClock(ts, hh, mm) {
  var d = new Date(ts);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

// ============ 场景识别（轻量关键词，用户可在 UI 改） ============
function classifyScene(title) {
  var t = title || '';
  var best = 'E', bestHit = 0;
  for (var i = 0; i < SCENE_PRIORITY.length; i++) {
    var k = SCENE_PRIORITY[i], hit = 0;
    var kws = SCENES[k].keywords;
    for (var j = 0; j < kws.length; j++) {
      if (t.indexOf(kws[j]) !== -1) hit++;
    }
    if (hit > bestHit) { best = k; bestHit = hit; }
  }
  return best;
}

function buildDefaultRules(sceneKey) {
  var s = SCENES[sceneKey] || SCENES.E;
  return clone(s.rules);
}

// ============ 规则时间解析 ============
/**
 * 单条规则 → 实际触发时间戳。
 * offset: dueAt + offsetMinutes（相对到期时刻，改期自动跟随）
 * dayclock: 到期日(零时) + dayOffset 天 + clock 时刻（如前一天20:30）
 * dueAt 非法返回 0。
 */
function resolveRuleTime(rule, dueAt) {
  if (!dueAt || dueAt <= 0) return 0;
  if (rule.kind === 'dayclock') {
    var parts = String(rule.clock || '09:00').split(':');
    var hh = parseInt(parts[0], 10) || 0;
    var mm = parseInt(parts[1], 10) || 0;
    return dayStart(dueAt) + (rule.dayOffset || 0) * DAY() + hh * 3600000 + mm * 60000;
  }
  return dueAt + (rule.offsetMinutes || 0) * 60000;
}

/** 全部规则解析为 [{ index, rule, time }]，按时间升序，无 dueAt 返回空。 */
function resolveRules(remind, dueAt) {
  if (!remind || !remind.rules || !dueAt) return [];
  var out = [];
  for (var i = 0; i < remind.rules.length; i++) {
    out.push({ index: i, rule: remind.rules[i], time: resolveRuleTime(remind.rules[i], dueAt) });
  }
  out.sort(function (a, b) { return a.time - b.time; });
  return out;
}

// ============ 免打扰窗口与推送迁移（仅约束 push，端内不受限） ============
// 默认静默：每天 21:30–次日07:30；周六/周日 07:30–09:30（用户级可调，P0 先内置）
var QUIET_EVENING_START_H = 21, QUIET_EVENING_START_M = 30;
var QUIET_EVENING_END_H = 7, QUIET_EVENING_END_M = 30;
var QUIET_WEEKEND_END_H = 9, QUIET_WEEKEND_END_M = 30;
var EVENING_PULL_H = 21, EVENING_PULL_M = 0; // 误事时提前到 21:00

/**
 * 返回包含 ts 的静默窗口 { start, end, isWeekendMorning }，不在窗口内返回 null。
 * 晚间窗口归属其开始日（21:30 起算当天）。
 */
function quietWindowAt(ts) {
  var d = new Date(ts);
  var wd = d.getDay(); // 0=周日 6=周六
  var mins = d.getHours() * 60 + d.getMinutes();
  var weekendMorning = (wd === 0 || wd === 6) &&
    mins >= QUIET_EVENING_END_H * 60 + QUIET_EVENING_END_M &&
    mins < QUIET_WEEKEND_END_H * 60 + QUIET_WEEKEND_END_M;
  if (weekendMorning) {
    return {
      start: atClock(dayStart(ts), QUIET_EVENING_END_H, QUIET_EVENING_END_M),
      end: atClock(dayStart(ts), QUIET_WEEKEND_END_H, QUIET_WEEKEND_END_M),
      isWeekendMorning: true
    };
  }
  var eveningStart = QUIET_EVENING_START_H * 60 + QUIET_EVENING_START_M;
  var eveningEnd = QUIET_EVENING_END_H * 60 + QUIET_EVENING_END_M;
  if (mins >= eveningStart) {
    return {
      start: atClock(dayStart(ts), QUIET_EVENING_START_H, QUIET_EVENING_START_M),
      end: atClock(dayStart(ts) + DAY(), QUIET_EVENING_END_H, QUIET_EVENING_END_M),
      isWeekendMorning: false
    };
  }
  if (mins < eveningEnd) {
    return {
      start: atClock(dayStart(ts) - DAY(), QUIET_EVENING_START_H, QUIET_EVENING_START_M),
      end: atClock(dayStart(ts), QUIET_EVENING_END_H, QUIET_EVENING_END_M),
      isWeekendMorning: false
    };
  }
  return null;
}

/**
 * 推送时刻免打扰迁移。原则：宁扰勿漏、宁早勿晚。
 * 1) 落在静默窗口且「顺延到窗口结束」仍早于 deadline → 顺延到窗口结束；
 * 2) 顺延会晚于 deadline → 提前到窗口开始前 21:00（周末晨窗口=前一天21:00）；
 * 3) 两个候选都晚于 deadline（退化场景）→ 返回原时刻，由调用方判断放弃推送。
 * 非推送通道或不在窗口 → 原样返回。
 */
function migratePushTime(ts, deadline) {
  if (!ts || ts <= 0) return ts;
  var w = quietWindowAt(ts);
  if (!w) return ts;
  if (w.end <= deadline) return w.end;
  var pullDay = dayStart(w.start);
  if (w.isWeekendMorning) pullDay -= DAY(); // 周末晨 → 前一天（周五/周日）晚上
  var pull = atClock(pullDay, EVENING_PULL_H, EVENING_PULL_M);
  if (pull <= deadline) return pull;
  return ts; // 退化：静默期紧贴任务时刻，交给调用方（通常放弃推送、端内兜底）
}

// ============ remind 生命周期 ============
/** 初始化：按标题分场景 → 默认规则 → 全 pending。dueAt 缺失时仍建结构（时间后补）。 */
function initRemind(title) {
  var scene = classifyScene(title);
  var rules = buildDefaultRules(scene);
  return {
    scene: scene,
    rules: rules,
    states: rules.map(function () { return 'pending'; }),
    status: 'active'
  };
}

/** 任务完成联动：全部级别置 cancelled，status 关闭。返回新 remind（不改入参）。 */
function cancelRemind(remind) {
  if (!remind) return remind;
  var out = clone(remind);
  out.status = 'cancelled';
  out.states = out.states.map(function () { return 'cancelled'; });
  return out;
}

/** 改期联动：规则不变，时间随 dueAt 重算，全部级别重置 pending 重新走一遍。 */
function resetForReschedule(remind) {
  if (!remind) return remind;
  var out = clone(remind);
  out.status = 'active';
  out.states = out.states.map(function () { return 'pending'; });
  return out;
}

/** 标记某级别已触达。how: 'pushed'|'inbox'。返回新 remind。 */
function markRemindDone(remind, index, how) {
  var out = clone(remind);
  out.states[index] = how === 'pushed' ? 'sent' : 'inbox';
  return out;
}

// ============ 端内评估（P0 UI 消费） ============
/**
 * 单任务提醒评估。返回：
 * { active, overdue, dueToday, dueLevels:[{index,label,time,channel}], nextTime }
 * - dueLevels: 已到触发点且未触达的级别（push 通道时间经免打扰迁移）
 * - overdue/dueToday 基于 dueAt 与 state（done 不算）
 */
function evaluateTask(task, now) {
  var now2 = now || Date.now();
  var isDone = overdueUtil.isClosed(task);
  var remind = task.remind && task.remind.status === 'active' ? task.remind : null;
  var dueLevels = [];
  var nextTime = 0;
  if (remind && !isDone) {
    var list = resolveRules(remind, task.dueAt);
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (remind.states[it.index] !== 'pending') continue;
      var t = it.rule.channel === 'push+inbox'
        ? migratePushTime(it.time, task.dueAt)
        : it.time;
      if (t <= now2) dueLevels.push({ index: it.index, label: it.rule.label, time: t, channel: it.rule.channel });
      else if (!nextTime || t < nextTime) nextTime = t;
    }
    dueLevels.sort(function (a, b) { return a.time - b.time; });
  }
  var overdue = false, dueToday = false;
  if (!isDone && task.dueAt > 0) {
    var endToday = dayStart(now2) + DAY();
    overdue = task.dueAt < dayStart(now2) || (task.dueAt <= now2);
    dueToday = task.dueAt < endToday;
  }
  // 逾期阶梯：逾期第 1/3/7 天各提示一次，超过第 7 天不再刷「提醒到点」，避免旧账长期挂起。
  if (!isDone && task.dueAt > 0 && task.dueAt <= now2) {
    var ladder = overdueUtil.overdueLadder(task.dueAt, now2);
    for (var k = 0; k < ladder.length; k++) dueLevels.push(ladder[k]);
    if (ladder.length) dueLevels.sort(function (a, b) { return a.time - b.time; });
  }
  return {
    active: !!(remind && !isDone),
    isDone: isDone,
    overdue: overdue && task.dueAt > 0,
    dueToday: dueToday && task.dueAt > 0,
    dueLevels: dueLevels,
    nextTime: nextTime
  };
}

/** 全量任务 → 端内今日应提醒清单（含逾期未办的级别），按时间升序。 */
function listTodayReminders(tasks, now) {
  var now2 = now || Date.now();
  var out = [];
  var list = tasks || [];
  for (var i = 0; i < list.length; i++) {
    var ev = evaluateTask(list[i], now2);
    for (var j = 0; j < ev.dueLevels.length; j++) {
      out.push({ task: list[i], level: ev.dueLevels[j] });
    }
  }
  out.sort(function (a, b) { return a.level.time - b.level.time; });
  return out;
}

/**
 * 首页概览计数（按 dueAt 口径，与 remindRules 无关；旧数据/演示模式同样生效）。
 * 返回 { overdue, today, earliest }：
 * - overdue：未完成且 dueAt 已过（含今天已过时刻，与 evaluateTask.overdue 同口径）
 * - today：未完成、dueAt 在今天 00:00–23:59 且尚未逾期
 * - earliest：最早一条需关注任务的 dueAt（用于排序/展示，无则 0）
 * 只统计 state !== 'done' 且 dueAt > 0 的任务。
 */
function countDueSummary(tasks, now) {
  var now2 = now || Date.now();
  var start = dayStart(now2);
  var end = start + DAY();
  var overdue = 0, today = 0, earliest = 0;
  var list = tasks || [];
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (!t || overdueUtil.isClosed(t) || !t.dueAt || t.dueAt <= 0) continue;
    if (t.dueAt <= now2) {
      overdue++;
      if (!earliest || t.dueAt < earliest) earliest = t.dueAt;
    } else if (t.dueAt < end) {
      today++;
      if (!earliest || t.dueAt < earliest) earliest = t.dueAt;
    }
  }
  return { overdue: overdue, today: today, earliest: earliest };
}

/**
 * P1：单一提前量提醒（到期提醒 / 借阅还书 / 摇号日 / 生日提前量）。
 * 提前 N 天 = 相对 dueAt 的 -N*1440 分钟偏移；0 = 当天。返回标准 remind 结构，
 * 与现有 parseRemindJson / evaluateTask / buildPlans 完全同构。
 */
function buildLeadRemind(advanceDays) {
  var n = Math.max(0, parseInt(advanceDays, 10) || 0);
  return {
    scene: 'A',
    rules: [{
      kind: 'offset',
      offsetMinutes: -n * 1440,
      channel: 'push+inbox',
      label: n > 0 ? ('提前' + n + '天') : '当天'
    }],
    states: ['pending'],
    status: 'active'
  };
}

// ============ 存储映射（cloud-store 专用，纯函数可单测） ============
/** 行内 remind_json → remind 对象；缺失/损坏返回 null（旧数据兼容）。 */
function parseRemindJson(s) {
  if (!s) return null;
  try {
    var v = JSON.parse(s);
    return (v && Array.isArray(v.rules) && Array.isArray(v.states)) ? v : null;
  } catch (e) { return null; }
}

function remindToJson(r) { return r ? JSON.stringify(r) : ''; }

/**
 * 创建时落库值：调用方显式传 remind（含 null=明确不要）则尊重；
 * 未传且有 dueAt → 按标题自动初始化场景模板；无 dueAt → 空串（补时间时再走 patch）。
 */
function initRemindJsonForCreate(payload) {
  var p = payload || {};
  if (p.remind !== undefined) return remindToJson(p.remind);
  if (p.dueAt) return remindToJson(initRemind(p.title));
  return '';
}

/**
 * 更新时落库值（旧 remind_json + patch → 新值）。
 * 优先级：显式 patch.remind > 改期重置 > 完成取消 > 重新激活 > 不动。
 * - dueAt 变化（含周期任务完成时滚动 dueAt 的场景）→ 全级别重置 pending，下一期提醒重新生效；
 * - 仅完成（无 dueAt 变化）→ 全级别 cancelled，status 关闭；
 * - 重新打开（state 从 done→active/pending，旧 remind 已 cancelled）→ 全级别重置 pending；
 *   仅当旧状态为 cancelled 时命中，避免误伤接下/婉拒/转交（其 remind 仍 active）；
 * - 其余 patch → 返回 undefined，调用方不写 remind_json 列。
 */
function patchRemindJson(existingJson, patch) {
  var p = patch || {};
  if (p.remind !== undefined) return remindToJson(p.remind);
  var cur = parseRemindJson(existingJson);
  if (p.dueAt !== undefined && cur) return remindToJson(resetForReschedule(cur));
  if (p.state === 'done') return cur ? remindToJson(cancelRemind(cur)) : '';
  // 重新打开：旧 remind 处于 cancelled 且状态回到未完成 → 恢复提醒。
  // 用 cancelled 作为唯一判据，接下/转交等 state patch 的 remind 仍是 active，不会误触发。
  if (cur && cur.status === 'cancelled' && (p.state === 'active' || p.state === 'pending')) {
    return remindToJson(resetForReschedule(cur));
  }
  return undefined;
}

module.exports = {
  SCENES: SCENES,
  classifyScene: classifyScene,
  buildDefaultRules: buildDefaultRules,
  resolveRuleTime: resolveRuleTime,
  resolveRules: resolveRules,
  quietWindowAt: quietWindowAt,
  migratePushTime: migratePushTime,
  initRemind: initRemind,
  cancelRemind: cancelRemind,
  resetForReschedule: resetForReschedule,
  markRemindDone: markRemindDone,
  buildLeadRemind: buildLeadRemind,
  evaluateTask: evaluateTask,
  listTodayReminders: listTodayReminders,
  countDueSummary: countDueSummary,
  parseRemindJson: parseRemindJson,
  remindToJson: remindToJson,
  initRemindJsonForCreate: initRemindJsonForCreate,
  patchRemindJson: patchRemindJson
};
