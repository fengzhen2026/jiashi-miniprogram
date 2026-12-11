// 回归：详情页删除入口降级 + 时间清除条件式提醒
// 运行：node _test_delete_clear.js
// 校验点：
//  CLR-01 普通事务清除时间 → 不弹确认，直接清除
//  CLR-02 周期事务清除时间 → 弹确认，文案含「不再自动排下一次」
//  CLR-03 周期事务点取消 → 不写入
//  CLR-04 周期事务点确认 → 写入 dueAt=0
//  CLR-05 toast 文案随动作分流：清除=「时间已清除」，修改=「时间已更新」
//  CLR-06 已归档事务不响应清除
//  DEL-01 删除仍弹二次确认，文案含回收站与 30 天
//  DEL-02 删除确认后走 remove 并返回上一页
//  DRF-01 创建成功后草稿与原文被清空（无幽灵草稿）
//  DRF-02 删除后返回收集页，原文不残留
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

const appDir = __dirname;

// ---------- mock 小程序运行时 ----------
const calls = { modal: [], toast: [], navigateTo: [], redirectTo: [], navigateBack: [], switchTab: [], removed: [] };
let modalHandler = null;

global.wx = {
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function (o) { calls.toast.push(o.title); },
  showModal: function (o) {
    calls.modal.push(o);
    if (modalHandler) modalHandler(o);
    else if (o.success) o.success({ confirm: false, cancel: true });
  },
  navigateTo: function (o) { calls.navigateTo.push(o.url); },
  redirectTo: function (o) { calls.redirectTo.push(o.url); },
  switchTab: function (o) { calls.switchTab.push(o.url); },
  navigateBack: function () { calls.navigateBack.push(true); },
  showLoading: function () {},
  hideLoading: function () {},
  showActionSheet: function () {},
};

// ---------- stub store（避免引入云 SDK） ----------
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
      update: function (id, patch) {
        if (currentTask) Object.assign(currentTask, patch);
        return Promise.resolve({ data: {}, error: null });
      },
      addLog: function () { return Promise.resolve({ data: {}, error: null }); },
      remove: function (id) { calls.removed.push(id); currentTask = null; return Promise.resolve({ data: {}, error: null }); },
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

// ---------- 载入详情页 ----------
let detailDef = null;
global.Page = function (def) { detailDef = def; };
require(path.join(appDir, 'pages', 'detail', 'detail.js'));

(async function () {
  const page = makePage(detailDef);
  page.onLoad({ id: 't1' });

  // ===== CLR-01 普通事务：清除不弹确认，直接写 dueAt=0 =====
  currentTask = {
    id: 't1', title: '接孩子放学', state: 'active', viewType: 'todo',
    assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family',
    dueAt: Date.now() + 86400000, dueText: '明天 16:00', repeat: '', logs: [],
  };
  page.data.task = currentTask;
  page.data.taskId = 't1';
  calls.modal.length = 0;
  calls.toast.length = 0;
  page.clearDue();
  await wait(30);
  ok(calls.modal.length === 0, 'CLR-01a 普通事务清除不弹确认', calls.modal.length);
  ok(currentTask.dueAt === 0, 'CLR-01b 普通事务清除写入 dueAt=0', currentTask.dueAt);
  ok(calls.toast.indexOf('时间已清除') !== -1, 'CLR-01c toast 为「时间已清除」', calls.toast);

  // ===== CLR-02 周期事务：弹确认且文案说明副作用 =====
  currentTask = {
    id: 't1', title: '每周交房租', state: 'active', viewType: 'todo',
    assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family',
    dueAt: Date.now() + 86400000, dueText: '明天 16:00', repeat: '每周', logs: [],
  };
  page.data.task = currentTask;
  calls.modal.length = 0;
  calls.toast.length = 0;

  // 先拦截弹窗，确认未发生写入
  modalHandler = function () {};
  page.clearDue();
  await wait(30);
  ok(calls.modal.length === 1, 'CLR-02a 周期事务清除弹一次确认', calls.modal.length);
  ok(calls.modal[0].content.indexOf('不再自动排下一次') !== -1, 'CLR-02b 文案说明不再自动排下一次', calls.modal[0].content);
  ok(calls.modal[0].content.indexOf('每周') !== -1, 'CLR-02c 文案带出周期值', calls.modal[0].content);
  ok(currentTask.dueAt !== 0, 'CLR-02d 确认前不写入', currentTask.dueAt);

  // ===== CLR-03 取消 → 不写入 =====
  modalHandler = function (o) { o.success({ confirm: false, cancel: true }); };
  page.clearDue();
  await wait(30);
  ok(currentTask.dueAt !== 0, 'CLR-03 取消后时间保持不变', currentTask.dueAt);

  // ===== CLR-04 确认 → 写入 =====
  modalHandler = function (o) { o.success({ confirm: true, cancel: false }); };
  page.clearDue();
  await wait(30);
  ok(currentTask.dueAt === 0, 'CLR-04 确认后写入 dueAt=0', currentTask.dueAt);

  // ===== CLR-05 toast 文案随动作分流 =====
  calls.toast.length = 0;
  currentTask.dueAt = Date.now() + 86400000;
  page.data.task = currentTask;
  page.data.hasClock = true;
  page._setDue(Date.now() + 86400000, true);
  await wait(30);
  ok(calls.toast.indexOf('时间已更新') !== -1, 'CLR-05a 修改时间 toast 为「时间已更新」', calls.toast);
  calls.toast.length = 0;
  page._setDue(0, false);
  await wait(30);
  ok(calls.toast.indexOf('时间已清除') !== -1, 'CLR-05b 清除时间 toast 为「时间已清除」', calls.toast);

  // ===== CLR-06 已归档事务不响应清除 =====
  currentTask = {
    id: 't1', title: '已完成的事', state: 'done', viewType: 'done',
    assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family',
    dueAt: Date.now() + 86400000, dueText: '明天 16:00', repeat: '每周', logs: [],
  };
  page.data.task = currentTask;
  calls.modal.length = 0;
  calls.toast.length = 0;
  page.clearDue();
  await wait(30);
  ok(calls.modal.length === 0 && calls.toast.length === 0, 'CLR-06 已归档事务清除无任何动作', { modal: calls.modal.length, toast: calls.toast.length });

  // ===== DEL-01/02 删除仍走二次确认 =====
  currentTask = {
    id: 't1', title: '要删的事', state: 'active', viewType: 'todo',
    assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family',
    dueAt: 0, dueText: '', repeat: '', logs: [],
  };
  page.data.task = currentTask;
  page.data.taskId = 't1';
  calls.modal.length = 0;
  calls.removed.length = 0;
  calls.navigateBack.length = 0;

  // 取消 → 不删除
  modalHandler = function (o) { o.success({ confirm: false, cancel: true }); };
  page.removeTask();
  await wait(20);
  ok(calls.modal.length === 1, 'DEL-01a 删除弹一次确认', calls.modal.length);
  ok(calls.modal[0].content.indexOf('回收站') !== -1 && calls.modal[0].content.indexOf('30') !== -1,
    'DEL-01b 文案含回收站与 30 天可恢复', calls.modal[0].content);
  ok(calls.removed.length === 0, 'DEL-01c 取消后不删除', calls.removed.length);

  // 确认 → 删除并返回
  modalHandler = function (o) { o.success({ confirm: true, cancel: false }); };
  page.removeTask();
  await wait(30);
  ok(calls.removed.length === 1 && calls.removed[0] === 't1', 'DEL-02a 确认后执行删除', calls.removed);
  ok(calls.navigateBack.length === 1, 'DEL-02b 删除后返回上一页', calls.navigateBack.length);

  // ===== DRF-01/02 创建成功后清空草稿与原文 =====
  let collectDef = null;
  global.Page = function (def) { collectDef = def; };
  // collect 页复用同一 store stub；create 返回 t-new
  require(path.join(appDir, 'pages', 'collect', 'collect.js'));

  const cpage = makePage(collectDef);
  cpage.onLoad({});
  await wait(30);
  cpage.data.rawText = '明天下午三点从北京回广州的航班';
  cpage.data.draft = {
    title: '回广州航班', rawText: '明天下午三点从北京回广州的航班',
    assignee: '爸爸', visibility: 'core_family', viewType: 'todo',
    dueAt: Date.now() + 86400000, dueText: '明天 15:00', needsConfirm: [],
  };
  cpage.data.similarHint = { title: '相似事务' };
  cpage.data.dupExisting = { title: '重复事务' };
  cpage._saving = false;

  cpage.confirmSave();
  await wait(700); // 页面跳详情有 500ms 延迟，必须等过这个窗口再断言
  ok(cpage.data.draft === null, 'DRF-01a 创建成功后草稿被清空', cpage.data.draft);
  ok(cpage.data.rawText === '', 'DRF-01b 创建成功后原文被清空', cpage.data.rawText);
  ok(cpage.data.similarHint === null, 'DRF-01c 相似提示被清空', cpage.data.similarHint);
  ok(cpage.data.dupExisting === null, 'DRF-01d 重复提示被清空', cpage.data.dupExisting);
  ok(calls.redirectTo.length >= 1 && calls.redirectTo[0].indexOf('/pages/detail/detail?id=t-new') !== -1,
    'DRF-02 创建成功后用 redirectTo 替换创建页', calls.redirectTo);
  ok(calls.navigateTo.length === 0, 'DRF-03 不再用 navigateTo 叠栈', calls.navigateTo);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
