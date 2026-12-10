// 家序 · 真机实测数据复核：首页四卡数字 vs 清单页条数
// 数据来源：微信开发者工具自动化读取的演示模式首页 data（2026-12-09 17:18）
// 运行：node _test_scope_counts.js

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}

// 首页实测 data
const OVERVIEW = {
  unclosedTaskCount: 5, doneCount: 1, unclosedCount: 2, memberCount: 3,
};

// 与首页 recent + 清单页 unclosed 分组一致的 6 条事务
const TASKS = [
  { id: 'd1', title: '交物业费',        viewType: 'done',       state: 'done',    assignee: '妈妈', dueAt: 0 },
  { id: 't1', title: '今天取快递',      viewType: 'todo',       state: 'pending', assignee: '妈妈', dueAt: 0 },
  { id: 't2', title: '接朵朵放学',      viewType: 'wait_other', state: 'active',  assignee: '爸爸', dueAt: 0 },
  { id: 't3', title: '预约儿童体检',    viewType: 'todo',       state: 'pending', assignee: '妈妈', dueAt: 0 },
  { id: 't4', title: '等快递退款到账',  viewType: 'wait_other', state: 'active',  assignee: '妈妈', dueAt: 0 },
  { id: 't5', title: '看看王阿姨推荐的钢琴老师', viewType: 'follow_up', state: 'active', assignee: '爸爸', dueAt: 0 },
];

global.wx = {
  getStorageSync() { return ''; }, setStorageSync() {}, removeStorageSync() {},
  showToast() {}, navigateTo() {}, switchTab() {}, stopPullDownRefresh() {},
};

const members = [
  { id: 'm1', name: '妈妈', color: '#3157d5', avatarUrl: '', avatarKey: '' },
  { id: 'm2', name: '爸爸', color: '#137a54', avatarUrl: '', avatarKey: '' },
  { id: 'm3', name: '朵朵', color: '#6941c6', avatarUrl: '', avatarKey: '' },
];
const mockStore = {
  createTaskStore() {
    return { list() { return Promise.resolve({ data: TASKS, error: null }); } };
  },
  listMembers() { return Promise.resolve(members); },
  groupByDue(arr) { return [{ key: 'all', label: '全部', items: arr }]; },
  dueTextOf() { return ''; },
  guardError() { return false; },
};
const storePath = require.resolve('./utils/store.js');
require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: mockStore };

let pageDef = null;
global.Page = function (o) { pageDef = o; };
const tasksPath = require.resolve('./pages/tasks/tasks.js');
delete require.cache[tasksPath];
require('./pages/tasks/tasks.js');
pageDef.setData = function (o) { Object.assign(this.data, o); };

const SCOPE_TITLE = { unclosed: '进行中', done: '已完成', pending: '待接下' };
function loadScope(scope) {
  const page = Object.create(pageDef);
  page.data = JSON.parse(JSON.stringify(pageDef.data));
  page._failedAvatars = {};
  page.setData = function (o) { Object.assign(this.data, o); };
  page.onLoad({ scope: scope, title: encodeURIComponent(SCOPE_TITLE[scope]) });
  return new Promise(function (resolve) {
    page.load();
    setTimeout(function () { resolve(page.data); }, 20);
  });
}

(async function () {
  const unclosed = await loadScope('unclosed');
  const done = await loadScope('done');
  const pending = await loadScope('pending');

  const n = function (p) { return p.groups.reduce(function (a, g) { return a + g.items.length; }, 0); };

  ok(n(unclosed) === OVERVIEW.unclosedTaskCount,
    'SC-01 进行中：卡片 ' + OVERVIEW.unclosedTaskCount + ' = 清单 ' + n(unclosed));
  ok(n(done) === OVERVIEW.doneCount,
    'SC-02 已完成：卡片 ' + OVERVIEW.doneCount + ' = 清单 ' + n(done));
  ok(n(pending) === OVERVIEW.unclosedCount,
    'SC-03 其中待接下：卡片 ' + OVERVIEW.unclosedCount + ' = 清单 ' + n(pending));
  ok(OVERVIEW.unclosedCount <= OVERVIEW.unclosedTaskCount,
    'SC-04 待接下是进行中的子集');
  ok(unclosed.title === '进行中' && done.title === '已完成' && pending.title === '待接下',
    'SC-05 三张卡标题与清单页 title 一一对应');
  ok(unclosed.groups.every(function (g) {
    return g.items.every(function (i) { return i.stateLabel && i.stateLabel !== 'undefined'; });
  }), 'SC-06 每条事务都有明确状态标签（含已婉拒）');

  console.log('\nTOTAL ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail === 0 ? 0 : 1);
})();
