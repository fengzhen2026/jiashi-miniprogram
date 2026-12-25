'use strict';

const { createStore } = require('../src/store');
const { createIdentity } = require('../src/identity');
const { createProactiveSender, migrateQuiet, normalizeTemplateTitle } = require('../src/proactive');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const cfg = {
  appId: 'wx123', appSecret: 'sec', token: 't', encodingAESKey: 'k',
  mpAppId: 'wx1a2b2f660be76b30', subscribeTemplateId: 'TPL_DEFAULT',
  subscribeTemplates: { certificate: 'TPL_CERT' },
  quietHours: { weekdayStart: '21:30', weekdayEnd: '07:30', weekendStart: '07:30', weekendEnd: '09:30' },
  killSwitch: { all: false, proactive: false, write: false, query: false }
};
const store = createStore({ filePath: require('os').tmpdir() + '/p2-test-proactive.json' });
store.reset();
const identity = createIdentity(store, { now: function () { return 1700000000000; } });
const A = identity.bind({ unionId: 'uA', mpOpenid: 'oA', familyId: 'F1', memberId: 'M1', role: 'owner' }).binding;
const B = identity.bind({ unionId: 'uB', mpOpenid: 'oB', familyId: 'F1', memberId: 'M2', role: 'member' }).binding;
const C = identity.bind({ unionId: 'uC', mpOpenid: 'oC', familyId: 'F1', memberId: 'M3', role: 'member' }).binding;

// 免打扰迁移
eq(migrateQuiet(Date.UTC(2026, 11, 25, 14, 0), cfg), Date.UTC(2026, 11, 25, 23, 30), 'QH-01 工作日 22:00 → 次日 07:30');
eq(migrateQuiet(Date.UTC(2026, 11, 26, 0, 0), cfg), Date.UTC(2026, 11, 26, 1, 30), 'QH-02 周末 08:00 → 09:30');
eq(migrateQuiet(Date.UTC(2026, 11, 25, 8, 0), cfg), Date.UTC(2026, 11, 25, 8, 0), 'QH-03 工作日 16:00 不迁移');
eq(normalizeTemplateTitle('家序，护照到期'), '护照到期提醒', 'TPL-01 标题规范');

const sent = [];
const api = {
  sendSubscribeMessage: function (openid, tpl, data, page, state) {
    sent.push({ openid: openid, tpl: tpl, data: data, page: page, state: state });
    return Promise.resolve({ errcode: 0 });
  }
};
const sender = createProactiveSender(store, cfg, api, { now: function () { return 1700000000000; } });

// 仅订阅人可收
store.table('subscription_quota').insert({ mp_openid: 'oA', union_id: 'uA', category: 'certificate', remain: 1 });
const plan = { taskId: 't1', levelIndex: 0, union_id: 'uA', category: 'certificate', title: '护照到期办理', cardTitle: '证件到期提醒', whenText: '2027-01-24', location: '玄关抽屉' };

sender.sendDueCard(plan).then(function (r) {
  eq(r.sent, true, 'PC-01 已订阅责任人收到卡片');
  eq(sent.length, 1, 'PC-02 仅发 1 条');
  eq(sent[0].openid, 'oA', 'PC-03 按 openid 定向');
  eq(sent[0].tpl, 'TPL_CERT', 'PC-04 按类别选模板');
  eq(sent[0].state, 'formal', 'PC-05 正式版状态');
  ok(sent[0].page.indexOf('pages/detail/detail?id=t1') === 0, 'PC-06 仅跳本事务详情页');
  return sender.sendDueCard(plan);
}).then(function (r) {
  eq(r.reason, 'duplicate', 'PC-07 幂等键防双发');
  return sender.sendDueCard(Object.assign({}, plan, { taskId: 't2', union_id: 'uC' }));
}).then(function (r) {
  eq(r.reason, 'no-quota', 'PC-08 一次订阅一条（无余量不发）');
  return sender.sendDueCard(Object.assign({}, plan, { taskId: 't3', union_id: 'uB', category: 'certificate' }));
}).then(function (r) {
  eq(r.reason, 'no-quota', 'PC-09 未订阅人无配额无法发送');
  // 退订
  store.table('subscription_quota').insert({ mp_openid: 'oB', union_id: 'uB', category: 'certificate', remain: 1 });
  store.table('subscription_quota').insert({ mp_openid: 'oA', union_id: 'uA', category: 'default', remain: 1 });
  sender.optOut('oB', 'certificate');
  return sender.sendDueCard(Object.assign({}, plan, { taskId: 't3', union_id: 'uB', category: 'certificate' }));
}).then(function (r) {
  eq(r.reason, 'optout', 'PC-10 按类别退订生效');
  // 24h 限频
  return sender.sendDueCard(Object.assign({}, plan, { taskId: 't4', category: 'default' }));
}).then(function (r) {
  eq(r.reason, 'daily-limit', 'PC-11 24h 内 ≤1 条/人');
  // 急停
  cfg.killSwitch.proactive = true;
  return sender.sendDueCard(Object.assign({}, plan, { taskId: 't5', category: 'default' }));
}).then(function (r) {
  eq(r.reason, 'kill-switch', 'PC-12 分级急停生效');
  console.log('PROACTIVE RESULT: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
}).catch(function (e) { console.error(e); process.exit(1); });
