// 家序 · 阶段 0 多家庭切换定向回归（纯内存桩，不触网）
// 运行：node _test_multi_family.js
const fs = require('fs');
const path = require('path');

const mem = {};
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast() {}, showModal() {}, reLaunch() {}, login() {}, setClipboardData() {},
};

function inject(name, mock) {
  const p = path.resolve(__dirname, 'utils', name + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
const dbResults = {};
function fakeQuery(table) {
  const q = {};
  ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'delete'].forEach(function (m) {
    q[m] = function () { return q; };
  });
  q.then = function (fn, rej) {
    const produce = dbResults[table] || function () { return { data: [], error: null }; };
    return Promise.resolve().then(produce).then(fn, rej);
  };
  q.catch = function (fn) { return q.then().catch(fn); };
  return q;
}
const rpcResults = {};
const rpcCalls = [];
function fakeRpc(name, params) {
  rpcCalls.push([name, params]);
  const produce = rpcResults[name] || function () { return { data: null, error: null }; };
  const p = Promise.resolve().then(produce);
  return { then: function (fn, rej) { return p.then(fn, rej); }, catch: function (fn) { return p.catch(fn); } };
}
inject('cloud', {
  cloud: {
    database: { from: fakeQuery, rpc: fakeRpc },
    auth: { getSession: () => Promise.resolve({ data: { user: { id: 'u1', name: '微信昵称' } } }) },
  },
});
inject('avatar', {});
inject('avatar-cache', { resolve: () => Promise.resolve({}) });
inject('remind', {});

const fkeys = require('./utils/family-keys');
const cloudStore = require('./utils/cloud-store');
const homeStore = require('./utils/home-store');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
const KEY = fkeys.FAMILY_KEY;
const LIST = fkeys.FAMILY_LIST_KEY;
const EPOCH = fkeys.FAMILY_EPOCH_KEY;
const read = (f, p) => fs.readFileSync(path.resolve(__dirname, p), 'utf8');

(async function () {
  // ---------- 1. 原子写与 epoch ----------
  mem[KEY] = ''; mem[LIST] = ''; mem[EPOCH] = '';
  const e0 = fkeys.currentEpoch();
  fkeys.commitFamily({ familyId: 1, familyName: '小家', meName: '我', inviteCode: 'A1' }, { role: '管理员', memberCount: 2 });
  ok('MF-01 原子写 FAMILY_KEY + FAMILY_LIST_KEY', mem[KEY].familyId === 1 && mem[LIST].length === 1 && mem[LIST][0].meName === '我');
  ok('MF-02 切家 bump epoch', fkeys.currentEpoch() === e0 + 1);
  fkeys.writePending(1, ['妈妈']);
  fkeys.writePending(2, ['爷爷']);
  ok('MF-03 待邀请名单按 familyId 分键', fkeys.readPending(1)[0] === '妈妈' && fkeys.readPending(2)[0] === '爷爷');
  fkeys.clearAll();

  // ---------- 2. restoreFamily：三家全量 + 强制选家 ----------
  dbResults.family_members = () => ({ data: [
    { family_id: 1, owner_id: 'u1', display_name: '妈妈', role: 'admin' },
    { family_id: 1, owner_id: 'guest_1', display_name: '宝宝', role: 'member' },
    { family_id: 2, owner_id: 'u1', display_name: '女儿', role: 'member' },
    { family_id: 3, owner_id: 'u1', display_name: '儿媳', role: 'admin' },
  ], error: null });
  dbResults.families = () => ({ data: [
    { id: 1, name: '我们的小家', invite_code: 'CODE0001' },
    { id: 2, name: '爸妈的家', invite_code: 'CODE0002' },
    { id: 3, name: '公婆的家', invite_code: 'CODE0003' },
  ], error: null });
  const rr = await cloudStore.restoreFamily();
  ok('MF-04 三家全量恢复且不静默写当前家', rr.error && rr.error.code === 'NEED_FAMILY_SELECT' && !mem[KEY] && rr.families.length === 3, JSON.stringify({ err: rr.error, ctx: mem[KEY], n: rr.families && rr.families.length }));
  ok('MF-05 每家称呼/角色/成员数独立', rr.families[0].meName === '妈妈' && rr.families[1].meName === '女儿' && rr.families[2].meName === '儿媳' && rr.families[0].memberCount === 2, JSON.stringify(rr.families));

  // ---------- 3. switchFamily：回填本家称呼/邀请码 + epoch ----------
  const e1 = fkeys.currentEpoch();
  const sw = await cloudStore.switchFamily(2);
  const ctx = mem[KEY];
  ok('MF-06 切到 B 家回填 display_name 与邀请码', !sw.error && ctx.familyId === 2 && ctx.meName === '女儿' && ctx.inviteCode === 'CODE0002', JSON.stringify(ctx));
  ok('MF-07 切家 bump epoch 且列表原子同步', fkeys.currentEpoch() === e1 + 1 && mem[LIST].length === 3 && mem[LIST][0].familyId === 2);
  const sw2 = await cloudStore.switchFamily(3);
  ok('MF-08 切到 C 家称呼变「儿媳」', !sw2.error && mem[KEY].meName === '儿媳' && mem[KEY].familyId === 3);

  // ---------- 4. RPC 参数化 ----------
  rpcCalls.length = 0;
  rpcResults.regenerate_invite_code = () => ({ data: 'NEWCODE99', error: null });
  await cloudStore.regenerateInviteCode();
  ok('MF-09 重置邀请码带 p_family_id（当前家 3）', rpcCalls.some(c => c[0] === 'regenerate_invite_code' && String(c[1].p_family_id) === '3'), JSON.stringify(rpcCalls));
  ok('MF-10 新码只写回当前家上下文与列表', mem[KEY].inviteCode === 'NEWCODE99' && mem[LIST].filter(x => x.familyId === 3)[0].inviteCode === 'NEWCODE99');
  rpcCalls.length = 0;
  rpcResults.rename_family = () => ({ data: '新家名', error: null });
  await cloudStore.renameFamily('  新家名  ');
  ok('MF-11 rename_family 带 p_family_id 与 trim', rpcCalls.some(c => c[0] === 'rename_family' && String(c[1].p_family_id) === '3' && c[1].p_new_name === '新家名'), JSON.stringify(rpcCalls));
  const badName = await cloudStore.renameFamily('这是一个超过二十个字的超长家庭名称测试内容');
  ok('MF-12 家庭名 >20 字拒绝', badName.error && badName.error.code === 'INVALID_NAME');

  // ---------- 5. createFamily / joinFamily 追加并切换 ----------
  rpcCalls.length = 0;
  rpcResults.create_family = () => ({ data: 4, error: null });
  rpcResults.join_family = () => ({ data: 2, error: null });
  const cr = await cloudStore.createFamily('第四个家', 'CODE0004', '爸爸');
  ok('MF-13 建新家追加不丢旧家', !cr.error && mem[LIST].length === 4 && mem[KEY].familyId === 4);
  const jn = await cloudStore.joinFamily('CODE0002', '女儿');
  ok('MF-14 邀请码加入已有家切换且回填本家称呼', !jn.error && mem[KEY].familyId === 2 && mem[KEY].meName === '女儿' && mem[LIST].length === 4, JSON.stringify(mem[KEY]));

  // ---------- 6. home-store list({familyId}) 当前家视图 ----------
  dbResults.home_items = () => ({ data: [
    { id: 'p1', title: '护照', visibility: 'only_me', family_id: null, owner_id: 'u1', created_at: '2026-12-29T10:00:00Z' },
    { id: 's1', title: '遥控器', visibility: 'family', family_id: 2, owner_id: 'u1', created_at: '2026-12-29T10:00:00Z' },
    { id: 's2', title: '备用钥匙', visibility: 'family', family_id: 3, owner_id: 'u1', created_at: '2026-12-29T10:00:00Z' },
  ], error: null });
  const hs = homeStore.createStore();
  const list2 = await hs.list({ familyId: 2 });
  const listAll = await hs.list();
  ok('MF-15 当前家视图=当前家共享+本人私密', list2.data.length === 2 && list2.data.map(x => x.id).sort().join(',') === 'p1,s1', JSON.stringify(list2.data.map(x => x.id)));
  ok('MF-16 无参 list 仍返回 RLS 全量可见集（阶段 1 基线）', listAll.data.length === 3);
  ok('MF-17 本人私密行 familyId 恒 null（不随家切换）', list2.data.filter(x => x.id === 'p1')[0].familyId === null);

  // ---------- 7. 静态约束：联动 / 小标 / 说明条 / 切换器文案 / 镜像护栏 ----------
  const jiacangJs = read('', 'pages/jiacang/jiacang.js');
  const jiacangWxml = read('', 'pages/jiacang/jiacang.wxml');
  const indexJs = read('', 'pages/index/index.js');
  const familyJs = read('', 'pages/family/family.js');
  const familyWxml = read('', 'pages/family/family.wxml');
  const setupJs = read('', 'pages/setup/setup.js');
  const setupWxml = read('', 'pages/setup/setup.wxml');
  const joinJs = read('', 'pages/join/join.js');
  const chatSync = read('', 'utils/chat-sync.js');
  ok('MF-18 4 处联动：jiacang/index/family 均传 familyId',
     jiacangJs.indexOf('list({ familyId: ctx.familyId })') !== -1 &&
     indexJs.indexOf('hs.list({ familyId: ctx.familyId })') !== -1 &&
     familyJs.indexOf('hs.list({ familyId: ctx.familyId })') !== -1);
  ok('MF-19 「🔒 仅自己」短标与可关闭说明条', jiacangJs.indexOf("only_me: '🔒 仅自己'") !== -1 && jiacangWxml.indexOf('dismissPrivateNotice') !== -1 && jiacangWxml.indexOf('private-notice') !== -1);
  ok('MF-20 切换器与选家页文案同步（私密不随家切换）',
     familyWxml.indexOf('不随家庭切换，在各家都能查到') !== -1 && setupWxml.indexOf('不随家庭切换，在各家都能查到') !== -1);
  ok('MF-21 create/join 追加并切换确认 + 待邀请按 familyId 分键',
     setupJs.indexOf('_confirmAddFamily') !== -1 && setupJs.indexOf('savePendingInvites(r.data.familyId, names)') !== -1);
  ok('MF-22 join 页解除 otherFamily 拦截', joinJs.indexOf("'otherFamily'") === -1 && joinJs.indexOf('addingAnother') !== -1);
  ok('MF-23 chat-sync 主家庭与跨家记录护栏', chatSync.indexOf('non-primary family skipped') !== -1 && chatSync.indexOf('cross-family record skipped') !== -1);
  ok('MF-24 切家 epoch 竞态丢弃旧回调', familyJs.indexOf('store.getFamilyEpoch() !== self._epoch') !== -1 && jiacangJs.indexOf('self._epoch !== epoch') !== -1);
  ok('MF-25 云端迁移脚本含 p_family_id 与 DROP 无参重载',
     read('', 'scripts/migrate_multi_family_rpc.sql').indexOf('DROP FUNCTION IF EXISTS public.regenerate_invite_code()') !== -1);

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail) process.exitCode = 1;
})().catch(function (e) {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
