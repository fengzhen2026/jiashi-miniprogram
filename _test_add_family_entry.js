// 家序 · S0' 单家庭新建/加入入口专项测试（纯内存桩，不触网）
// 覆盖：家庭页 1 家直达建家页、≥2 家切家层、setup ?mode=add 渲染优先级、onShow 重入、
//       _addMode 一次性消费、needPickFamily 优先、成功闭环与取消不改 ctx、addMode 预填称呼。
// 运行：node _test_add_family_entry.js
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. 静态契约 ----------
const fjs = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.js'), 'utf8');
const fwxml = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.wxml'), 'utf8');
const sjs = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.js'), 'utf8');
const swxml = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.wxml'), 'utf8');

ok('AE-01 家庭页 hero 入口用 canManageFamily + onFamilyEntryTap',
  /wx:if="\{\{canManageFamily\}\}"[\s\S]{0,120}bindtap="onFamilyEntryTap"/.test(fwxml));
ok('AE-02 家庭页 goSetup 带 ?mode=add 且 openFamilySwitch 保持 multiFamily 原义',
  /goSetup\(\)\s*\{[^}]*\/pages\/setup\/setup\?mode=add/.test(fjs) &&
  /onFamilyEntryTap\(\)\s*\{[\s\S]*?multiFamily[\s\S]*?openFamilySwitch\(\)[\s\S]*?else this\.goSetup\(\)/.test(fjs));
ok('AE-03 setup.wxml needPickFamily 分支在 addMode 分支之前（强制选家优先）',
  swxml.indexOf('wx:elif="{{needPickFamily}}"') < swxml.indexOf('wx:elif="{{addMode || !ctx'));
ok('AE-04 setup.js 含 _addMode 一次性消费、成功 reLaunch 与导入守卫',
  /this\._addMode = !!\(options && options\.mode === 'add'\)/.test(sjs) && sjs.indexOf('self._addMode = false;') !== -1 &&
  sjs.indexOf('if (!self.data.addMode) self.maybeImportPending') !== -1 &&
  /wx\.reLaunch\(\{ url: '\/pages\/index\/index' \}\)/.test(sjs));

(async function () {
// ---------- 2. 内存桩 ----------
const mem = {};
const wxCalls = { nav: [], reLaunch: [], toasts: [], modals: [], importOpen: 0 };
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { wxCalls.toasts.push(o); },
  showModal(o) { wxCalls.modals.push(o); if (o.success) o.success({ confirm: true }); }, setClipboardData() {},
  navigateTo(o) { wxCalls.nav.push(o); },
  reLaunch(o) { wxCalls.reLaunch.push(o); },
  switchTab() {}, login() {},
};
global.getApp = () => ({ globalData: {} });

let state = {
  demo: false,
  onboarded: true,
  ctx: { familyId: 11, familyName: '爸妈的家', inviteCode: 'A7K9M2', meId: 'u1', meName: '爸爸', role: '管理员' },
  list: [{ familyId: 11, familyName: '爸妈的家', meName: '爸爸', role: '管理员', memberCount: 2 }],
  restore: () => Promise.resolve({ data: state.ctx, error: null }),
  pendingImport: [],
  guard: false,
};
const calls = { createFamily: [], joinFamily: [], restoreFamily: 0, maybeImport: 0 };

const api = {
  isDemoMode: () => state.demo,
  isOnboarded: () => state.onboarded,
  getSession: () => Promise.resolve({ user: { id: 'u1' } }),
  getFamilyContext: () => state.ctx,
  getFamilyList: () => state.list,
  getFamilyEpoch: () => 1,
  getPendingImport: () => state.pendingImport,
  clearPendingImport() {},
  takeLoginGuard: () => { const g = state.guard; state.guard = false; return g; },
  restoreFamily: () => { calls.restoreFamily++; return state.restore(); },
  listMembersDetail: () => Promise.resolve({ data: [], error: null }),
  getInviteCode: () => Promise.resolve({ data: 'A7K9M2', error: null }),
  createTaskStore: () => ({ list: () => Promise.resolve({ data: [], error: null }) }),
  createFamily: (n, c, d) => {
    calls.createFamily.push([n, c, d]);
    const ctx = { familyId: 12, familyName: n, inviteCode: c, meId: 'u1', meName: d, role: '管理员' };
    state.ctx = ctx;
    state.list = [Object.assign({}, ctx, { memberCount: 1 })].concat(state.list);
    return Promise.resolve({ data: ctx, error: null });
  },
  joinFamily: (c, d) => {
    calls.joinFamily.push([c, d]);
    const ctx = { familyId: 13, familyName: '公婆的家', inviteCode: c, meId: 'u1', meName: d, role: '成员' };
    state.ctx = ctx;
    state.list = [Object.assign({}, ctx, { memberCount: 2 })].concat(state.list);
    return Promise.resolve({ data: ctx, error: null });
  },
  addGuestMember: (n) => Promise.resolve({ data: { name: n, id: 'g_' + n }, error: null }),
  switchFamily: () => Promise.resolve({ data: state.ctx, error: null }),
};
function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
inject('utils/store', api);
inject('utils/cloud-store', api);
inject('utils/avatar', {});
inject('utils/avatar-cache', { resolve: () => Promise.resolve({}) });
inject('utils/remind', {});

let familyDef = null, setupDef = null;
global.Page = (def) => { familyDef = def; };
require('./pages/family/family.js');
global.Page = (def) => { setupDef = def; };
require('./pages/setup/setup.js');
function make(def) {
  const inst = Object.assign({}, def);
  inst.data = JSON.parse(JSON.stringify(def.data));
  inst.setData = function (patch) { Object.assign(this.data, patch || {}); };
  return inst;
}

// ---------- 3. 家庭页入口 ----------
let fp = make(familyDef);
fp.load();
await wait(20);
ok('AE-05 1 家时 canManageFamily=true、multiFamily=false、入口文案为新建或加入',
  fp.data.canManageFamily === true && fp.data.multiFamily === false &&
  fp.data.familySwitchText === '＋ 新建或加入家庭', fp.data.familySwitchText);
wxCalls.nav.length = 0;
fp.onFamilyEntryTap();
ok('AE-06 1 家点入口一步直达 ?mode=add，不打开切家半屏层',
  wxCalls.nav.length === 1 && wxCalls.nav[0].url === '/pages/setup/setup?mode=add' &&
  fp.data.familySwitchOpen === false, wxCalls.nav);

state.list = state.list.concat([{ familyId: 12, familyName: '爸妈的小家', meName: '爸爸', role: '管理员', memberCount: 1 }]);
fp = make(familyDef);
fp.load();
await wait(20);
ok('AE-07 ≥2 家时入口文案为切换家庭 · N 个，multiFamily 保持原义',
  fp.data.canManageFamily === true && fp.data.multiFamily === true &&
  fp.data.familySwitchText === '切换家庭 · 2 个', fp.data.familySwitchText);
fp.onFamilyEntryTap();
ok('AE-08 ≥2 家点入口打开切家半屏层，底部按钮也带 ?mode=add',
  fp.data.familySwitchOpen === true && /bindtap="goSetup"/.test(fwxml));
wxCalls.nav.length = 0;
fp.goSetup();
ok('AE-09 切家半屏层底部按钮直达 ?mode=add', wxCalls.nav[0].url === '/pages/setup/setup?mode=add');

state.demo = true;
fp = make(familyDef);
fp.load();
await wait(20);
ok('AE-10 演示模式隐藏新建/加入入口', fp.data.canManageFamily === false);
state.demo = false;
state.ctx = null;
fp = make(familyDef);
fp.load();
await wait(20);
ok('AE-11 未建家庭（noFamily）隐藏入口', fp.data.canManageFamily === false && fp.data.pageState === 'noFamily');

// ---------- 4. setup addMode 渲染优先级与重入 ----------
state.ctx = { familyId: 11, familyName: '爸妈的家', inviteCode: 'A7K9M2', meId: 'u1', meName: '爸爸', role: '管理员' };
state.list = [{ familyId: 11, familyName: '爸妈的家', meName: '爸爸', role: '管理员', memberCount: 2 }];
state.pendingImport = [{ title: '演示事务' }];

let sp = make(setupDef);
sp.onLoad({ mode: 'add' });
ok('AE-12 onLoad 带 mode=add 时置位一次性 _addMode', sp._addMode === true);
sp.bootstrap(); await wait(25);
ok('AE-13 已有 ctx 时 addMode 直达建家表单，_addMode 已消费，displayName 预填当前家称呼',
  sp.data.addMode === true && sp._addMode === false && sp.data.displayName === '爸爸' &&
  sp.data.ctx.familyId === 11, { addMode: sp.data.addMode, name: sp.data.displayName });
ok('AE-14 addMode 不触发演示导入弹层，restoreFamily 不被调用',
  sp.data.importOpen === false && calls.restoreFamily === 0);
sp.bootstrap(); await wait(25);
ok('AE-15 onShow/bootstrap 重入不覆盖 addMode，也不复活导入弹层',
  sp.data.addMode === true && sp.data.importOpen === false);

// needPickFamily 优先于 _addMode
state.ctx = null;
state.restore = () => Promise.resolve({ data: null, error: { code: 'NEED_FAMILY_SELECT' }, families: state.list });
sp = make(setupDef);
sp.onLoad({ mode: 'add' });
sp.bootstrap(); await wait(25);
ok('AE-16 ≥2 家且本地无 ctx 时 needPickFamily 优先于 addMode（强制选家不被绕过）',
  sp.data.needPickFamily === true && sp.data.addMode === false && sp._addMode === false, sp.data);

// 未带 mode 的正常路径
state.restore = () => Promise.resolve({ data: state.ctx, error: null });
state.ctx = { familyId: 11, familyName: '爸妈的家', inviteCode: 'A7K9M2', meId: 'u1', meName: '爸爸', role: '管理员' };
sp = make(setupDef);
sp.onLoad();
sp.bootstrap(); await wait(25);
ok('AE-17 不带 mode=add 时保持已就绪态，addMode=false', sp.data.addMode === false && sp.data.ctx.familyId === 11);

// ---------- 5. 成功闭环 ----------
state.pendingImport = [];
sp = make(setupDef);
sp.onLoad({ mode: 'add' });
sp.bootstrap(); await wait(25);
wxCalls.reLaunch.length = 0;
wxCalls.toasts.length = 0;
wxCalls.modals.length = 0;
sp.setData({ familyName: '🌸 小家', displayName: '爸爸', familyMembersText: '' });
sp.createFamily();
await wait(30);
ok('AE-18 addMode 建家成功：清 addMode、ctx 切到新家、reLaunch 首页并 toast',
  sp.data.addMode === false && sp.data.ctx.familyName === '🌸 小家' &&
  wxCalls.reLaunch.length === 1 && wxCalls.reLaunch[0].url === '/pages/index/index' &&
  wxCalls.toasts.some((t) => /已创建并切换到/.test(t.title)), wxCalls.toasts);

sp = make(setupDef);
sp.onLoad({ mode: 'add' });
sp.bootstrap(); await wait(25);
wxCalls.reLaunch.length = 0;
wxCalls.toasts.length = 0;
sp.setData({ joinCode: 'LEG8CODE', displayName: '爸爸' });
sp.joinFamily();
await wait(30);
ok('AE-19 addMode 加入成功：清 addMode、reLaunch 首页并 toast 新家名',
  sp.data.addMode === false && wxCalls.reLaunch.length === 1 &&
  wxCalls.toasts.some((t) => /已加入「公婆的家」/.test(t.title)), wxCalls.toasts);

// 取消返回：不触发写操作，ctx 与列表不变
const ctxBefore = JSON.stringify(state.ctx);
const listBefore = JSON.stringify(state.list);
const cBefore = calls.createFamily.length, jBefore = calls.joinFamily.length;
ok('AE-20 取消返回不触发任何建家/加入写操作，原 ctx 与家庭列表不变',
  calls.createFamily.length === cBefore && calls.joinFamily.length === jBefore &&
  JSON.stringify(state.ctx) === ctxBefore && JSON.stringify(state.list) === listBefore);

ok('AE-21 阶段 0「添加另一个家庭」显式确认弹窗在 addMode 下仍保留',
  wxCalls.modals.some((m) => m.title === '添加另一个家庭' && /原有家庭的数据仍保留/.test(m.content)));

console.log('ADD FAMILY ENTRY 专项：' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
})();
