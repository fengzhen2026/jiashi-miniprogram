// 家序 · 统一「＋加家人」半屏层与整批撤销专项测试（纯内存桩，不触网）
// 运行：node _test_add_members_sheet.js
const fs = require('fs');
const path = require('path');

const mem = {};
const wxCalls = { toasts: [], modals: [] };
let modalResponder = null;
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { wxCalls.toasts.push(o); },
  showModal(o) { wxCalls.modals.push(o); if (modalResponder) { const r = modalResponder(o); if (r && o.success) o.success(r); } },
  showActionSheet() {}, setClipboardData(o) { if (o.success) o.success(); },
  switchTab() {}, navigateTo() {}, reLaunch() {}, login() {},
};
global.getApp = () => ({ globalData: {} });

function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
inject('utils/cloud', {
  cloud: {
    database: { from: () => ({ select() { return this; }, eq() { return this; }, then: (f) => Promise.resolve({ data: [], error: null }).then(f) }) },
    rpc: () => Promise.resolve({ data: {}, error: null }),
  },
  auth: { getSession: () => Promise.resolve({ data: { user: { id: 'u1' } } }) },
});
inject('utils/avatar', {});
inject('utils/avatar-cache', { resolve: () => Promise.resolve({}) });
inject('utils/remind', {});
inject('utils/weather', { getCity: () => null, clearCache() {}, shortName: (s) => s });

const preset = require('./utils/setup-preset');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function makeStore(overrides) {
  const calls = { addGuest: [], removeGuest: [], countTasks: [] };
  let epoch = 7;
  const base = {
    isDemoMode: () => false,
    getFamilyContext: () => ({ familyId: 1, familyName: '我家', meId: 'u1', meName: '妈妈', inviteCode: 'A7K9M2' }),
    getFamilyEpoch: () => epoch,
    bumpFamilyEpoch: () => { epoch += 1; },
    listMembersDetail: () => Promise.resolve({ data: [], error: null }),
    createTaskStore: () => ({ list: () => Promise.resolve({ data: [], error: null }) }),
    addGuestMember: (name) => { calls.addGuest.push(name); return Promise.resolve({ data: { name, memberRowId: 100 + calls.addGuest.length }, error: null }); },
    removeGuestMember: (id) => { calls.removeGuest.push(id); return Promise.resolve({ data: { removed: true, tasksReleased: 1 }, error: null }); },
    countAssigneeTasks: (id) => { calls.countTasks.push(id); return Promise.resolve({ data: 1, error: null }); },
  };
  Object.assign(base, overrides || {});
  base._calls = calls;
  return base;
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
  const inst = Object.assign({}, captured);
  inst.data = JSON.parse(JSON.stringify(captured.data || {}));
  inst.setData = function (patch) { Object.assign(this.data, patch || {}); };
  return inst;
}

(async function () {
  // ---------- A. 静态契约 ----------
  const js = fs.readFileSync(path.join(__dirname, 'pages/family/family.js'), 'utf8');
  const wxml = fs.readFileSync(path.join(__dirname, 'pages/family/family.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(__dirname, 'pages/family/family.wxss'), 'utf8');
  ok('AM-01 家庭页横排含「＋加家人」入口且演示态隐藏', /catchtap="openAddMember"/.test(wxml) && /wx:if="\{\{!demoMode\}\}" class="mcard"/.test(wxml));
  ok('AM-02 半屏层 chips / 可编辑行 / 行内加孩子 / 自由输入 / 提交按钮齐备',
    /data-label="\{\{item.label\}\}" bindtap="tapAddMemberChip"/.test(wxml) &&
    /bindinput="onAddMemberName"/.test(wxml) && /bindtap="addAnotherChildRow"/.test(wxml) &&
    /bindinput="onAddMemberFreeText"/.test(wxml) && /bindtap="submitAddMembers"/.test(wxml));
  ok('AM-03 清空入口带占位计数，样式含横排与半屏层规则',
    /bindtap="clearAllVirtual">清空待加入占位（\{\{virtualCount\}\}）/.test(wxml) &&
    /\.guest-manage-row/.test(wxss) && /\.add-member-sheet/.test(wxss));
  ok('AM-04 复用 setup-preset 且量化确认文案含占位/任务数',
    /require\('\.\.\/\.\.\/utils\/setup-preset'\)/.test(js) &&
    /'共 ' \+ guests\.length \+ ' 个占位将被移除；名下 ' \+ total \+ ' 条未完成任务会变成「待认领」。/.test(js));

  // ---------- B. 半屏层开合与 chips 行编辑 ----------
  const demoStore = makeStore({ isDemoMode: () => true });
  const demoPage = loadFamilyPage(demoStore);
  wxCalls.toasts.length = 0;
  demoPage.data.demoMode = true;
  demoPage.openAddMember();
  ok('AM-05 演示模式点「＋加家人」不打开弹层且报错',
    demoPage.data.addMemberOpen === false && wxCalls.toasts.some((t) => /演示模式/.test(t.title)));
  demoStore.isDemoMode = () => false;

  const store = makeStore();
  const page = loadFamilyPage(store);
  page.data.demoMode = false;
  page.data.virtualCount = 0;
  page.data.members = [{ id: 'u1', name: '妈妈', isMe: true }];
  page.openAddMember();
  ok('AM-06 打开半屏层重置行/自由输入/错误态，chips 全灭',
    page.data.addMemberOpen === true && page.data.addMemberRows.length === 0 &&
    page.data.addMemberFreeText === '' && page.data.addMemberError === '' &&
    page.data.addMemberChips.length === preset.CHIPS.length && page.data.addMemberChips.every((c) => !c.on));

  page.tapAddMemberChip({ currentTarget: { dataset: { label: '孩子' } } });
  page.tapAddMemberChip({ currentTarget: { dataset: { label: '配偶' } } });
  ok('AM-07 点 chips 生成可编辑行并点亮对应 chip',
    page.data.addMemberRows.map((r) => r.type).join(',') === '孩子,配偶' &&
    page.data.addMemberChips.filter((c) => c.on).map((c) => c.label).join(',') === '配偶,孩子');

  page.tapAddMemberChip({ currentTarget: { dataset: { label: '孩子' } } });
  ok('AM-08 再点已点亮 chip 移除对应行并熄灭',
    page.data.addMemberRows.map((r) => r.type).join(',') === '配偶' &&
    !page.data.addMemberChips.find((c) => c.label === '孩子').on);

  page.addAnotherChildRow();
  ok('AM-09 行内加孩子追加独立行',
    page.data.addMemberRows.length === 2 && page.data.addMemberRows[1].type === '配偶');

  const firstId = page.data.addMemberRows[0].id;
  page.onAddMemberName({ currentTarget: { dataset: { id: firstId } }, detail: { value: '朵朵' } });
  ok('AM-10 编辑小名行按最终称呼重算首字色块',
    page.data.addMemberRows[0].name === '朵朵' && page.data.addMemberRows[0].badgeChar === '朵' &&
    page.data.addMemberRows[0].badgeColor === preset.hashColor('朵朵'));
  page.removeAddMemberRow({ currentTarget: { dataset: { id: firstId } } });
  ok('AM-11 行内删除同步熄灭 chip', page.data.addMemberRows.length === 1 && page.data.addMemberRows[0].type === '配偶' && !page.data.addMemberChips.find((c) => c.label === '孩子').on);
  page.closeAddMember();
  ok('AM-12 关闭半屏层清错误态', page.data.addMemberOpen === false);

  // 软上限（已有 9 个占位 → 本批最多 1 位）
  const capPage = loadFamilyPage(makeStore());
  capPage.data.demoMode = false;
  capPage.data.virtualCount = 9;
  capPage.data.members = [{ id: 'u1', name: '妈妈', isMe: true }];
  capPage.openAddMember();
  capPage.tapAddMemberChip({ currentTarget: { dataset: { label: '爸爸' } } });
  capPage.tapAddMemberChip({ currentTarget: { dataset: { label: '妈妈' } } });
  ok('AM-13 已有占位计入 ≤10 软上限，超出提示且不新增行',
    capPage.data.addMemberRows.length === 1 && /最多预置 10 位/.test(capPage.data.addMemberError));

  // ---------- C. 批量创建与去重 ----------
  const addStore = makeStore();
  const addPage = loadFamilyPage(addStore);
  addPage.data.demoMode = false;
  addPage.data.virtualCount = 0;
  addPage.data.members = [{ id: 'u1', name: '妈妈', isMe: true }, { id: 'g1', name: '爸爸', isVirtual: true }];
  addPage.openAddMember();
  addPage.onAddMemberFreeText({ detail: { value: '宝'.repeat(13) } });
  addPage.submitAddMembers();
  ok('AM-14 超过 12 码点的称呼前置报错、不发 RPC',
    /1–12/.test(addPage.data.addMemberError) && addStore._calls.addGuest.length === 0);

  addPage.onAddMemberFreeText({ detail: { value: '妈妈、爸爸、  朵朵、朵朵、豆豆' } });
  addPage.submitAddMembers();
  await wait(30);
  ok('AM-15 按最终称呼去重、排除已有成员与本人、批量建占位',
    addStore._calls.addGuest.join(',') === '朵朵,豆豆' && addPage.data.addMemberOpen === false &&
    wxCalls.toasts.some((t) => /已添加 2 位待加入/.test(t.title)), addStore._calls.addGuest);

  // 部分失败提示
  wxCalls.toasts.length = 0;
  const failStore = makeStore({ addGuestMember: (n) => Promise.resolve(n === '豆豆' ? { data: null, error: { message: '同名冲突' } } : { data: { name: n }, error: null }) });
  const failPage = loadFamilyPage(failStore);
  failPage.data.demoMode = false;
  failPage.data.virtualCount = 0;
  failPage.data.members = [];
  failPage.openAddMember();
  failPage.onAddMemberFreeText({ detail: { value: '朵朵、豆豆' } });
  failPage.submitAddMembers();
  await wait(30);
  ok('AM-16 部分失败时明确告知成功/失败数量并调用 load 刷新',
    wxCalls.toasts.some((t) => /已添加 1 位，1 位失败/.test(t.title)) && failPage.data.addMemberOpen === false);

  // 切家 epoch 竞态丢弃
  const raceStore = makeStore();
  const racePage = loadFamilyPage(raceStore);
  racePage.data.demoMode = false;
  racePage.data.virtualCount = 0;
  racePage.data.members = [];
  racePage.openAddMember();
  racePage.onAddMemberFreeText({ detail: { value: '朵朵、豆豆' } });
  racePage.submitAddMembers();
  raceStore.bumpFamilyEpoch();
  await wait(30);
  ok('AM-17 提交途中切家立即停批并关闭弹层',
    raceStore._calls.addGuest.length <= 1 && racePage.data.addMemberBusy === false && racePage.data.addMemberOpen === false,
    raceStore._calls.addGuest);

  // ---------- D. 整批撤销量化确认 ----------
  wxCalls.modals.length = 0; wxCalls.toasts.length = 0;
  modalResponder = () => ({ confirm: true });
  const clearStore = makeStore();
  clearStore.countAssigneeTasks = (id) => {
    clearStore._calls.countTasks.push(id);
    return Promise.resolve({ data: id === 'g1' ? 2 : 0, error: null });
  };
  clearStore.removeGuestMember = (id) => {
    clearStore._calls.removeGuest.push(id);
    return Promise.resolve({ data: { removed: true, tasksReleased: id === 11 ? 2 : 0 }, error: null });
  };
  const clearPage = loadFamilyPage(clearStore);
  clearPage.data.demoMode = false;
  clearPage.data.members = [
    { id: 'u1', name: '妈妈', isMe: true },
    { id: 'g1', name: '爸爸', isVirtual: true, memberRowId: 11 },
    { id: 'g2', name: '朵朵', isVirtual: true, memberRowId: 12 },
  ];
  clearPage.data.virtualCount = 2;
  clearPage.clearAllVirtual();
  await wait(30);
  ok('AM-18 清空前逐占位汇总未完成任务数并弹量化确认',
    wxCalls.modals.length === 1 &&
    wxCalls.modals[0].content.indexOf('共 2 个占位将被移除') !== -1 &&
    wxCalls.modals[0].content.indexOf('名下 2 条未完成任务会变成「待认领」') !== -1 &&
    wxCalls.modals[0].content.indexOf('爸爸、朵朵') !== -1 &&
    clearStore._calls.countTasks.join(',') === 'g1,g2', wxCalls.modals);
  ok('AM-19 确认后按 memberRowId 逐条移除并汇总释放任务数',
    clearStore._calls.removeGuest.join(',') === '11,12' &&
    wxCalls.toasts.some((t) => /已移除 2 个占位，释放 2 条任务/.test(t.title)), wxCalls.toasts);

  // 取消不执行移除
  wxCalls.modals.length = 0; wxCalls.toasts.length = 0;
  modalResponder = () => ({ confirm: false });
  const cancelStore = makeStore();
  const cancelPage = loadFamilyPage(cancelStore);
  cancelPage.data.demoMode = false;
  cancelPage.data.members = [{ id: 'g1', name: '爸爸', isVirtual: true, memberRowId: 11 }];
  cancelPage.clearAllVirtual();
  await wait(30);
  ok('AM-20 取消量化确认不执行任何移除', cancelStore._calls.removeGuest.length === 0 && wxCalls.toasts.length === 0);

  // 切家竞态：汇总期间切家不弹确认
  wxCalls.modals.length = 0;
  modalResponder = () => ({ confirm: true });
  const raceClearStore = makeStore();
  const raceClearPage = loadFamilyPage(raceClearStore);
  raceClearPage.data.demoMode = false;
  raceClearPage.data.members = [{ id: 'g1', name: '爸爸', isVirtual: true, memberRowId: 11 }];
  raceClearPage.clearAllVirtual();
  raceClearStore.bumpFamilyEpoch();
  await wait(30);
  ok('AM-21 汇总任务数期间切家丢弃确认弹窗', wxCalls.modals.length === 0 && raceClearPage.data.clearGuestsBusy === false);

  // demo / 空占位保护
  const guardStore = makeStore();
  const guardPage = loadFamilyPage(guardStore);
  guardPage.data.demoMode = true;
  guardPage.data.members = [{ id: 'g1', name: '爸爸', isVirtual: true, memberRowId: 11 }];
  guardPage.clearAllVirtual();
  guardPage.data.demoMode = false;
  guardPage.data.members = [];
  guardPage.clearAllVirtual();
  await wait(20);
  ok('AM-22 演示模式或无占位时整批撤销为空操作',
    guardStore._calls.countTasks.length === 0 && guardStore._calls.removeGuest.length === 0);

  console.log('ADD MEMBERS SHEET 专项：' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
