/**
 * utils/subscribe.js — P1 订阅消息推送的纯函数层
 *
 * 职责（全部为纯函数，零 wx 依赖，可直接 Node 单测）：
 *   1. 模板常量配置（环境 ID / 模板 ID / 字段 key）
 *   2. 提醒计划生成：从任务的 remindRules 中筛出「关键级」（push+inbox），
 *      匹配「1 次授权 = 1 条」的额度约束
 *   3. 标题轻量脱敏：过滤机构名/人名/联系方式，其余原文保留（方案 B）
 *
 * 云函数与前端页面只调用这些函数，保证发送逻辑可被定向测试覆盖。
 */

// ============ 配置常量（模板 ID 由用户在公众平台申请后填入） ============
var CONFIG = {
  env: 'jiashi-remind-d2gywufep3e482c55',
  templateId: '79x8aj_I1y4SnPvyMZCmbl86nEJsUQ_3A1YbBLA4F6Q',
  // 用户最终勾选的字段 key（事项主题 / 事项时间 / 任务状态）
  fields: {
    thing: 'thing1',   // 事项主题：脱敏后的标题
    time: 'time2',     // 事项时间：触发时刻
    phrase: 'phrase3'  // 任务状态：待处理 / 已逾期
  },
  collection: 'remind_plans',
  scanIntervalMinutes: 5
};

// ============ 场景分类（与 remind.js SCENES 对齐，避免循环依赖，此处只取关键字） ============
var SCENE_HINTS = [
  { key: 'pickup', words: ['接', '送', '接送', '放学', '上学'], label: '接送' },
  { key: 'cert', words: ['证件', '护照', '身份证', '签证', '到期', '续保', '保险'], label: '证件' },
  { key: 'pay', words: ['缴费', '交费', '水电', '物业费', '还款'], label: '缴费' },
  { key: 'trip', words: ['出差', '订票', '机票', '高铁', '旅行', '酒店'], label: '出行' },
  { key: 'medical', words: ['复诊', '看病', '体检', '疫苗', '医院'], label: '健康' }
];

/**
 * 场景大类标签（用于脱敏后仍保留语义，如「家庭待办·接送」的兜底）。
 * @param {string} title
 * @returns {string} 命中的场景 label，未命中返回 '家庭待办'
 */
function sceneLabel(title) {
  var t = String(title || '');
  for (var i = 0; i < SCENE_HINTS.length; i++) {
    var h = SCENE_HINTS[i];
    for (var j = 0; j < h.words.length; j++) {
      if (t.indexOf(h.words[j]) !== -1) return h.label;
    }
  }
  return '家庭待办';
}

// ============ 脱敏（方案 B：显示标题 + 过滤敏感实体） ============

// 机构名：学校 / 医院 / 培训机构 / 银行（XX小学、XX医院、XX银行…）
// 用捕获组保留机构名前的动作短语（接/去/到/赴 + 孩子/人 等 2-4 字），
// 让「接孩子去海淀实验小学」→「接孩子去[已隐藏]」而非整段吞噬。
var ORG_RE = /((?:接|去|到|赴|送|带)(?:孩子|娃|人|家人)?[\u4e00-\u9fa5]{0,2})?[\u4e00-\u9fa5A-Za-z0-9]{1,10}?(小学|中学|幼儿园|学校|医院|银行|培训机构|诊所|社区)/g;
// 手机号
var PHONE_RE = /1[3-9]\d{9}/g;
// 身份证号（18 位）
var ID_RE = /\d{17}[\dXx]/g;
// 门牌地址（XX路XX号 / XX小区X栋X室）
var ADDR_RE = /[\u4e00-\u9fa5A-Za-z0-9]{1,10}(路|街|大道|小区|花园|公寓)\d{0,6}(号|栋|室|单元)?/g;

/**
 * 轻量脱敏：只过滤机构名 / 手机号 / 身份证 / 门牌地址，其余原文保留。
 * 人名不做自动过滤——家庭待办里「接孩子」这类词本身不敏感，
 * 而精确识别中文人名会误伤大量正常词（如「理发」「交房」），成本大于收益。
 *
 * @param {string} title 原始标题
 * @returns {string} 脱敏后标题
 */
function sanitizeTitle(title) {
  var t = String(title || '');
  if (!t) return '';
  t = t.replace(ORG_RE, function (m, prefix) { return (prefix || '') + '[已隐藏]'; });
  t = t.replace(ADDR_RE, '[已隐藏]');
  t = t.replace(PHONE_RE, '[已隐藏]');
  t = t.replace(ID_RE, '[已隐藏]');
  // 收敛连续占位符，避免「[已隐藏][已隐藏]」
  t = t.replace(/(\[已隐藏\])+/g, '[已隐藏]');
  return t.trim();
}

/**
 * 生成推送用的事项主题（thing 字段值）。
 * 微信 thing 类型通常 ≤20 字符，超长需截断。
 * @param {string} title
 * @param {number} maxLen 默认 20
 * @returns {string}
 */
function pushThingText(title, maxLen) {
  var limit = maxLen || 20;
  var cleaned = sanitizeTitle(title);
  if (!cleaned) return sceneLabel(title) + '待办';
  // 按字符数截断（中文按 1 字计，微信 thing 限额按字符）
  if (cleaned.length > limit) return cleaned.slice(0, limit - 1) + '…';
  return cleaned;
}

// ============ 提醒计划生成（关键级筛选） ============

/**
 * 从任务中筛出需要微信推送的「关键级」提醒。
 * 约束：1 次订阅授权 = 1 条推送 → 每任务只取 status==='active' 且 channel 含 'push' 的级别，
 * 最多 maxLevels 条（默认 1），按触发时间升序取最早的一条（最近到期优先）。
 *
 * @param {object} task 任务对象（含 remind、dueAt 等）
 * @param {object} remindModule remind.js 模块（注入避免循环依赖）
 * @param {object} opts { now, maxLevels }
 * @returns {Array<{levelIndex, pushAt, channel}>}
 */
function criticalLevels(task, remindModule, opts) {
  var o = opts || {};
  var maxLevels = o.maxLevels || 1;
  if (!task || task.state === 'done') return [];
  var rm = remindModule || {};
  var remindObj = null;
  // 优先用持久化的 remind 对象；无则按标题兜底生成（演示模式/旧数据）
  if (task.remind && task.remind.rules) remindObj = task.remind;
  else if (typeof rm.initRemind === 'function' && task.title) {
    // initRemind 吃标题，内部 classifyScene → buildDefaultRules（吃 scene key）
    remindObj = rm.initRemind(task.title);
  }
  if (!remindObj || !Array.isArray(remindObj.rules) || !remindObj.rules.length) return [];
  var rules = remindObj.rules;

  var resolved = typeof rm.resolveRules === 'function'
    ? rm.resolveRules(remindObj, task.dueAt || 0)
    : rules.map(function (r, i) { return { index: i, time: (task.dueAt || 0) + (r.offsetMinutes || 0) * 60000, rule: r }; });

  // 统一结构：{ levelIndex, time, rule }
  var list = resolved.map(function (r, i) {
    var rule = r.rule || rules[i] || {};
    return {
      levelIndex: typeof r.index === 'number' ? r.index : i,
      time: typeof r.time === 'number' ? r.time : (task.dueAt || 0),
      rule: rule
    };
  });

  // B1 源头通道路由：分配给 P2 的低频级别不生成 P1 计划，物理隔离防双发。
  // 默认关闭，待服务号认证 + 模板实测通过后由 P2_CHANNEL_ENABLED 打开。
  var router = o.channelRouter || (o.enableP2Routing ? routeChannel : null);

  // 只保留 push 通道 且 未触达 的级别
  var pushable = list.filter(function (r) {
    var ch = r.rule.channel || '';
    var status = r.rule.status || 'pending';
    var cancelled = remindObj.status === 'cancelled';
    if (router && router(task, r, remindModule) === 'P2') return false;
    return ch.indexOf('push') !== -1 && status === 'pending' && !cancelled;
  });
  // 按触发时间升序（最近优先）
  pushable.sort(function (a, b) { return a.time - b.time; });
  return pushable.slice(0, maxLevels).map(function (r) {
    return { levelIndex: r.levelIndex, pushAt: r.time, channel: r.rule.channel };
  });
}

/**
 * 生成一条提醒计划（写入云开发 remind_plans 集合的文档）。
 * @param {object} task
 * @param {object} remindModule
 * @param {object} opts { now, openid, maxLevels, migrate }
 * @returns {Array<object>} 计划文档数组
 */
function buildPlans(task, remindModule, opts) {
  var o = opts || {};
  var now = o.now || Date.now();
  // 终态（已完成 / 已婉拒）不再排任何推送计划
  var terminal = task && (task.state === 'done' || task.state === 'declined');
  var levels = terminal ? [] : criticalLevels(task, remindModule, o);
  var plans = levels.map(function (lv) {
    var pushAt = lv.pushAt;
    // 免打扰迁移：P0 已实现 migratePushTime，云函数与前端均可复用
    if (typeof o.migrate === 'function') {
      pushAt = o.migrate(pushAt, task.dueAt || 0);
    }
    return {
      taskId: String(task.id || ''),
      levelIndex: lv.levelIndex,
      openid: o.openid || '',
      thing: pushThingText(task.title || ''),
      dueAt: task.dueAt || 0,
      pushAt: pushAt,
      status: 'pending',
      createdAt: now,
      sentAt: 0,
      failCount: 0
    };
  });
  // 逾期阶梯：逾期第 1/3/7 天（索引 901-903）只作为候选参与竞争，不再单独成计划。
  var overdueUtil = require('./overdue');
  var ladder = terminal ? [] : overdueUtil.overduePlanTimes(task && task.dueAt, now);
  var overduePlans = ladder.map(function (it) {
    return {
      taskId: String(task.id || ''),
      levelIndex: it.index,
      openid: o.openid || '',
      thing: pushThingText(task.title || ''),
      dueAt: task.dueAt || 0,
      pushAt: it.time,
      status: 'pending',
      createdAt: now,
      sentAt: 0,
      failCount: 0
    };
  });
  // 一次授权 = 1 条推送额度：同一任务最多保留 1 条计划（候选 = 常规关键级 + 逾期阶梯）。
  // 规则：丢弃超过 24h 的过点计划（与 sendRemind 的 EXPIRE_MS 窗口对齐，避免发送即失败），
  // 其余按 pushAt 升序取最近一条；无候选则不建计划（端内 inbox 提醒兜底）。
  var WINDOW_MS = 24 * 3600 * 1000;
  var candidates = plans.concat(overduePlans)
    .filter(function (p) { return p.pushAt > now - WINDOW_MS; })
    .sort(function (a, b) { return a.pushAt - b.pushAt; });
  return candidates.slice(0, 1);
}

/**
 * 计划唯一键（幂等）：任务 + 级别。
 */
function planKey(plan) {
  return String(plan.taskId) + '#' + plan.levelIndex;
}

/**
 * P1 / P2 源头通道路由（B1 修正）。
 * P2 仅承接低频行动型节点（证件/保单到期前 30 天），其余全部归 P1。
 * 路由发生在计划生成阶段，P2 级别根本不写 remind_plans，避免跨库互斥失效。
 */
var P2_CHANNEL_ENABLED = false; // 服务号认证与模板实测通过后置 true（可运行时设置）
var P2_SCENES = ['证件', '保单'];

function p2Enabled() {
  return !!(module.exports && module.exports.P2_CHANNEL_ENABLED);
}

function ruleOffsetMinutes(task, level, remindModule) {
  if (level && level.rule && level.rule.offsetMinutes !== undefined) {
    return Math.abs(Number(level.rule.offsetMinutes || 0));
  }
  var remindObj = task && task.remind;
  if (!remindObj || !Array.isArray(remindObj.rules)) return 0;
  var rm = remindModule || {};
  var idx = level && typeof level.levelIndex === 'number' ? level.levelIndex : 0;
  var resolved = typeof rm.resolveRules === 'function'
    ? rm.resolveRules(remindObj, task.dueAt || 0)
    : remindObj.rules;
  var item = resolved[idx] || remindObj.rules[idx] || {};
  return Math.abs(Number((item.rule || item).offsetMinutes || 0));
}

function routeChannel(task, level, remindModule) {
  var label = sceneLabel((task && task.title) || '');
  // 提前量 ≥ 7 天（≥10080 分钟）视为低频关键节点
  var early = ruleOffsetMinutes(task, level, remindModule) >= 10080;
  if (p2Enabled() && early && P2_SCENES.indexOf(label) !== -1) return 'P2';
  return 'P1';
}

function routeChannels(task, remindModule, opts) {
  var o = opts || {};
  var levels = criticalLevels(task, remindModule, o);
  var groups = { P1: [], P2: [] };
  levels.forEach(function (lv) {
    groups[routeChannel(task, lv, remindModule)].push(lv);
  });
  return groups;
}

module.exports = {
  CONFIG: CONFIG,
  SCENE_HINTS: SCENE_HINTS,
  sceneLabel: sceneLabel,
  sanitizeTitle: sanitizeTitle,
  pushThingText: pushThingText,
  criticalLevels: criticalLevels,
  buildPlans: buildPlans,
  planKey: planKey,
  P2_CHANNEL_ENABLED: P2_CHANNEL_ENABLED,
  P2_SCENES: P2_SCENES,
  routeChannel: routeChannel,
  routeChannels: routeChannels
};
