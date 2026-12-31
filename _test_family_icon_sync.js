// 家序 · family-keys / cloud-store / store 徽章字段同步专项（纯内存桩，不触网）
// 覆盖：白名单守卫、原子双键、空串复位、建家/加入/恢复/切家/回查/改名/独立 RPC、epoch 竞态。
// 运行：node _test_family_icon_sync.js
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
  const p = Promise.resolve().then(function () { return produce(params); });
  return { then: function (fn, rej) { return p.then(fn, rej); }, catch: function (fn) { return p.catch(fn); } };
}
inject('cloud', {
  cloud: {
    database: { from: fakeQuery, rpc: fakeRpc },
    auth: { getSession: () => Promise.resolve({ data: { user: { id: 'u1', name: '测试用户' } } }) },
  },
});
inject('avatar', {});
inject('avatar-cache', { resolve: () => Promise.resolve({}) });
inject('remind', {});
inject('local-store', {
  isDemoMode: () => false,
  dueTextOf: () => '', nextDueAt: () => '', sortByDue: (x) => x, groupByDue: () => [],
});

const fkeys = require('./utils/family-keys');
const store = require('./utils/cloud-store');
const facade = require('./utils/store');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async function () {
  // 1. family-keys 双键与白名单守卫
  const e1 = fkeys.listEntry({ familyId: 10, familyName: '我们的家', familyIcon: '🌸' });
  const e2 = fkeys.listEntry({ familyId: 11, familyName: '爸妈的家', family_icon: '🩺' });
  ok('FIS-01 listEntry 含 familyIcon 并过滤非法徽章',
    e1.familyIcon === '🌸' && e2.familyIcon === '' &&
    Object.prototype.hasOwnProperty.call(e1, 'familyIcon'), e2);

  fkeys.clearAll();
  const ep = fkeys.commitFamily({ familyId: 1, familyName: '我们的家', familyIcon: '🌸', meId: 'u1' }, { role: '管理员' });
  ok('FIS-02 commitFamily 原子写 ctx + 列表徽章并 bump epoch',
    fkeys.readCtx().familyIcon === '🌸' && fkeys.readList()[0].familyIcon === '🌸' && ep > 0);

  fkeys.updateCurrent(Object.assign({}, fkeys.readCtx(), { familyIcon: '' }));
  ok('FIS-03 updateCurrent 支持空串复位为色块（不以 truthy 误判）',
    fkeys.readCtx().familyIcon === '' && fkeys.readList()[0].familyIcon === '');

  fkeys.updateListEntry(1, { familyIcon: '🏠' });
  ok('FIS-04 updateListEntry 回写指定家庭徽章',
    fkeys.readList()[0].familyIcon === '🏠' && fkeys.readCtx().familyIcon === '');

  // 2. createFamily
  fkeys.clearAll();
  rpcCalls.length = 0;
  rpcResults.create_family = () => ({ data: 101, error: null });
  rpcResults.set_family_icon = (p) => ({ data: p.p_icon, error: null });
  const badIcon = await store.createFamily('新家', 'ABC234', '我', '🩺');
  ok('FIS-05 createFamily 非法徽章前置拒绝且不调云端 RPC',
    badIcon.error && badIcon.error.code === 'INVALID_ICON' && rpcCalls.length === 0, rpcCalls);

  const created = await store.createFamily('新家', 'ABC234', '我', '🌸');
  ok('FIS-06 createFamily 落库徽章并同步 ctx/列表',
    !created.error && created.data.familyIcon === '🌸' &&
    fkeys.readCtx().familyIcon === '🌸' && fkeys.readList()[0].familyIcon === '🌸' &&
    rpcCalls.some((c) => c[0] === 'set_family_icon' && c[1].p_family_id === 101 && c[1].p_icon === '🌸'), created);

  // 3. joinFamily
  fkeys.clearAll();
  dbResults.families = () => ({ data: [{ id: 202, invite_code: 'XYZ789', name: '爸妈的家', family_icon: '🏠' }], error: null });
  dbResults.family_members = () => ({ data: [{ family_id: 202, owner_id: 'u1', display_name: '我', role: 'member' }], error: null });
  rpcResults.join_family = () => ({ data: 202, error: null });
  const joined = await store.joinFamily('XYZ789', '我');
  ok('FIS-07 joinFamily 读取 family_icon 并同步 ctx/列表',
    joined.data && joined.data.familyIcon === '🏠' && fkeys.readCtx().familyIcon === '🏠', joined);

  // 4. restoreFamily
  fkeys.clearAll();
  dbResults.family_members = () => ({ data: [{ family_id: 202, owner_id: 'u1', display_name: '我', role: 'member' }], error: null });
  dbResults.families = () => ({ data: [{ id: 202, invite_code: 'XYZ789', name: '爸妈的家', family_icon: '🏠' }], error: null });
  const restored = await store.restoreFamily();
  ok('FIS-08 restoreFamily 从云端恢复徽章到 ctx 与列表',
    restored.data && restored.data.familyIcon === '🏠' && restored.families[0].familyIcon === '🏠', restored);

  // 5. 切家后后台回查：他机清空→本地复位；epoch 变化→丢弃
  fkeys.updateListEntry(202, { familyIcon: '🏠' });
  fkeys.updateCurrent(Object.assign({}, fkeys.readCtx(), { familyIcon: '🏠' }));
  dbResults.families = () => ({ data: [{ id: 202, name: '爸妈的家', invite_code: 'XYZ789', family_icon: null }], error: null });
  await store.switchFamily(202);
  await wait(30);
  ok('FIS-09 他机取消徽章后切家回查复位为空串（色块兜底）',
    fkeys.readCtx().familyIcon === '' && fkeys.readList()[0].familyIcon === '');

  fkeys.updateListEntry(202, { familyIcon: '🌸' });
  await store.switchFamily(202);
  dbResults.families = () => {
    fkeys.bumpEpoch(); // 模拟回查在途期间再次切家
    return { data: [{ id: 202, name: '爸妈的家', invite_code: 'XYZ789', family_icon: '🏠' }], error: null };
  };
  await store.switchFamily(202);
  await wait(30);
  ok('FIS-10 后台回查遇切家 epoch 变化丢弃旧回包',
    fkeys.readCtx().familyIcon === '🌸');

  // 6. switchFamily 各家徽章不串
  fkeys.clearAll();
  fkeys.writeList([
    fkeys.listEntry({ familyId: 1, familyName: '小家', familyIcon: '🌸', meId: 'u1', role: '管理员' }),
    fkeys.listEntry({ familyId: 2, familyName: '爸妈家', familyIcon: '🏠', meId: 'u1', role: '成员' }),
  ]);
  dbResults.family_members = () => ({ data: [], error: null });
  dbResults.families = () => ({ data: [], error: null });
  const sw1 = await store.switchFamily(1);
  const sw2 = await store.switchFamily(2);
  ok('FIS-11 switchFamily 按家带出独立徽章不串家',
    sw1.data.familyIcon === '🌸' && sw2.data.familyIcon === '🏠');

  // 7. renameFamily 可选徽章参数
  rpcCalls.length = 0;
  rpcResults.rename_family = () => ({ data: '小家新名', error: null });
  const rn1 = await store.renameFamily('小家新名');
  ok('FIS-12 renameFamily 不传徽章时保持原徽章且不调 set_family_icon',
    rn1.data.familyName === '小家新名' && fkeys.readCtx().familyIcon === '🏠' &&
    !rpcCalls.some((c) => c[0] === 'set_family_icon'), rn1);

  const rnBad = await store.renameFamily('小家新名', '🩺');
  ok('FIS-13 renameFamily 非法徽章前置拒绝', rnBad.error && rnBad.error.code === 'INVALID_ICON');

  const rn2 = await store.renameFamily('小家新名', '🌸');
  ok('FIS-14 renameFamily 同步改名 + 徽章落库与 ctx/列表',
    rn2.data.familyIcon === '🌸' && fkeys.readCtx().familyIcon === '🌸' &&
    fkeys.readList().filter((x) => String(x.familyId) === '2')[0].familyIcon === '🌸' &&
    rpcCalls.some((c) => c[0] === 'set_family_icon' && c[1].p_icon === '🌸'), rn2);

  const rn3 = await store.renameFamily('小家新名', '');
  ok('FIS-15 renameFamily 传空串复位色块',
    rn3.data.familyIcon === '' && fkeys.readCtx().familyIcon === '' &&
    rpcCalls.some((c) => c[0] === 'set_family_icon' && c[1].p_icon === ''), rn3);

  // 8. 独立 setFamilyIcon 与 epoch 竞态
  const sBad = await store.setFamilyIcon('🩺');
  ok('FIS-16 setFamilyIcon 非法徽章拒绝', sBad.error && sBad.error.code === 'INVALID_ICON');
  const sOk = await store.setFamilyIcon('🎉');
  ok('FIS-17 setFamilyIcon 合法徽章落库并同步双键',
    sOk.data.familyIcon === '🎉' && fkeys.readCtx().familyIcon === '🎉' &&
    fkeys.readList().filter((x) => String(x.familyId) === '2')[0].familyIcon === '🎉');

  const epBefore = fkeys.currentEpoch();
  rpcResults.set_family_icon = (p) => {
    fkeys.bumpEpoch(); // 模拟请求在途期间切家
    return { data: p.p_icon, error: null };
  };
  const stale = await store.setFamilyIcon('🐶');
  ok('FIS-18 setFamilyIcon 在途切家 epoch 变化丢弃回包',
    stale.stale === true && fkeys.readCtx().familyIcon === '🎉');

  // 9. 门面契约
  const facadeSrc = fs.readFileSync(path.join(__dirname, 'utils', 'store.js'), 'utf8');
  ok('FIS-19 store 门面转发 setFamilyIcon 且演示模式拒绝',
    typeof facade.setFamilyIcon === 'function' &&
    /function setFamilyIcon\(icon\) \{\s*return isDemo\(\) \? demoReject\(\) : cloudStore\.setFamilyIcon\(icon\);/.test(facadeSrc));

  console.log('\n=== FIS 合计 ' + pass + ' PASS / ' + fail + ' FAIL ===');
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
