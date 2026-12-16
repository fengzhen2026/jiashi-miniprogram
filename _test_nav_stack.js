// 回归：创建成功后的页面栈收敛 + 栈底返回兜底
// 运行：node _test_nav_stack.js
// 校验点：
//  NAV-01 创建成功后用 redirectTo 替换创建页，不再 navigateTo 叠栈
//  NAV-02 创建页在跳转窗口内被手动返回（onUnload）时，定时器被清理，不产生鬼跳
//  NAV-03 页面栈仅一层时，详情页渲染「回到今日」兜底入口
//  NAV-04 页面栈有余量时，详情页不渲染兜底入口（避免干扰常态返回）
//  NAV-05 栈底删除事务时 navigateBack 失败，兜底 switchTab 回今日页
//  NAV-06 redirectTo 失败时兜底 switchTab 回今日页，不停在已清空的创建页
//  NAV-07 创建页「今日」入口切换到今日 tab（二级页无原生 tabBar 的显式出口）
//  NAV-08 创建页 wxml 绑定 goHome、wxss 存在 today-chip 样式（渲染契约）
const path = require('path');
const fs = require('fs');
const Module = require('module');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

const appDir = __dirname;

const calls = { toast: [], modal: [], navigateTo: [], redirectTo: [], navigateBack: 0, switchTab: [] };
// 可控页面栈深度：1 = 当前页是栈底，>1 = 有上一页
let stackDepth = 2;
let redirectShouldFail = false;

global.getCurrentPages = function () {
  const pages = [];
  for (let i = 0; i < stackDepth; i++) pages.push({});
  return pages;
};

global.wx = {
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function (o) { calls.toast.push(o.title); },
  showModal: function (o) { calls.modal.push(o); if (o.success) o.success({ confirm: true, cancel: false }); },
  showActionSheet: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  navigateTo: function (o) { calls.navigateTo.push(o.url); },
  redirectTo: function (o) {
    if (redirectShouldFail) { if (o.fail) o.fail(); return; }
    calls.redirectTo.push(o.url);
  },
  switchTab: function (o) { calls.switchTab.push(o.url); },
  navigateBack: function (o) {
    calls.navigateBack++;
    if (stackDepth <= 1 && o && typeof o.fail === 'function') o.fail();
  },
};

// ---------- stub store ----------
let currentTask = null;
const storeStub = {
  isDemoMode: function () { return false; },
  getFamilyContext: function () { return { familyId: 'f1', meId: 'u1', meName: '爸爸' }; },
  listMembers: function () {
    return Promise.resolve([
      { id: 'u1', name: '爸爸', role: '管理员', isMe: true, color: '#3157d5', avatarUrl: '' },
    ]);
  },
  findMemberByName: function () { return Promise.resolve('u1'); },
  findSimilar: function () { return Promise.resolve([]); },
  markGuideDone: function () {},
  dueTextOf: function (t) { return t.dueText || ''; },
  nextDueAt: function () { return 0; },
  createTaskStore: function () {
    return {
      list: function () { return Promise.resolve({ data: currentTask ? [currentTask] : [], error: null }); },
      update: function (id, patch) { if (currentTask) Object.assign(currentTask, patch); return Promise.resolve({ data: {}, error: null }); },
      addLog: function () { return Promise.resolve({ data: {}, error: null }); },
      remove: function () { currentTask = null; return Promise.resolve({ data: {}, error: null }); },
      create: function () { return Promise.resolve({ data: { id: 't-new' }, error: null }); },
    };
  },
};

const storePath = require.resolve(path.join(appDir, 'utils', 'store.js'));
const stub = new Module(storePath);
stub.filename = storePath;
stub.loaded = true;
stub.exports = storeStub;
require.cache[storePath] = stub;

function makePage(def) {
  const page = Object.assign({}, def);
  page.data = JSON.parse(JSON.stringify(def.data || {}));
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) {
      const keys = k.split('.');
      let obj = this.data;
      for (let i = 0; i < keys.length - 1; i++) {
        if (!obj[keys[i]]) obj[keys[i]] = {};
        obj = obj[keys[i]];
      }
      obj[keys[keys.length - 1]] = patch[k];
    }, this);
    if (cb) cb.call(this);
  };
  return page;
}

function resetCalls() {
  calls.toast.length = 0;
  calls.modal.length = 0;
  calls.navigateTo.length = 0;
  calls.redirectTo.length = 0;
  calls.switchTab.length = 0;
  calls.navigateBack = 0;
  redirectShouldFail = false;
}

let collectDef = null;
let detailDef = null;
global.Page = function (def) {
  if (def && def._saveDraft) collectDef = def;
  else detailDef = def;
};
require(path.join(appDir, 'pages', 'collect', 'collect.js'));
require(path.join(appDir, 'pages', 'detail', 'detail.js'));

function newCollect() {
  const p = makePage(collectDef);
  p.onLoad({});
  p.data.rawText = '明天下午三点从北京回广州的航班';
  p.data.draft = {
    title: '回广州航班', rawText: '明天下午三点从北京回广州的航班',
    assignee: '爸爸', visibility: 'core_family', viewType: 'todo',
    dueAt: Date.now() + 86400000, dueText: '明天 15:00', needsConfirm: [],
  };
  p._saving = false;
  return p;
}

(async function () {
  // ===== NAV-01 创建成功 → redirectTo =====
  resetCalls();
  const c1 = newCollect();
  c1.confirmSave();
  await wait(700);
  ok(calls.redirectTo.length === 1, 'NAV-01a 创建成功后调用 redirectTo', calls.redirectTo);
  ok(calls.redirectTo[0] === '/pages/detail/detail?id=t-new', 'NAV-01b 重定向目标为详情页', calls.redirectTo);
  ok(calls.navigateTo.length === 0, 'NAV-01c 不再用 navigateTo 叠栈', calls.navigateTo);

  // ===== NAV-02 跳转窗口内手动返回 → 清理定时器 =====
  resetCalls();
  const c2 = newCollect();
  c2.confirmSave();
  await wait(120);
  c2.onUnload();
  await wait(600);
  ok(calls.redirectTo.length === 0, 'NAV-02 卸载后不再触发跳转（无鬼跳）', calls.redirectTo);
  ok(calls.switchTab.length === 0, 'NAV-02b 卸载后也不触发兜底跳转', calls.switchTab);

  // ===== NAV-03 栈底时详情页显示兜底入口 =====
  resetCalls();
  stackDepth = 1;
  const d1 = makePage(detailDef);
  d1.onLoad({ id: 't1' });
  ok(d1.data.needHomeEntry === true, 'NAV-03 栈底（仅一层）时渲染回到今日入口', d1.data.needHomeEntry);

  // ===== NAV-04 有上一页时不显示兜底入口 =====
  stackDepth = 2;
  const d2 = makePage(detailDef);
  d2.onLoad({ id: 't1' });
  ok(d2.data.needHomeEntry === false, 'NAV-04 有上一页时不渲染兜底入口', d2.data.needHomeEntry);

  // ===== NAV-05 栈底删除 → 弹回执 → 点返回 → navigateBack 失败 → switchTab =====
  resetCalls();
  stackDepth = 1;
  const d3 = makePage(detailDef);
  d3.onLoad({ id: 't1' });
  currentTask = { id: 't1', title: '接孩子', state: 'active', viewType: 'todo', assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family', dueAt: 0, dueText: '', repeat: '', logs: [] };
  d3.data.taskId = 't1';
  d3.removeTask();
  await wait(60);
  ok(d3.data.deleteDoneVisible === true, 'NAV-05a 栈底删除先弹回执层', d3.data.deleteDoneVisible);
  ok(calls.switchTab.length === 0, 'NAV-05b 回执未确认前不跳转', calls.switchTab);
  d3.backAfterDelete();
  ok(calls.switchTab.length === 1 && calls.switchTab[0] === '/pages/index/index',
    'NAV-05c 栈底点返回后兜底回今日页', calls.switchTab);

  // ===== NAV-06 redirectTo 失败 → switchTab =====
  resetCalls();
  stackDepth = 2;
  redirectShouldFail = true;
  const c3 = newCollect();
  c3.confirmSave();
  await wait(700);
  ok(calls.switchTab.length === 1 && calls.switchTab[0] === '/pages/index/index',
    'NAV-06 redirectTo 失败时兜底回今日页', calls.switchTab);

  // ===== NAV-07 创建页「今日」入口 =====
  resetCalls();
  const c4 = makePage(collectDef);
  c4.onLoad({});
  c4.goHome();
  ok(calls.switchTab.length === 1 && calls.switchTab[0] === '/pages/index/index',
    'NAV-07 创建页「今日」入口切到今日 tab', calls.switchTab);

  // ===== NAV-08 渲染契约：入口绑定与样式必须同时在位 =====
  const collectWxml = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxml'), 'utf8');
  const collectWxss = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxss'), 'utf8');
  ok(collectWxml.indexOf('bindtap="goHome"') !== -1, 'NAV-08a 创建页绑定 goHome');
  ok(/\.today-chip\s*\{/.test(collectWxss), 'NAV-08b today-chip 样式存在');
  ok(collectWxml.indexOf('hero-top') !== -1, 'NAV-08c 复用 hero-top 两端对齐，不新增行高');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
