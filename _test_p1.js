/**
 * _test_p1.js — P1 订阅消息推送纯函数定向测试
 * 覆盖：模板配置 / 场景标签 / 脱敏 / thing 截断 / 关键级筛选 / 计划生成 / 幂等键
 */
const sub = require('./utils/subscribe');
const remind = require('./utils/remind');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

// ---------- 配置 ----------
eq(sub.CONFIG.env, 'jiashi-remind-d2gywufep3e482c55', 'CFG-01 环境 ID');
ok(sub.CONFIG.templateId.indexOf('79x8aj') === 0, 'CFG-02 模板 ID 前缀');
eq(sub.CONFIG.fields.thing, 'thing1', 'CFG-03 thing 字段 key');
eq(sub.CONFIG.fields.time, 'time2', 'CFG-04 time 字段 key');
eq(sub.CONFIG.fields.phrase, 'phrase3', 'CFG-05 phrase 字段 key');

// ---------- 场景标签 ----------
eq(sub.sceneLabel('接孩子放学'), '接送', 'SC-01 接送场景');
eq(sub.sceneLabel('护照下月到期'), '证件', 'SC-02 证件场景');
eq(sub.sceneLabel('交水电费'), '缴费', 'SC-03 缴费场景');
eq(sub.sceneLabel('整理房间'), '家庭待办', 'SC-04 未命中兜底');

// ---------- 脱敏（方案 B） ----------
var sz1 = sub.sanitizeTitle('接孩子去海淀实验小学');
ok(sz1.indexOf('接') === 0 && sz1.indexOf('小学') === -1 && sz1.indexOf('[已隐藏]') !== -1, 'SZ-01 学校名过滤且保留动作词');
var sz2 = sub.sanitizeTitle('去市第一医院复诊');
ok(sz2.indexOf('去') === 0 && sz2.indexOf('医院') === -1 && sz2.indexOf('复诊') !== -1, 'SZ-02 医院名过滤且保留动作词');
eq(sub.sanitizeTitle('联系 13800138000'), '联系 [已隐藏]', 'SZ-03 手机号过滤');
eq(sub.sanitizeTitle('护照到期办理'), '护照到期办理', 'SZ-04 普通词保留');
eq(sub.sanitizeTitle('接孩子'), '接孩子', 'SZ-05 「接孩子」不误伤');
eq(sub.sanitizeTitle('理发 交房'), '理发 交房', 'SZ-06 人名误伤防护（理发/交房保留）');
ok(sub.sanitizeTitle('13800138000').indexOf('138') === -1, 'SZ-07 纯手机号全过滤');
eq(sub.sanitizeTitle(''), '', 'SZ-08 空标题');

// ---------- thing 截断（≤20 字符） ----------
ok(sub.pushThingText('接孩子去海淀实验小学').length <= 20, 'TH-01 脱敏后长度合规');
ok(sub.pushThingText('这是一个非常非常非常非常长的家庭待办事项标题').length <= 20, 'TH-02 超长截断');
eq(sub.pushThingText(''), '家庭待办待办', 'TH-03 空标题兜底');
eq(sub.pushThingText('护照到期', 5), '护照到期', 'TH-04 指定长度内不截断');

// ---------- 关键级筛选 ----------
function mkTask(overrides) {
  return Object.assign({ id: 't1', title: '护照到期', state: 'active', dueAt: Date.now() + 86400000 }, overrides || {});
}
var rules = [
  { offsetMinutes: -43200, channel: 'push+inbox', status: 'pending' },
  { offsetMinutes: -1440, channel: 'inbox', status: 'pending' },
  { offsetMinutes: 0, channel: 'push+inbox', status: 'pending' }
];
var t1 = mkTask({ remind: { rules: rules, status: 'active' } });
var lv = sub.criticalLevels(t1, remind, {});
eq(lv.length, 1, 'CL-01 默认只取 1 个关键级');
ok(lv[0].pushAt === t1.dueAt - 43200 * 60000, 'CL-02 取最早 push 级（提前30天）');
eq(lv[0].levelIndex, 0, 'CL-03 级别索引正确');
var lv2 = sub.criticalLevels(t1, remind, { maxLevels: 2 });
eq(lv2.length, 2, 'CL-04 maxLevels=2 取两条');
var tDone = mkTask({ state: 'done', remind: { rules: rules, status: 'cancelled' } });
eq(sub.criticalLevels(tDone, remind, {}).length, 0, 'CL-05 已完成任务不生成推送');
var tCancelled = mkTask({ remind: { rules: rules, status: 'cancelled' } });
eq(sub.criticalLevels(tCancelled, remind, {}).length, 0, 'CL-06 cancelled 提醒不推送');
var tSent = mkTask({ remind: { rules: [
  { offsetMinutes: -43200, channel: 'push+inbox', status: 'sent' },
  { offsetMinutes: -1440, channel: 'inbox', status: 'pending' },
  { offsetMinutes: 0, channel: 'push+inbox', status: 'pending' }
], status: 'active' } });
var lv3 = sub.criticalLevels(tSent, remind, {});
eq(lv3.length, 1, 'CL-07 已触达级跳过');
ok(lv3[0].levelIndex === 2, 'CL-08 跳过已发送取下一条 push');
var tOld = mkTask({ title: '接送孩子' });
ok(sub.criticalLevels(tOld, remind, {}).length >= 0, 'CL-09 无 remind 任务经 initRemind 兜底不报错');

// ---------- 计划生成 ----------
var NOW = 1700000000000;
var overdue = require('./utils/overdue');
var ladderCnt = overdue.overduePlanTimes(t1.dueAt, NOW).length;
var plans = sub.buildPlans(t1, remind, { now: NOW, openid: 'oABC123' });
eq(plans.length, 1 + ladderCnt, 'BP-01 计划数量=关键级数+未到点逾期阶梯数');
eq(plans[0].levelIndex, 0, 'BP-01b 首条为 P1 关键级');
ok(plans.slice(1).every(function (p) { return p.levelIndex >= 900; }), 'BP-01c 其余为逾期阶梯 901-903');
eq(plans[0].openid, 'oABC123', 'BP-02 openid 写入');
eq(plans[0].taskId, 't1', 'BP-03 taskId 写入');
eq(plans[0].status, 'pending', 'BP-04 初始状态 pending');
eq(plans[0].sentAt, 0, 'BP-05 sentAt 初始 0');
eq(plans[0].createdAt, NOW, 'BP-06 createdAt=now');
ok(plans[0].thing.indexOf('已隐藏') === -1, 'BP-07 普通标题不误脱敏');
// 免打扰迁移注入
var migrated = sub.buildPlans(t1, remind, { now: NOW, openid: 'o1', migrate: function (t) { return t + 3600000; } });
ok(migrated[0].pushAt === t1.dueAt - 43200 * 60000 + 3600000, 'BP-08 迁移函数生效');

// ---------- 单条计划不变式：1 次授权 = 1 条推送额度（收敛逾期阶梯） ----------
// 已逾期 1 小时：常规级仍在 24h 窗口内，逾期阶梯有未来档位 → 仍只保留 1 条，且常规级优先
var tOver = mkTask({ id: 't_over', title: '还房贷', dueAt: NOW - 3600000, remind: { rules: [
  { offsetMinutes: 0, channel: 'push+inbox', status: 'pending' } ], status: 'active' } });
var pOver = sub.buildPlans(tOver, remind, { now: NOW, openid: 'o1' });
eq(pOver.length, 1, 'BP-09 逾期任务也只生成 1 条计划');
eq(pOver[0].levelIndex, 0, 'BP-10 窗口内常规级优先（pushAt 更早）');

// 常规级超过 24h 窗口：候选只剩逾期阶梯，仍只取最近一条（逾期第 3 天档）
var tLate = mkTask({ id: 't_late', title: '还房贷', dueAt: NOW - 2 * 86400000, remind: { rules: [
  { offsetMinutes: 0, channel: 'push+inbox', status: 'pending' } ], status: 'active' } });
var pLate = sub.buildPlans(tLate, remind, { now: NOW, openid: 'o1' });
eq(pLate.length, 1, 'BP-11 常规级过期后仍只取 1 条阶梯计划');
ok(pLate[0].levelIndex >= 900, 'BP-12 候选取逾期阶梯（901-903）');
eq(pLate[0].pushAt, (NOW - 2 * 86400000) + 3 * 86400000, 'BP-13 阶梯取最近未到点档位');
ok(overdue.overduePlanTimes(tLate.dueAt, NOW).length >= 2, 'BP-13b 前置：该任务存在多条阶梯候选');

// 无 remind 规则兜底场景：计划数仍不超过 1
var tNoRemind = mkTask({ id: 't_nr', title: '接送孩子', dueAt: NOW - 3600000 });
ok(sub.buildPlans(tNoRemind, remind, { now: NOW, openid: 'o1' }).length <= 1, 'BP-14 无规则任务计划数 <= 1');

// 终态 declined 不再生成任何计划（此前只拦了逾期阶梯，常规级会漏出）
var tDec = mkTask({ id: 't_dec', state: 'declined', dueAt: NOW + 86400000, remind: { rules: rules, status: 'active' } });
eq(sub.buildPlans(tDec, remind, { now: NOW, openid: 'o1' }).length, 0, 'BP-15 已婉拒不排计划');
eq(sub.buildPlans(tDone, remind, { now: NOW, openid: 'o1' }).length, 0, 'BP-15b 已完成不排计划');

// 即使调用方请求多条级别，也受单条额度约束
ok(sub.buildPlans(t1, remind, { now: NOW, openid: 'o1', maxLevels: 2 }).length <= 1, 'BP-16 maxLevels=2 仍只返回 1 条');

// ---------- 幂等键 ----------
eq(sub.planKey({ taskId: 't1', levelIndex: 0 }), 't1#0', 'PK-01 幂等键格式');
ok(sub.planKey({ taskId: 't1', levelIndex: 0 }) !== sub.planKey({ taskId: 't1', levelIndex: 1 }), 'PK-02 不同级别不同键');

console.log('');
console.log(`P1 subscribe 专项：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
