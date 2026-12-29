// 家序 · 占位（待加入）成员改名专项测试（纯内存桩，不触网）
// 运行：node _test_guest_rename.js
const fs = require('fs');
const path = require('path');

const mem = {};
const wxCalls = { toasts: [], modals: [], sheets: [], clipboard: [] };
let sheetResponder = null;
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { wxCalls.toasts.push(o); },
  showModal(o) { wxCalls.modals.push(o); },
  showActionSheet(o) { wxCalls.sheets.push(o); if (sheetResponder) { const r = sheetResponder(o); if (r && o.success) o.success(r); } },
  setClipboardData(o) { wxCalls.clipboard.push(o.data); if (o.success) o.success(); },
  switchTab() {}, navigateTo() {}, reLaunch() {}, login() {},
};
global.getApp = () => ({ globalData: {} });

function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
const rpcCalls = [];
const rpcResults = {};
function fakeRpc(name, params) {
  rpcCalls.push([name, params]);
  const produce = rpcResults[name] || function () { return { data: { renamed: true, name: params.p_new_name, updatedTasks: 1 }, error: null }; };
  const p = Promise.resolve().then(function () { return produce(params); });
  return { then: function (a, b) { return p.then(a, b); }, catch: function (b) { return p.catch(b); } };
}
function fakeQuery() {
  const q = { select() { return q; }, eq() { return q; }, in() { return q; }, order() { return q; }, limit() { return q; }, update() { return q; }, insert() { return q; },
    then(fn, rej) { return Promise.resolve({ data: [], error: null }).then(fn, rej); }, catch(fn) { return this.then().catch(fn); } };
  return q;
}
inject('utils/cloud', {
  cloud: {
    database: { from: fakeQuery, rpc: fakeRpc },
    auth: { getSession: () => Promise.resolve({ data: { user: { id: 'u1' } } }) },
  },
});
inject('utils/avatar', {});
inject('utils/avatar-cache', { resolve: () => Promise.resolve({}) });
inject('utils/remind', {});
inject('utils/weather', { getCity: () => null, clearCache() {}, shortName: (s) => s });

const fkeys = require('./utils/family-keys');
const cloudStore = require('./utils/cloud-store');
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
function loadFamilyPage(storeMock) {
  inject('utils/store', storeMock);
  const fp = path.resolve(__dirname, 'pages/family/family.js');
  delete require.cache[fp];
  let captured = null;
  const prevPage = global.Page;
  global.Page = function (def) { captured = def; };
  require(fp);
  global.Page = prevPage;
  return captured;
}

(async function () {
  fkeys.commitFamily({ familyId: 1, familyName: '我家', meId: 'u1', meName: '妈妈' }, { displayName: '妈妈' });

  // ---------- A. cloud-store 数据层 ----------
  const r1 = await cloudStore.renameGuestMember(31, '  大宝  ');
  ok('GR-01 RPC 参数契约正确（trim + p_member_id）并透传 updatedTasks',
    rpcCalls.length === 1 && rpcCalls[0][0] === 'rename_guest_member' &&
    rpcCalls[0][1].p_member_id === 31 && rpcCalls[0][1].p_new_name === '大宝' &&
    r1.data && r1.data.name === '大宝', { rpcCalls, r1 });

  const beforeInvalid = rpcCalls.length;
  const eId = await cloudStore.renameGuestMember(0, '大宝');
  const eEmpty = await cloudStore.renameGuestMember(31, '   ');
  ok('GR-02 非法行主键与空称呼前端拦截、不发 RPC',
    eId.error && eEmpty.error && rpcCalls.length === beforeInvalid);

  const emoji12 = '👶'.repeat(12);
  const okEmoji = await cloudStore.renameGuestMember(31, emoji12);
  const eLong = await cloudStore.renameGuestMember(31, '👶'.repeat(13));
  ok('GR-03 码点口径：12 emoji 放行、13 emoji 拦截',
    okEmoji.error === null && eLong.error && eLong.error.code === 'INVALID_NAME' &&
    rpcCalls.length === beforeInvalid + 1, { okEmoji, eLong });

  rpcResults.rename_guest_member = () => ({ data: null, error: { message: '本家已有同名成员「爷爷」，请换一个称呼' } });
  const eDupSrv = await cloudStore.renameGuestMember(31, '爷爷');
  ok('GR-04 云端同名冲突错误透传', eDupSrv.error && eDupSrv.error.message.indexOf('同名') !== -1);
  delete rpcResults.rename_guest_member;

  // ---------- B. 页面层交互 ----------
  let epoch = 10;
  let storeCalls = [];
  let storeImpl = (rowId, name) => Promise.resolve({ data: { renamed: true, name }, error: null });
  const memberSeed = [
    { id: 'u1', name: '妈妈', isMe: true, isVirtual: false, role: '管理员' },
    { id: 'u2', name: '爸爸', isMe: false, isVirtual: false, role: '成员' },
    { id: 'guest_a', name: '孩子', isMe: false, isVirtual: true, role: '成员', memberRowId: 31 },
    { id: 'guest_b', name: '爷爷', isMe: false, isVirtual: true, role: '成员', memberRowId: 32 },
  ];
  const storeMock = {
    getFamilyContext: () => ({ familyId: 1, familyName: '我家', inviteCode: 'ABC123' }),
    getFamilyList: () => [{ familyId: 1, familyName: '我家' }],
    getFamilyEpoch: () => epoch,
    isDemoMode: () => false,
    listMembersDetail: () => Promise.resolve({ data: JSON.parse(JSON.stringify(memberSeed)), error: null }),
    renameGuestMember: (rowId, name) => { storeCalls.push([rowId, name]); return storeImpl(rowId, name); },
  };
  const pageDef = loadFamilyPage(storeMock);
  const p = makePage(pageDef);
  await p.load();
  await wait(10);
  p.data.canSwitch = false;

  // 菜单项与索引映射
  let sheetOpt = null;
  wxCalls.sheets = [];
  sheetResponder = (o) => { sheetOpt = o; return { tapIndex: 0 }; };
  p.manageVirtual(p.data.members[2]);
  ok('GR-05 manageVirtual 首项为「修改称呼」且 tapIndex=0 打开改名弹层',
    sheetOpt && sheetOpt.itemList[0] === '修改称呼' && sheetOpt.itemList.length === 4 &&
    p.data.guestRenameOpen === true && p.data.guestRenameRowId === 31 &&
    p.data.guestRenameDraft === '孩子' && p.data.guestRenameDraftCount === 2, sheetOpt && sheetOpt.itemList);

  // 原有三项功能索引顺延仍可达
  wxCalls.clipboard = [];
  sheetResponder = () => ({ tapIndex: 1 });
  p.manageVirtual(p.data.members[2]);
  ok('GR-06 顺延 tapIndex=1 仍为复制邀请码', wxCalls.clipboard[0] === 'ABC123');
  sheetResponder = null;

  // 演示模式拦截
  p.setData({ guestRenameOpen: false, demoMode: true });
  p.openGuestRename(p.data.members[2]);
  ok('GR-07 演示模式不打开占位改名弹层', p.data.guestRenameOpen === false);
  p.setData({ demoMode: false });

  // 非占位成员不可打开
  p.openGuestRename(p.data.members[1]);
  ok('GR-08 正式成员不可走占位改名入口', p.data.guestRenameOpen === false);

  // 输入计数与清空错误
  p.openGuestRename(p.data.members[2]);
  p.setData({ guestRenameError: '旧错误' });
  p.onGuestRenameInput({ detail: { value: '大宝👶' } });
  ok('GR-09 输入按码点计数并清除内联错误', p.data.guestRenameDraftCount === 3 && p.data.guestRenameError === '');

  // 空 / 超长拦截
  storeCalls = [];
  p.onGuestRenameInput({ detail: { value: '   ' } });
  p.submitGuestRename();
  p.onGuestRenameInput({ detail: { value: '字'.repeat(13) } });
  p.submitGuestRename();
  ok('GR-10 空称呼与超 12 字提交内联报错且不发请求', storeCalls.length === 0 && p.data.guestRenameError.indexOf('1–12') !== -1);

  // 同名预检（真人与其他占位）
  p.onGuestRenameInput({ detail: { value: '爸爸' } });
  p.submitGuestRename();
  const dupMsg1 = p.data.guestRenameError;
  p.onGuestRenameInput({ detail: { value: '爷爷' } });
  p.submitGuestRename();
  ok('GR-11 与本家真人或其他占位同名被前端预检拦截', storeCalls.length === 0 && dupMsg1.indexOf('同名') !== -1 && p.data.guestRenameError.indexOf('爷爷') !== -1);

  // 未变化直接关闭
  p.onGuestRenameInput({ detail: { value: ' 孩子 ' } });
  p.submitGuestRename();
  ok('GR-12 名称未变化直接关弹层不发请求', storeCalls.length === 0 && p.data.guestRenameOpen === false);

  // 正常保存成功 → 触发刷新
  p.openGuestRename(p.data.members[2]);
  p.onGuestRenameInput({ detail: { value: '  大宝  ' } });
  const toastBefore = wxCalls.toasts.length;
  p.submitGuestRename();
  await wait(20);
  ok('GR-13 正常改名成功：trim 传参、关弹层、toast 提示并 load 刷新',
    storeCalls.length === 1 && storeCalls[0][0] === 31 && storeCalls[0][1] === '大宝' &&
    p.data.guestRenameOpen === false && p.data.guestRenameBusy === false &&
    wxCalls.toasts.slice(toastBefore).some((t) => t.title === '称呼已修改') &&
    p.data.members.length === 4, { storeCalls, open: p.data.guestRenameOpen });

  // 在途切家：epoch 变化丢弃回写，不弹成功 toast、不再触发刷新
  storeImpl = (rowId, name) => new Promise((resolve) => { setTimeout(() => resolve({ data: { name } }), 20); });
  p.openGuestRename(p.data.members[2]);
  p.onGuestRenameInput({ detail: { value: '二宝' } });
  const toastBeforeSwitch = wxCalls.toasts.length;
  let loadSpy = 0;
  const origLoad = p.load;
  p.load = function () { loadSpy += 1; };
  p.submitGuestRename();
  epoch = 11; // 保存期间切家
  await wait(40);
  ok('GR-14 保存期间切家（epoch 变化）丢弃结果并关闭弹层',
    p.data.guestRenameOpen === false && p.data.guestRenameBusy === false && loadSpy === 0 &&
    wxCalls.toasts.length === toastBeforeSwitch);
  p.load = origLoad;
  epoch = 10;

  // 失败内联展示 + busy 防重入
  let rejectMode = 'server';
  storeImpl = () => rejectMode === 'server'
    ? Promise.resolve({ data: null, error: { message: '该占位成员不存在或已被移除' } })
    : Promise.reject(new Error('network'));
  p.openGuestRename(p.data.members[2]);
  p.onGuestRenameInput({ detail: { value: '新称呼' } });
  const callsBeforeDup = storeCalls.length;
  p.submitGuestRename();
  p.submitGuestRename(); // busy 期间重复点击
  await wait(20);
  ok('GR-15 云端报错保留弹层展示原因，busy 防重复提交',
    storeCalls.length === callsBeforeDup + 1 && p.data.guestRenameOpen === true &&
    p.data.guestRenameBusy === false && p.data.guestRenameError.indexOf('已被移除') !== -1);
  rejectMode = 'reject';
  p.submitGuestRename();
  await wait(20);
  ok('GR-16 Promise reject 走网络兜底文案且复位 busy',
    p.data.guestRenameError.indexOf('网络') !== -1 && p.data.guestRenameBusy === false);

  // load 关闭残留弹层
  p.setData({ guestRenameOpen: true });
  p.load();
  ok('GR-17 load 重置弹层状态防止跨家残留', p.data.guestRenameOpen === false && p.data.guestRenameBusy === false);

  // ---------- C. 静态约束 ----------
  const wxml = fs.readFileSync(path.join(__dirname, 'pages/family/family.wxml'), 'utf8');
  ok('GR-18 WXML 弹层绑定完整且 maxlength=-1（不截断 emoji）',
    wxml.indexOf('wx:if="{{guestRenameOpen}}"') !== -1 &&
    wxml.indexOf('bindinput="onGuestRenameInput"') !== -1 &&
    wxml.indexOf('bindtap="submitGuestRename"') !== -1 &&
    /value="\{\{guestRenameDraft\}\}"[^>]*maxlength="-1"/.test(wxml));

  const sql = fs.readFileSync(path.join(__dirname, 'scripts/migrate_rename_guest.sql'), 'utf8');
  ok('GR-19 SQL 校验：SECURITY DEFINER、限 guest、同步 assignee_name 且不改 tasks.assignee_id',
    sql.indexOf('rename_guest_member') !== -1 && sql.indexOf('SECURITY DEFINER') !== -1 &&
    sql.indexOf("member_kind, 'user') <> 'guest'") !== -1 &&
    /UPDATE tasks SET assignee_name = v_raw/.test(sql) &&
    sql.indexOf('SET assignee_id') === -1);

  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
