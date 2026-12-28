// 家序 · 门面双轨回归测试
// 运行：node _test_facade.js
// 通过 require.cache 注入 cloud-store mock，避免加载真实云 SDK；
// local-store 真实加载（仅依赖 wx.getStorageSync 等），由内存 storage 驱动。

let mem = {};
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  reLaunch() { throw new Error('演示模式不应触发 reLaunch'); },
};

const path = require('path');
const cloudPath = path.resolve(__dirname, 'utils/cloud-store.js');
const cloudCalls = [];
const cloudMock = {
  createTaskStore() {
    return {
      list() { cloudCalls.push('cloud.list'); return Promise.resolve({ data: [{ id: 'c1', title: '云端事务' }], error: null }); },
      create() { cloudCalls.push('cloud.create'); return Promise.resolve({ data: { id: 'c1' }, error: null }); },
      update() { return Promise.resolve({ data: {}, error: null }); },
      remove() { return Promise.resolve({ data: {}, error: null }); },
      addLog() { return Promise.resolve({ data: {}, error: null }); },
    };
  },
  listMembers() { cloudCalls.push('cloud.listMembers'); return Promise.resolve([{ id: 'cm', name: '云端成员', isMe: true }]); },
  listMembersDetail() { cloudCalls.push('cloud.listMembersDetail'); return Promise.resolve({ data: [{ id: 'cm', name: '云端成员', isMe: true }], error: null }); },
  listMemory() { cloudCalls.push('cloud.listMemory'); return Promise.resolve([{ id: 'cmem', name: '云端记忆' }]); },
  findSimilar() { cloudCalls.push('cloud.findSimilar'); return Promise.resolve([]); },
  addMemory() { return Promise.resolve({ data: {}, error: null }); },
  getSession() { cloudCalls.push('cloud.getSession'); return Promise.resolve(null); },
  getFamilyContext() { return { familyId: 'f1', meName: '云端用户' }; },
  setFamilyContext() {},
  clearFamilyContext() {},
  createFamily() { return Promise.resolve({ data: {}, error: null }); },
  joinFamily() { return Promise.resolve({ data: {}, error: null }); },
  restoreFamily() { return Promise.resolve({ data: {}, error: null }); },
  regenerateInviteCode() { cloudCalls.push('cloud.regenerateInviteCode'); return Promise.resolve({ data: 'NEWCODE12', error: null }); },
  signOut() { cloudCalls.push('cloud.signOut'); return Promise.resolve({ data: null, error: null }); },
  guardError() { cloudCalls.push('cloud.guardError'); return true; },
  dueTextOf() { return ''; },
  nextDueAt() { return 0; },
  sortByDue(a) { return a; },
  groupByDue() { return []; },
};
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true, exports: cloudMock,
};

const store = require('./utils/store');
const config = require('./utils/config');

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name); }
}
function reset() { mem = {}; cloudCalls.length = 0; }
function isPromise(v) { return !!v && typeof v.then === 'function'; }

(async function () {
  // ---------- 正式模式：全部委托云端 ----------
  reset();
  config.DEMO_MODE_ENABLED = true;
  store.setMode('live');
  ok(!store.isDemoMode(), 'FAC-01 未设置模式时默认正式');
  let r = store.listMembers();
  ok(isPromise(r), 'FAC-02 正式 listMembers 返回 Promise');
  let list = await r;
  ok(list.length === 1 && list[0].name === '云端成员', 'FAC-03 正式成员来自云端');
  ok(cloudCalls.indexOf('cloud.listMembers') !== -1, 'FAC-04 云端确实被调用');
  let tr = await store.createTaskStore().list();
  ok(tr.data[0].title === '云端事务', 'FAC-05 正式 taskStore 委托云端');
  ok(store.guardError({ code: 'NO_SESSION' }) === true, 'FAC-06 正式 guardError 委托云端');

  // ---------- 演示模式：本地数据 + 身份 API 安全降级 ----------
  reset();
  store.setMode('demo');
  ok(store.isDemoMode(), 'FAC-07 演示模式生效');
  r = store.listMembers();
  ok(isPromise(r), 'FAC-08 演示 listMembers 返回 Promise（对齐云版契约）');
  list = await r;
  ok(list.length === 3, 'FAC-09 演示成员来自本地 seed');
  ok(cloudCalls.length === 0, 'FAC-10 演示模式不触碰云端');

  r = store.listMemory();
  ok(isPromise(r), 'FAC-11 演示 listMemory 返回 Promise');
  const memList = await r;
  ok(memList.length === 4 && memList.every(function (m) { return m.demo === true; }), 'FAC-12 演示记忆带 demo 标记');

  r = store.findSimilar('接朵朵放学', 0);
  ok(isPromise(r), 'FAC-13 演示 findSimilar 返回 Promise');
  ok((await r).length >= 1, 'FAC-14 演示 findSimilar 命中本地示例');

  ok(store.guardError({ code: 'NO_SESSION' }) === false, 'FAC-15 演示 guardError 恒 false（不跳登录页）');
  ok(cloudCalls.indexOf('cloud.guardError') === -1, 'FAC-16 演示 guardError 未委托云端');

  ok(isPromise(store.getSession()), 'FAC-17 演示 getSession 返回 Promise');
  ok((await store.getSession()) === null, 'FAC-18 演示 getSession 为 null');
  const ctx = store.getFamilyContext();
  ok(ctx && ctx.meName === '我' && !/朵朵|妈妈|爸爸|王阿姨/.test(JSON.stringify(ctx)), 'FAC-19 演示上下文中性、零人设');
  ok((await store.createFamily('x', 'ABC123')).error.code === 'DEMO_MODE', 'FAC-20 演示 createFamily 降级');
  ok((await store.joinFamily('ABC123', '我')).error.code === 'DEMO_MODE', 'FAC-21 演示 joinFamily 降级');
  ok((await store.restoreFamily()).error.code === 'DEMO_MODE', 'FAC-22 演示 restoreFamily 降级');
  ok((await store.addMemory('person', 'x', '')).error.code === 'DEMO_MODE', 'FAC-23 演示 addMemory 降级');

  // ---------- 双轨物理隔离 ----------
  reset();
  store.setMode('live');
  await store.createTaskStore().create({ title: '仅云端事项' });
  store.setMode('demo');
  await store.createTaskStore().create({ title: '演示事项' });
  ok((await store.findSimilar('仅云端事项', 0)).length === 0, 'FAC-24 演示查不到正式数据');
  ok(Object.prototype.hasOwnProperty.call(mem, 'demo_tasks_v1'), 'FAC-25 演示写入 demo key');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'jiashi_tasks_v1'), 'FAC-26 演示不写 live key');

  // ---------- 退出演示：清数据、回正式、引导卡不消耗 ----------
  reset();
  store.setMode('demo');
  store.seedDemo();
  store.markGuideDone();
  const wasDemo = store.isDemoMode();
  await store.signOut();
  ok(wasDemo === true, 'FAC-27 退出前为演示模式');
  ok(!store.isDemoMode(), 'FAC-28 signOut 后切回正式');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'demo_tasks_v1'), 'FAC-29 demo key 已清空');
  ok(store.guideState() === 'pending', 'FAC-30 退出后引导卡仍待命');
  ok(cloudCalls.indexOf('cloud.signOut') === -1, 'FAC-31 演示退出未调用云端 signOut');

  // ---------- 回退开关 ----------
  reset();
  store.setMode('demo');
  config.DEMO_MODE_ENABLED = false;
  ok(store.isDemoMode() === false, 'FAC-32 开关关闭后不再视为演示');
  r = store.listMembers();
  ok(isPromise(r) && (await r)[0].name === '云端成员', 'FAC-33 开关关闭后全部委托云端');
  config.DEMO_MODE_ENABLED = true;

  // ---------- 纯工具与状态 API 由门面完整暴露 ----------
  reset();
  ok(typeof store.dueTextOf === 'function' && typeof store.sortByDue === 'function' &&
     typeof store.groupByDue === 'function' && typeof store.nextDueAt === 'function', 'FAC-34 四个纯工具恒可用');
  ok(store.dueTextOf({ dueAt: new Date(2026, 0, 9).getTime() }) === '1月9日', 'FAC-35 dueTextOf 结果正确');
  ok(typeof store.migrationV2 === 'function' && typeof store.applyMigration === 'function', 'FAC-36 迁移 API 已暴露');
  ok(typeof store.markGuideDone === 'function' && typeof store.isOnboarded === 'function', 'FAC-37 引导/首启 API 已暴露');
  ok(typeof store.resetAll === 'function' && typeof store.clearDemo === 'function', 'FAC-38 清空/退出 API 已暴露');

  // ---------- listMembersDetail：空态与失败态可区分（家庭页专用） ----------
  reset();
  store.setMode('live');
  const detailRes = store.listMembersDetail();
  ok(isPromise(detailRes), 'FAC-39 正式 listMembersDetail 返回 Promise');
  const detail = await detailRes;
  ok(detail && Array.isArray(detail.data) && detail.data[0].name === '云端成员' && detail.error === null,
     'FAC-40 正式 listMembersDetail 透传云端 {data, error}');
  store.setMode('demo');
  const demoDetail = await store.listMembersDetail();
  ok(demoDetail && Array.isArray(demoDetail.data) && demoDetail.error === null, 'FAC-41 演示 listMembersDetail 返回 {data, error:null}');

  // ---------- regenerateInviteCode：重置邀请码门面透传 ----------
  reset();
  store.setMode('live');
  const regRes = store.regenerateInviteCode();
  ok(isPromise(regRes), 'FAC-42 正式 regenerateInviteCode 返回 Promise');
  const reg = await regRes;
  ok(reg && reg.data === 'NEWCODE12' && reg.error === null, 'FAC-43 正式 regenerate 透传云端新码');
  store.setMode('demo');
  const demoReg = await store.regenerateInviteCode();
  ok(demoReg && demoReg.error && demoReg.error.code === 'DEMO_MODE', 'FAC-44 演示 regenerate 降级拒绝');

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail) process.exitCode = 1;
})().catch(function (e) {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
