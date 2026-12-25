'use strict';

const { loadConfig, validateConfig } = require('../src/config');
const { createStore } = require('../src/store');
const cryptoMod = require('../src/wechat-crypto');
const { parseXml } = require('../src/xml');
const { createServer } = require('../src/server');
const { createHandler } = require('../src/handler');
const { miniprogramLink } = require('../src/wechat-api');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'; // 43 chars
const TOKEN = 'jiashi_test_token';

// ---- config ----
const cfg = loadConfig({ WX_APPID: 'wx123', WX_TOKEN: TOKEN, KILL_PROACTIVE: '1' });
eq(validateConfig(cfg).ok, false, 'CFG-01 缺少必填项时校验失败');
eq(cfg.killSwitch.proactive, true, 'CFG-02 急停开关解析');
eq(cfg.quietHours.weekdayStart, '21:30', 'CFG-03 免打扰配置');

// ---- store ----
const store = createStore({ filePath: require('os').tmpdir() + '/p2-test-store.json' });
store.reset();
const draft = store.table('chat_drafts').insert({ draft_id: 'd1', union_id: 'u1', status: 'pending' });
eq(draft.draft_id, 'd1', 'ST-01 插入');
eq(store.table('chat_drafts').count(), 1, 'ST-02 计数');
store.table('chat_drafts').update(function (r) { return r.draft_id === 'd1'; }, { status: 'confirmed' });
eq(store.table('chat_drafts').findOne(function (r) { return r.draft_id === 'd1'; }).status, 'confirmed', 'ST-03 更新');
store.table('chat_drafts').remove(function (r) { return r.draft_id === 'd1'; });
eq(store.table('chat_drafts').count(), 0, 'ST-04 删除');

// ---- crypto ----
const sig = cryptoMod.createSignature(TOKEN, '1700000000', 'nonce1');
ok(cryptoMod.checkSignature(TOKEN, '1700000000', 'nonce1', sig), 'CR-01 验签通过');
ok(!cryptoMod.checkSignature(TOKEN, '1700000000', 'nonce1', 'bad'), 'CR-02 验签拒绝');
const enc = cryptoMod.encrypt(AES_KEY, 'wx123', '<xml><Content>hello</Content></xml>');
const dec = cryptoMod.decrypt(AES_KEY, enc, 'wx123');
eq(dec.message, '<xml><Content>hello</Content></xml>', 'CR-03 加解密往返');
let appidMismatch = false;
try { cryptoMod.decrypt(AES_KEY, enc, 'wx999'); } catch (e) { appidMismatch = true; }
ok(appidMismatch, 'CR-04 appid 校验');

// ---- xml ----
const parsed = parseXml('<xml><ToUserName><![CDATA[gh_1]]></ToUserName><Content>护照放哪</Content></xml>');
eq(parsed.ToUserName, 'gh_1', 'XML-01 CDATA');
eq(parsed.Content, '护照放哪', 'XML-02 普通节点');

// ---- miniprogram link ----
const link = miniprogramLink('wx1a2b2f660be76b30', 'pages/collect/collect?draft=d1', '点此确认入库 ›');
ok(link.indexOf('data-miniprogram-appid="wx1a2b2f660be76b30"') !== -1, 'LINK-01 appid');
ok(link.indexOf('data-miniprogram-path="pages/collect/collect?draft=d1"') !== -1, 'LINK-02 path');

// ---- handler 幂等 ----
const calls = [];
const fullCfg = Object.assign({}, cfg, { appId: 'wx123', appSecret: 'sec', encodingAESKey: AES_KEY, token: TOKEN });
const fakeApi = {
  sendCustomerText: function (openid, text) { calls.push({ openid: openid, text: text }); return Promise.resolve({ errcode: 0 }); }
};
const handler = createHandler(fullCfg, { store: store, api: fakeApi, now: function () { return 1700000000000; } });
const msg = { FromUserName: 'o_user1', MsgType: 'text', Content: '下午4点半接孩子', MsgId: '10001', CreateTime: '1700000000' };

Promise.resolve()
  .then(function () { return handler.handle(msg); })
  .then(function () { return handler.handle(msg); })
  .then(function () {
    eq(calls.length, 1, 'HD-01 同一 MsgId 幂等，仅回 1 条');
    ok(calls[0].text.indexOf('尚未绑定家庭身份') !== -1, 'HD-02 未绑定身份时拒绝记录');
    return handler.handle({ FromUserName: 'o_user1', MsgType: 'event', Event: 'subscribe', CreateTime: '1700000001' });
  })
  .then(function () {
    ok(calls[1].text.indexOf('欢迎使用家序') !== -1, 'HD-03 关注欢迎语');
    console.log('BASIC RESULT: ' + pass + ' passed, ' + fail + ' failed');
    if (fail) process.exit(1);
  })
  .catch(function (e) { console.error(e); process.exit(1); });
