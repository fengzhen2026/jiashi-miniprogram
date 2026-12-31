// 家序 · tasks 页「已完成 · 历史期次归档」页面级定向测试
// 复用 _test_tasks_remind 的 mock store 契约，不触网、不依赖开发者工具。
// 运行：node _test_tasks_archive.js
let pass = 0, fail = 0;
function ok(c, n) { if (c) { pass++; } else { fail++; console.log('FAIL ' + n); } }
global.wx = { getStorageSync() { return ''; }, setStorageSync() {}, removeStorageSync() {}, showToast() {}, navigateTo() {}, switchTab() {}, stopPullDownRefresh() {} };
const D = 86400000, T0 = 1760000000000;
const TASKS = [
  { id: 'h1', title: '还房贷', viewType: 'done', state: 'done', seriesId: 's1', dueAt: T0, assignee: '爸爸' },
  { id: 'h2', title: '还房贷', viewType: 'done', state: 'done', seriesId: 's1', dueAt: T0 + 30 * D, assignee: '爸爸' },
  { id: 'h3', title: '还房贷', viewType: 'done', state: 'done', seriesId: 's1', dueAt: T0 + 60 * D, assignee: '爸爸' },
  { id: 'n1', title: '修水龙头', viewType: 'done', state: 'done', dueAt: T0 + 5 * D, assignee: '妈妈' },
  { id: 'o1', title: '正在办', viewType: 'todo', state: 'active', assignee: '妈妈', dueAt: T0 + 70 * D },
];
const mockStore = {
  createTaskStore() { return { list() { return Promise.resolve({ data: TASKS, error: null }); } }; },
  listMembers() { return Promise.resolve([]); },
  groupByDue(a) { return [{ key: 'all', label: '全部', items: a }]; },
  dueTextOf() { return '2026-11-04'; },
  guardError() { return false; },
};
const sp = require.resolve('./utils/store.js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: mockStore };
let pageDef = null;
global.Page = function (o) { pageDef = o; };
require('./pages/tasks/tasks.js');
function load(scope) {
  const page = Object.create(pageDef);
  page.data = JSON.parse(JSON.stringify(pageDef.data));
  page._failedAvatars = {};
  page.setData = function (o) { Object.assign(this.data, o); };
  page.onLoad({ scope: scope });
  return new Promise(function (r) { page.load(); setTimeout(function () { r(page); }, 20); });
}
(async function () {
  const p = await load('done');
  const gs = p.data.groups;
  ok(gs.length === 2, 'TA-01 已完成页=主分组+历史期次组');
  const main = gs[0], hist = gs[1];
  ok(main.items.map(function (i) { return i.id; }).join(',') === 'h3,n1', 'TA-02 平铺区=最新一期+单次任务');
  ok(hist.key === 'history' && hist.collapsed === true, 'TA-03 历史组默认折叠');
  ok(hist.count === 2, 'TA-04 历史组 count 只算归档期次');
  ok(hist.items.length === 3, 'TA-05 组内=1 系列头+2 归档条目');
  ok(hist.items[0].isHead === true && hist.items[0].headTitle === '还房贷' && /已归档 2 期/.test(hist.items[0].headMeta), 'TA-06 系列头文案正确');
  ok(hist.items[1].id === 'h2' && hist.items[1].archiveTag === '历史期次', 'TA-07 归档条目按 dueAt 倒序并带标签');
  ok(hist.foldHint.indexOf('已归档 2 期') === 0, 'TA-08 折叠提示文案');
  p.toggleGroup({ currentTarget: { dataset: { key: 'history' } } });
  ok(p.data.expandedHistory === true && p.data.groups[1].collapsed === false, 'TA-09 点击展开生效');
  p.toggleGroup({ currentTarget: { dataset: { key: 'history' } } });
  ok(p.data.expandedHistory === false && p.data.groups[1].collapsed === true, 'TA-10 再点收起生效');
  const p0 = await load('unclosed');
  ok(p0.data.groups.every(function (g) { return g.key !== 'history'; }), 'TA-11 进行中页无历史组');
  console.log(`tasks 归档页专项：${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
