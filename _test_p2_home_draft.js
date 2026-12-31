// P2 家记草稿分流定向测试（HD1-HD16 + P2a-P2e）
// 验证：parse.js target/homeViewType、p2-client 一次性通道、collect 分流、
// jiacang 预填（_applySecretPatch 敏感派生）与 confirmDraft 回写闭环。
// 运行目录无关：固定到脚本所在目录。
process.chdir(__dirname);
const fs = require('fs');
const path = require('path');

const mem = {};
const wxCalls = { redirect: [], navigate: [] };
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showToast: () => {},
  navigateTo: (o) => { wxCalls.navigate.push(o && o.url); },
  redirectTo: (o) => { wxCalls.redirect.push(o && o.url); },
  showModal: () => {},
};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
}

// ---- p2-client 桩（可编程；真实通道行为另用 loadRealP2 独立验证）----
const p2State = { draft: null, stashed: [], confirmed: [] };
const Module = require('module');
const p2Path = require.resolve('./utils/p2-client.js');
const p2Stub = new Module(p2Path, null);
p2Stub.filename = p2Path; p2Stub.loaded = true;
p2Stub.exports = {
  getDraft: function () { return Promise.resolve(p2State.draft); },
  confirmDraft: function (id, uid) { p2State.confirmed.push({ id: id, uid: uid }); return Promise.resolve({ ok: true }); },
  stashHomePrefill: function (p) { p2State.stashed.push(p); },
  consumeHomePrefill: function () { return p2State.stashed.shift() || null; },
  call: function () { return Promise.resolve({ ok: false, error: 'stub' }); },
  syncMirror: function () { return Promise.resolve({ ok: false, error: 'stub' }); },
  bind: function () { return Promise.resolve({ ok: false, error: 'stub' }); },
  reportQuota: function () { return Promise.resolve({ ok: false, error: 'stub' }); },
};
require.cache[p2Path] = p2Stub;

// ---- store 桩：以 local-store 为基底（collect.js 顶层需 createTaskStore），混入 getSession ----
const storePath = require.resolve('./utils/store.js');
const storeStub = new Module(storePath, null);
storeStub.filename = storePath; storeStub.loaded = true;
storeStub.exports = Object.assign({}, require('./utils/local-store.js'), {
  getSession: function () { return Promise.resolve({ unionId: 'u9' }); }
});
require.cache[storePath] = storeStub;

// ---- HD1-HD4：parse.js 服务端分流字段 ----
const parse = require('./p2-server/src/parse.js');
const NOW = new Date(2026, 11, 31, 12, 0, 0);
const r1 = parse.parseMessage('家记：护照 2027-05-01 到期', { now: NOW });
ok(r1.target === 'home_items' && r1.payload.targetTable === 'home_items', 'HD1 家记前缀 target=home_items', r1.target);
ok(r1.payload.homeViewType === 'item', 'HD2 家记草稿 item 模板', r1.payload.homeViewType);
const r2 = parse.parseMessage('信息：宽带密码 abc123', { now: NOW });
ok(r2.target === 'home_items' && r2.payload.homeViewType === 'info', 'HD3 信息前缀 info 模板', { t: r2.target, v: r2.payload.homeViewType });
const r3 = parse.parseMessage('待办：周六体检', { now: NOW });
ok(r3.target === 'tasks' && r3.payload.homeViewType !== 'info', 'HD4 待办前缀不受影响', r3.target);
const s1 = parse.draftSummary({ title: '护照', expireAt: '2027-05-01', location: '书房' }, 'home_items');
const s2 = parse.draftSummary({ title: '体检', dueText: '周六' }, 'tasks');
ok(s1.indexOf('将存入家藏') >= 0 && s2.indexOf('将存入家藏') < 0, 'HD4b 回复文案家记类注明存入家藏', { s1: s1, s2: s2 });
const r4 = parse.parseMessage('户口本 放在玄关抽屉', { now: NOW });
ok(r4.target === 'home_items', 'HD4c 隐式家记信号落 home_items', r4.target);

// ---- P2a-P2e：真实 p2-client 通道（storage 降级 / globalData 一次性消费）----
function loadRealP2(getAppImpl) {
  const src = fs.readFileSync(path.join(__dirname, 'utils', 'p2-client.js'), 'utf8');
  const m = { exports: {} };
  const fn = new Function('wx', 'getApp', 'module', 'exports', src + '\n;return module.exports;');
  return fn(global.wx, getAppImpl, m, m.exports);
}
const p2a = loadRealP2(undefined);
p2a.stashHomePrefill({ title: 'A', homeViewType: 'item' });
ok(mem['jiashi_p2_home_prefill'] && mem['jiashi_p2_home_prefill'].title === 'A', 'P2a 无 getApp 降级 storage', mem['jiashi_p2_home_prefill']);
const gotA = p2a.consumeHomePrefill();
ok(gotA && gotA.title === 'A' && mem['jiashi_p2_home_prefill'] === undefined, 'P2b storage 一次性消费读后即清', mem['jiashi_p2_home_prefill']);
ok(p2a.consumeHomePrefill() === null, 'P2c 二次消费返回空');
const gd = {};
const p2b = loadRealP2(function () { return { globalData: gd }; });
p2b.stashHomePrefill({ title: 'B', homeViewType: 'info' });
ok(gd['jiashi_p2_home_prefill'] && gd['jiashi_p2_home_prefill'].title === 'B' && !mem['jiashi_p2_home_prefill'], 'P2d globalData 优先于 storage', gd);
ok(p2b.consumeHomePrefill().title === 'B' && gd['jiashi_p2_home_prefill'] === null, 'P2e globalData 消费后置空', gd);

// ---- 页面桩工具：路径 setData ----
function makePage(def) {
  const p = Object.create(def);
  p.data = JSON.parse(JSON.stringify(def.data || {}));
  p.setData = function (patch, cb) {
    const self = this;
    Object.keys(patch).forEach(function (key) {
      const parts = key.split('.');
      let o = self.data;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!o[parts[i]]) o[parts[i]] = {};
        o = o[parts[i]];
      }
      o[parts[parts.length - 1]] = patch[key];
    });
    if (cb) cb.call(this);
  };
  return p;
}
function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// ---- HD5-HD9：collect 分流 ----
let collectDef = null;
const _Page = global.Page;
global.Page = function (def) { collectDef = def; };
require('./pages/collect/collect.js');

(async function () {
  const cp = makePage(collectDef);
  cp._inputVersion = 0;
  cp.aiCtx = {};
  p2State.draft = {
    draft_id: 'dh1', raw_text: '家记：护照 2027-05-01 到期', target_table: 'home_items',
    parsed_json: { title: '护照', targetTable: 'home_items', homeViewType: 'item', expireAt: '2027-05-01', category: '证件', location: '' }
  };
  cp._loadP2Draft('dh1');
  await delay(60);
  const st = p2State.stashed[0];
  ok(p2State.stashed.length === 1 && st && st.title === '护照' && st.homeViewType === 'item' && st.draftId === 'dh1' && st.unionId === 'u9', 'HD5 collect 家记草稿进通道', p2State.stashed);
  ok(wxCalls.redirect.length === 1 && /jiacang\/jiacang\?fromP2=1/.test(wxCalls.redirect[0]), 'HD6 分流 redirectTo 家藏页', wxCalls.redirect);
  ok(!cp.data.draft, 'HD7 家记草稿不进代办表单', cp.data.draft);

  wxCalls.redirect.length = 0;
  p2State.stashed.length = 0;
  p2State.draft = {
    draft_id: 'dt1', raw_text: '待办：周六体检', target_table: 'tasks',
    parsed_json: { title: '体检', targetTable: 'tasks', dueText: '周六 09:00', rawText: '待办：周六体检' }
  };
  cp._loadP2Draft('dt1');
  await delay(60);
  ok(wxCalls.redirect.length === 0 && p2State.stashed.length === 0, 'HD8 待办草稿不跳转不进通道', { r: wxCalls.redirect, s: p2State.stashed });
  ok(!!cp.data.draft, 'HD9 待办草稿仍走 _applyDraft 填代办表单', !!cp.data.draft);

  // ---- HD10-HD14：jiacang 预填 ----
  let jiacangDef = null;
  global.Page = function (def) { jiacangDef = def; };
  require('./pages/jiacang/jiacang.js');
  global.Page = _Page;

  p2State.stashed.push({ title: '护照', category: '证件', location: '书房柜子', space: '', expireAt: '2027-05-01', note: '家记：护照 2027-05-01 到期', homeViewType: 'item', draftId: 'dh1', unionId: 'u9' });
  const jp = makePage(jiacangDef);
  jp.load = function () {};
  jp.onLoad({ fromP2: '1' });
  ok(jp.data.editorOpen === true && jp.data.formMode === 'item', 'HD10 预填打开编辑器并设 item 模式', { o: jp.data.editorOpen, m: jp.data.formMode });
  ok(jp.data.form.title === '护照' && jp.data.form.location === '书房柜子' && jp.data.form.expireAt === '2027-05-01' && jp.data.form.category === '证件' && String(jp.data.form.note || '').indexOf('护照') >= 0, 'HD11 表单字段按通道数据预填', jp.data.form);
  ok(jp.data.form.value === '' && jp.data.form.visibility === 'only_me', 'HD11b value 不跨页传递且默认仅自己可见', jp.data.form);
  ok(p2State.stashed.length === 0, 'HD12 通道一次性消费读后即清', p2State.stashed);
  ok(jp._p2DraftId === 'dh1' && jp._p2UnionId === 'u9', 'HD12b 草稿回写凭据就位', { d: jp._p2DraftId, u: jp._p2UnionId });

  p2State.stashed.push({ title: '宽带密码', category: '账号', location: '', space: '', expireAt: '', note: '信息：宽带密码', homeViewType: 'info', draftId: 'di1', unionId: 'u9' });
  const jp2 = makePage(jiacangDef);
  jp2.load = function () {};
  jp2.onLoad({ fromP2: '1' });
  ok(jp2.data.formMode === 'info', 'HD13 信息草稿切 info 模式', jp2.data.formMode);
  ok(jp2.data.isSensitiveCat === true && jp2.data.secretShared === false, 'HD14 敏感派生走 _applySecretPatch（账号敏感、默认不共享）', { s: jp2.data.isSensitiveCat, sh: jp2.data.secretShared });

  // ---- HD15：保存成功 confirmDraft 回写 ----
  const jp3 = makePage(jiacangDef);
  jp3.load = function () {};
  jp3.data.quotaApplicable = false;
  p2State.confirmed.length = 0;
  jp3._p2DraftId = 'dh1'; jp3._p2UnionId = 'u9';
  jp3._afterSave({ data: { id: 5 } }, { title: '护照', space: '书房', category: '证件', type: 'item', visibility: 'only_me' });
  ok(p2State.confirmed.length === 1 && p2State.confirmed[0].id === 'dh1' && jp3._p2DraftId === '', 'HD15 保存成功回写 chat_drafts 并清凭据', p2State.confirmed);

  // ---- HD16：无 fromP2 不误触发 ----
  const jp4 = makePage(jiacangDef);
  jp4.load = function () {};
  jp4.onLoad({});
  ok(jp4.data.editorOpen === false && !jp4._p2DraftId, 'HD16 无 fromP2 不打开编辑器不置凭据', jp4.data.editorOpen);

  console.log('\nP2-HOME-DRAFT 结果：' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) {
  console.error('测试执行异常：', e && e.stack || e);
  process.exit(1);
});
