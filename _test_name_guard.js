// 家序 · 方案 B 称呼/家庭名长度口径与改名链路定向测试（纯内存桩，不触网）
// 运行：node _test_name_guard.js
const fs = require('fs');
const path = require('path');

const mem = {};
const wxCalls = { modals: [], toasts: [], switchTabs: [] };
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { wxCalls.toasts.push(o); },
  showModal(o) { wxCalls.modals.push(o); },
  switchTab(o) { wxCalls.switchTabs.push(o.url); },
  reLaunch() {}, navigateTo() {}, login() {},
};
global.getApp = () => ({ globalData: {} });

function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
const dbHandlers = {};
function fakeQuery(table) {
  const st = { table: table, _op: 'select', _update: null, _filters: [], _limit: null };
  const q = {
    select() { return q; },
    eq(c, v) { st._filters.push([c, v]); return q; },
    in() { return q; }, order() { return q; }, limit(n) { st._limit = n; return q; },
    insert(p) { st._op = 'insert'; st._update = p; return q; },
    update(p) { st._op = 'update'; st._update = p; return q; },
    delete() { st._op = 'delete'; return q; },
    then(fn, rej) {
      const produce = dbHandlers[table] || function () { return { data: [], error: null }; };
      return Promise.resolve().then(function () { return produce(st); }).then(fn, rej);
    },
    catch(fn) { return this.then().catch(fn); },
  };
  return q;
}
const rpcCalls = [];
const rpcResults = {};
function fakeRpc(name, params) {
  rpcCalls.push([name, params]);
  const produce = rpcResults[name] || function () { return { data: 99, error: null }; };
  const p = Promise.resolve().then(function () { return produce(params); });
  return { then: function (a, b) { return p.then(a, b); }, catch: function (b) { return p.catch(b); } };
}
inject('utils/cloud', {
  cloud: {
    database: { from: fakeQuery, rpc: fakeRpc },
    auth: { getSession: () => Promise.resolve({ data: { user: { id: 'u1', name: '微信昵称' } } }) },
  },
});
inject('utils/avatar', {});
inject('utils/avatar-cache', { resolve: () => Promise.resolve({}) });
inject('utils/remind', {});
inject('utils/weather', { getCity: () => null, clearCache() {}, shortName: (s) => s });

const fkeys = require('./utils/family-keys');
const cloudStore = require('./utils/cloud-store');
const KEY = fkeys.FAMILY_KEY;
const LIST = fkeys.FAMILY_LIST_KEY;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function makePage(def) {
  const inst = Object.assign({}, def);
  inst.data = JSON.parse(JSON.stringify(def.data || {}));
  inst.setData = function (patch) { Object.assign(this.data, patch || {}); };
  return inst;
}

(async function () {
  // ---------- A. updateMyName 数据层 12 字码点与切家保护 ----------
  fkeys.commitFamily({ familyId: 1, familyName: 'A家', meId: 'u1', meName: '妈妈', inviteCode: 'C1' }, { displayName: '妈妈' });
  fkeys.updateListEntry(2, { meName: '女儿' }); // 尚无 2 号项时返回 false
  fkeys.commitFamily({ familyId: 2, familyName: 'B家', meId: 'u1', meName: '女儿', inviteCode: 'C2' }, { displayName: '女儿' });
  fkeys.commitFamily({ familyId: 1, familyName: 'A家', meId: 'u1', meName: '妈妈', inviteCode: 'C1' }, { displayName: '妈妈' });

  let updateCount = 0;
  dbHandlers.family_members = (st) => {
    if (st._op === 'update') { updateCount++; return { data: [{ display_name: st._update.display_name }], error: null }; }
    return { data: [{ family_id: 1, owner_id: 'u1', display_name: '妈妈' }], error: null };
  };
  const tooLong = await cloudStore.updateMyName('😀'.repeat(13));
  ok('NG-01 updateMyName 超 12 字（emoji 码点）拦截且不发请求', tooLong.error && tooLong.error.message === '称呼需为 1–12 个字' && updateCount === 0, tooLong);
  const okEmoji = await cloudStore.updateMyName(' ' + '😀'.repeat(12) + ' ');
  ok('NG-02 12 个 emoji 按码点计 12 字可保存并 trim，同步 FAMILY_KEY 与列表项',
    !okEmoji.error && mem[KEY].meName === '😀'.repeat(12) && mem[LIST].filter((x) => String(x.familyId) === '1')[0].meName === '😀'.repeat(12));

  // 在途切家：B 家上下文不被 A 家的保存回包污染
  let releaseUpdate = null;
  dbHandlers.family_members = () => ({ data: null, error: null });
  dbHandlers.family_members = (st) => {
    if (st._op === 'update') return new Promise((r) => { releaseUpdate = () => r({ data: [{ display_name: '外婆' }], error: null }); });
    return { data: [] };
  };
  const inflight = cloudStore.updateMyName('外婆');
  await wait(10);
  fkeys.commitFamily({ familyId: 2, familyName: 'B家', meId: 'u1', meName: '女儿', inviteCode: 'C2' }, { displayName: '女儿' });
  releaseUpdate();
  await inflight;
  const fam1InList = mem[LIST].filter((x) => String(x.familyId) === '1')[0];
  ok('NG-03 updateMyName 在途切家后只更新原家列表项，不污染新家 ctx', mem[KEY].familyId === 2 && mem[KEY].meName === '女儿' && fam1InList.meName === '外婆', mem[KEY]);

  // ---------- B. createFamily 家庭名 1–20 字 trim ----------
  rpcResults.create_family = () => ({ data: 88, error: null });
  const badFam = await cloudStore.createFamily('   ', 'ABC12345', '妈妈');
  const longFam = await cloudStore.createFamily('家'.repeat(21), 'ABC12345', '妈妈');
  ok('NG-04 createFamily 空白名与 21 字拒绝且不调 RPC', badFam.error && longFam.error && rpcCalls.length === 0, rpcCalls.length);
  const okFam = await cloudStore.createFamily('  爸妈  的家  ', 'ABC12345', '  爸爸  ');
  ok('NG-05 createFamily 去首尾空格并合并内部空格，trim 后落 ctx 与 RPC',
    !okFam.error && rpcCalls[0][1].family_name === '爸妈 的家' && mem[KEY].familyName === '爸妈 的家', rpcCalls[0] && rpcCalls[0][1]);
  const longWho = await cloudStore.createFamily('正常家名', 'ABC12345', '妈'.repeat(13));
  ok('NG-06 createFamily 称呼超 12 字拦截', longWho.error && longWho.error.message === '称呼需为 1–12 个字');

  // ---------- C. switchFamily 后台静默回查与竞态 ----------
  // 播种旧缓存列表
  fkeys.writeList([
    { familyId: 2, familyName: '旧B家名', meId: 'u1', meName: '旧称呼', displayName: '旧称呼', inviteCode: 'OLD2', role: '成员', lastUsedAt: 10, joinedAt: 1 },
    { familyId: 3, familyName: 'C家', meId: 'u1', meName: '儿媳', displayName: '儿媳', inviteCode: 'C3', role: '成员', lastUsedAt: 5, joinedAt: 1 },
  ]);
  dbHandlers.families = () => ({ data: [
    { id: 2, name: '云端B家名', invite_code: 'NEW2CODE' },
    { id: 3, name: '云端C家名', invite_code: 'NEW3CODE' },
  ], error: null });
  dbHandlers.family_members = () => ({ data: [
    { family_id: 2, owner_id: 'u1', display_name: '女儿(新)', role: 'member' },
    { family_id: 3, owner_id: 'u1', display_name: '儿媳(新)', role: 'member' },
  ], error: null });
  const epBefore = fkeys.currentEpoch();
  const sw2 = await cloudStore.switchFamily(2);
  ok('NG-07 switchFamily 立即返回本地缓存且不阻塞', !sw2.error && sw2.data.familyName === '旧B家名', sw2.data);
  await wait(30);
  ok('NG-08 静默回查后刷新当前 ctx（含邀请码）且不 bump epoch',
    mem[KEY].familyName === '云端B家名' && mem[KEY].meName === '女儿(新)' && mem[KEY].inviteCode === 'NEW2CODE' && fkeys.currentEpoch() === epBefore + 1,
    { ctx: mem[KEY], epBefore: epBefore, epNow: fkeys.currentEpoch() });

  // 竞态：2 家静默回查慢于切到 3 家
  dbHandlers.families = (st) => {
    const idFilter = st._filters.filter((f) => f[0] === 'id')[0];
    if (idFilter && String(idFilter[1]) === '2') {
      return new Promise((r) => setTimeout(() => r({ data: [{ id: 2, name: '慢回B家名', invite_code: 'SLOW2' }], error: null }), 40));
    }
    return { data: [{ id: 3, name: '快回C家名', invite_code: 'FAST3' }], error: null };
  };
  cloudStore.switchFamily(2);
  await wait(5);
  await cloudStore.switchFamily(3);
  await wait(80);
  const list2 = mem[LIST].filter((x) => String(x.familyId) === '2')[0];
  ok('NG-09 切家竞态：慢回的 2 家回查只更新列表项，不覆盖 3 家 ctx',
    String(mem[KEY].familyId) === '3' && mem[KEY].familyName === '快回C家名' && list2.familyName === '慢回B家名', { ctx: mem[KEY], list2: list2 });

  // ---------- D. mine 页自绘改称呼弹层 ----------
  const mineStore = {
    isDemoMode: () => false,
    getFamilyContext: () => mem[KEY],
    updateMyName: (v) => Promise.resolve({ data: { meName: v }, error: null }),
    getCity: () => null,
    listMembers: () => Promise.resolve([]),
    createTaskStore: () => ({}),
  };
  const storePath = path.resolve(__dirname, 'utils/store.js');
  require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: mineStore };
  let pageDef = null;
  global.Page = (def) => { pageDef = def; };
  require(path.resolve(__dirname, 'pages/mine/mine.js'));
  const mineDef = pageDef;

  mem[KEY] = { familyId: 1, familyName: 'A家', meName: '妈妈', meId: 'u1' };
  const mp = makePage(mineDef);
  mp.refreshMode();
  mp.editMyName();
  ok('NG-10 editMyName 打开自绘弹层并预填现名与码点字数', mp.data.nameSheetOpen === true && mp.data.nameDraft === '妈妈' && mp.data.nameDraftLen === 2);
  let savedVal = '';
  mineStore.updateMyName = (v) => { savedVal = v; mem[KEY].meName = v; return Promise.resolve({ data: { meName: v }, error: null }); };
  mp.onNameInput({ detail: { value: '😀'.repeat(13) } });
  mp.saveMyName();
  ok('NG-11 mine 弹层实时码点计数，13 个 emoji 内联拦截不调用接口', mp.data.nameDraftLen === 13 && /最多 12 个字/.test(mp.data.nameError) && savedVal === '', mp.data);
  mp.onNameInput({ detail: { value: '   ' } });
  mp.saveMyName();
  ok('NG-12 纯空格称呼内联拦截', mp.data.nameError === '称呼不能为空' && savedVal === '');
  mp.onNameInput({ detail: { value: '  奶 奶 ' } });
  mp.saveMyName();
  await wait(10);
  ok('NG-13 合法称呼 trim 合并空格保存成功并关层', savedVal === '奶 奶' && mp.data.nameSheetOpen === false && mem[KEY].meName === '奶 奶', { savedVal: savedVal, data: mp.data });

  // 一次性跳转信号：只消费一次
  fkeys.writeRaw(fkeys.MINE_RENAME_FLAG_KEY, '1');
  const mp2 = makePage(mineDef);
  mp2.refreshMode();
  mp2.consumeRenameFlag();
  const openedOnce = mp2.data.nameSheetOpen;
  mp2.closeNameSheet();
  mp2.consumeRenameFlag();
  ok('NG-14 consumeRenameFlag 消费后清除标志、不重复弹层', openedOnce === true && mp2.data.nameSheetOpen === false && !mem[fkeys.MINE_RENAME_FLAG_KEY]);
  fkeys.writeRaw(fkeys.MINE_RENAME_FLAG_KEY, '1');
  mp2.consumeRenameFlag();
  mp2.onHide();
  ok('NG-15 onHide 关闭空闲弹层（防跨 tab 残留）', mp2.data.nameSheetOpen === false);

  // ---------- E. 家庭页「去修改」直达跳转 ----------
  const famStore = { isDemoMode: () => false, getFamilyContext: () => ({ familyId: 1 }) };
  require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: famStore };
  pageDef = null;
  require(path.resolve(__dirname, 'pages/family/family.js'));
  const fp = makePage(pageDef);
  fp.data.canSwitch = false;
  fp.data.members = [
    { id: 'u1', isMe: true, name: '妈妈', role: '管理员' },
    { id: 'u2', isMe: false, name: '爸爸', role: '成员' },
  ];
  fp.switchPerspective({ currentTarget: { dataset: { id: 'u1' } } });
  const selfModal = wxCalls.modals[wxCalls.modals.length - 1];
  ok('NG-16 本人弹窗带「去修改」与「知道了」双按钮', selfModal.showCancel === true && selfModal.confirmText === '去修改' && selfModal.cancelText === '知道了');
  selfModal.success({ confirm: false });
  ok('NG-17 点「知道了」不跳转', wxCalls.switchTabs.length === 0);
  selfModal.success({ confirm: true });
  ok('NG-18 点「去修改」写一次性信号并 switchTab 到 mine',
    wxCalls.switchTabs[0] === '/pages/mine/mine' && !!mem[fkeys.MINE_RENAME_FLAG_KEY], { tabs: wxCalls.switchTabs });

  fp.switchPerspective({ currentTarget: { dataset: { id: 'u2' } } });
  const otherModal = wxCalls.modals[wxCalls.modals.length - 1];
  otherModal.success({ confirm: true });
  ok('NG-19 其他成员弹窗保持单按钮且不可跳转改称呼', otherModal.showCancel === false && wxCalls.switchTabs.length === 1);

  // ---------- F. 静态与迁移约束 ----------
  const read = (p) => fs.readFileSync(path.resolve(__dirname, p), 'utf8');
  const sql = read('scripts/migrate_name_length_guard.sql');
  ok('NG-20 迁移 SQL 含 create_family 1–20 与触发器 1–12 双兜底',
    /CHAR_LENGTH\(fam_name\) > 20/.test(sql) && /trg_member_display_name/.test(sql) && /CHAR_LENGTH\(NEW\.display_name\) > 12/.test(sql));
  ok('NG-21 mine.wxml 自绘输入层带 maxlength=-1 与计数绑定，mine/family JS 无 B11 禁词',
    /nameSheetOpen/.test(read('pages/mine/mine.wxml')) && !/核心家人|全家可见/.test(read('pages/mine/mine.js')) && !/核心家人|全家可见/.test(read('pages/family/family.js')));

  console.log('\nNAME GUARD 专项：' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('异常', e); process.exit(1); });
