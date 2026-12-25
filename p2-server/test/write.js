'use strict';

const { createStore } = require('../src/store');
const { createIdentity } = require('../src/identity');
const { parseMessage } = require('../src/parse');
const { createDraftFromMessage, markDraftConfirmed } = require('../src/commands');
const { createHandler } = require('../src/handler');
const { createApi, signRequest } = require('../src/api');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const NOW = new Date(2026, 11, 25, 13, 30).getTime();
const TOKEN = 't', AES = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const cfg = {
  appId: 'wx123', appSecret: 'sec', token: TOKEN, encodingAESKey: AES,
  mpAppId: 'wx1a2b2f660be76b30', dataFile: '', apiSecret: 'api-secret',
  aiWording: '', ipCidrs: [],
  killSwitch: { all: false, proactive: false, write: false, query: false }
};
const store = createStore({ filePath: require('os').tmpdir() + '/p2-test-write.json' });
store.reset();
const sent = [];
const fakeApi = {
  sendCustomerText: function (openid, text) { sent.push({ openid: openid, text: text }); return Promise.resolve({ errcode: 0 }); }
};
const identity = createIdentity(store, { now: function () { return NOW; } });
const A = identity.bind({ unionId: 'uA', mpOpenid: 'oA', miniOpenid: 'mA', familyId: 'F1', memberId: 'M1', displayName: '爸爸', role: 'owner' }).binding;

// ---- 解析与分类 ----
const p1 = parseMessage('家记：护照 2027-01-24 到期，放玄关抽屉', { now: NOW });
eq(p1.target, 'memories', 'P-01 家记前缀');
eq(p1.payload.expireAt, '2027-01-24', 'P-02 到期日提取');
const p2 = parseMessage('待办：下午4点半接孩子放学', { now: NOW });
eq(p2.target, 'tasks', 'P-03 待办前缀');
ok(!!p2.payload.remindJson, 'P-04 生成提醒草稿 JSON');
const p3 = parseMessage('随便一句话', { now: NOW });
ok(p3.needsClarify, 'P-05 低置信度澄清');

// ---- 草稿与文字链 ----
const deps = { store: store, api: fakeApi, cfg: cfg, now: function () { return NOW; } };
createDraftFromMessage('家记：护照 2027-01-24 到期，放玄关抽屉', A, deps).then(function (r) {
  eq(r.code, 'OK', 'W-01 创建草稿');
  eq(sent.length, 1, 'W-02 固定回 1 条客服消息');
  ok(sent[0].text.indexOf('data-miniprogram-appid="wx1a2b2f660be76b30"') !== -1, 'W-03 文字链小程序 appid');
  ok(sent[0].text.indexOf('pages/collect/collect?draft=') !== -1, 'W-04 文字链 draft 参数');
  eq(store.table('chat_drafts').count(), 1, 'W-05 草稿入库但主库未写');
  ok(sent[0].text.indexOf('13800138000') === -1, 'W-06 出站脱敏');

  return createDraftFromMessage('家记：护照 2027-01-24 到期，放玄关抽屉', A, deps);
}).then(function (r) {
  eq(r.code, 'DUPLICATE', 'W-07 近 7 天查重');

  // handler 端到端：记录 → 查询 → 完成
  const handler = createHandler(cfg, { store: store, api: fakeApi, identity: identity, now: function () { return NOW; } });
  const before = sent.length;
  return handler.handle({ FromUserName: 'oA', MsgType: 'text', Content: '待办：下午4点半接孩子放学', MsgId: '20001', CreateTime: '1' })
    .then(function () {
      eq(sent.length - before, 1, 'W-08 端到端记录仅回 1 条');
      return handler.handle({ FromUserName: 'oA', MsgType: 'text', Content: '待办：下午4点半接孩子放学', MsgId: '20001', CreateTime: '1' });
    })
    .then(function (r) {
      eq(r.skipped, 'duplicate', 'W-09 MsgId 幂等');
      // 镜像同步后查询
      const api = createApi(cfg, { store: store, identity: identity, now: function () { return NOW; } });
      const body = JSON.stringify({
        union_id: 'uA', full: true,
        records: [
          { record_id: 'r1', source: 'home_items', family_id: 'F1', title: '护照', category: '证件', location: '玄关抽屉', expire_at: '2027-01-24', visibility: 'family', deleted: 0, updated_at: NOW },
          { record_id: 't1', source: 'tasks', family_id: 'F1', title: '接孩子放学', due_at: NOW + 3600000, status: 'active', visibility: 'family', deleted: 0, updated_at: NOW }
        ]
      });
      const ts = String(NOW);
      const sig = signRequest('api-secret', 'POST', '/api/mirror/sync', body, ts);
      return api.handle('POST', '/api/mirror/sync', JSON.parse(body), { rawBody: body, timestamp: ts, sign: sig });
    })
    .then(function (res) {
      eq(res.status, 200, 'API-01 镜像同步成功');
      eq(res.body.applied, 2, 'API-02 同步条数');
      const api = createApi(cfg, { store: store, identity: identity, now: function () { return NOW; } });
      const bad = JSON.stringify({ union_id: 'uA' });
      return api.handle('POST', '/api/draft/get', JSON.parse(bad), { rawBody: bad, timestamp: String(NOW), sign: 'bad' });
    })
    .then(function (res) {
      eq(res.status, 401, 'API-03 伪造签名拒绝');
      const api = createApi(cfg, { store: store, identity: identity, now: function () { return NOW; } });
      const draftId = store.table('chat_drafts').all()[0].draft_id;
      const body = JSON.stringify({ draft_id: draftId, union_id: 'uA' });
      const sig = signRequest('api-secret', 'POST', '/api/draft/get', body, String(NOW));
      return api.handle('POST', '/api/draft/get', JSON.parse(body), { rawBody: body, timestamp: String(NOW), sign: sig });
    })
    .then(function (res) {
      eq(res.status, 200, 'API-04 草稿拉取成功');
      eq(markDraftConfirmed(store, res.body.draft_id, 'uA'), 1, 'API-05 确认回写');
      const draft = store.table('chat_drafts').all()[0];
      const body = JSON.stringify({ draft_id: draft.draft_id, union_id: 'uA' });
      const sig = signRequest('api-secret', 'POST', '/api/draft/get', body, String(NOW));
      const api = createApi(cfg, { store: store, identity: identity, now: function () { return NOW; } });
      return api.handle('POST', '/api/draft/get', JSON.parse(body), { rawBody: body, timestamp: String(NOW), sign: sig });
    })
    .then(function (res) {
      eq(res.status, 410, 'API-06 已确认草稿不可重复读');
      const otherBody = JSON.stringify({ draft_id: store.table('chat_drafts').all()[0].draft_id, union_id: 'uOther' });
      const otherSig = signRequest('api-secret', 'POST', '/api/draft/get', otherBody, String(NOW));
      const api = createApi(cfg, { store: store, identity: identity, now: function () { return NOW; } });
      return api.handle('POST', '/api/draft/get', JSON.parse(otherBody), { rawBody: otherBody, timestamp: String(NOW), sign: otherSig });
    })
    .then(function (res) {
      eq(res.status, 403, 'API-07 跨 union 草稿拒绝');
      const handler = createHandler(cfg, { store: store, api: fakeApi, identity: identity, now: function () { return NOW; } });
      const start = sent.length;
      const promises = [];
      for (let i = 0; i < 10; i++) {
        promises.push(handler.handle({
          FromUserName: 'oA', MsgType: 'text', Content: '护照放哪了',
          MsgId: String(30000 + i), CreateTime: String(i)
        }));
      }
      return Promise.all(promises).then(function () {
        eq(sent.length - start, 10, 'Q-16 连问 10 次固定各回 1 条，无额度报错');
        ok(sent[sent.length - 1].text.indexOf('玄关抽屉') !== -1, 'Q-17 会话内查家记命中');
      });
    })
    .then(function () {
      const handler = createHandler(cfg, { store: store, api: fakeApi, identity: identity, now: function () { return NOW; } });
      const start = sent.length;
      return handler.handle({ FromUserName: 'oA', MsgType: 'text', Content: '改期到明天4点半', MsgId: '40001', CreateTime: '2' })
        .then(function () {
          eq(sent.length - start, 1, 'W-10 改期仅回 1 条');
          ok(sent[sent.length - 1].text.indexOf('pages/detail/detail?id=t1&action=reschedule') !== -1, 'W-11 改期动作链接');
          console.log('WRITE RESULT: ' + pass + ' passed, ' + fail + ' failed');
          if (fail) process.exit(1);
        })
    })
  })
  .catch(function (e) { console.error(e); process.exit(1); });

