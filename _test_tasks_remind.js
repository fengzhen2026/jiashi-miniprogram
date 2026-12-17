// 家序 · tasks 页到期提醒横幅定向测试（P0 端内）
// 复用 _test_scope_counts 的 mock store 契约，不触网、不依赖开发者工具。
// 运行：node _test_tasks_remind.js

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}
const fs = require('fs');
const path = require('path');
const remind = require('./utils/remind');
const TS = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm, 0, 0).getTime();

// 固定时间：2026-06-12 周五 21:35（周五 21:00 已到点，周末未到）
const NOW = TS(2026, 6, 12, 21, 35);
const RealDateNow = Date.now;
Date.now = function () { return NOW; };

global.wx = {
  getStorageSync() { return ''; }, setStorageSync() {}, removeStorageSync() {},
  showToast() {}, navigateTo() {}, switchTab() {}, stopPullDownRefresh() {},
};

// 任务：周末接送（D 类，前30分钟→迁移到周五21:00，已到点）、
//       旧数据无 remind 的任务（不报错、不出提醒）、已完成任务（不出提醒）
const TASKS = [
  { id: 'r1', title: '周六8点接朵朵放学', viewType: 'todo', state: 'pending', assignee: '爸爸', dueAt: TS(2026, 6, 13, 8, 0),
    remind: remind.initRemind('周六8点接朵朵放学') },
  { id: 'r2', title: '只记一笔无提醒', viewType: 'todo', state: 'pending', assignee: '妈妈', dueAt: TS(2026, 6, 13, 10, 0) },
  { id: 'r3', title: '已完成接送', viewType: 'done', state: 'done', assignee: '妈妈', dueAt: TS(2026, 6, 10, 8, 0),
    remind: remind.initRemind('接送') },
];
const mockStore = {
  createTaskStore() { return { list() { return Promise.resolve({ data: TASKS, error: null }); } }; },
  listMembers() { return Promise.resolve([]); },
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

function load(scope) {
  const page = Object.create(pageDef);
  page.data = JSON.parse(JSON.stringify(pageDef.data));
  page._failedAvatars = {};
  page.setData = function (o) { Object.assign(this.data, o); };
  page.onLoad({ scope: scope });
  return new Promise(function (resolve) {
    page.load();
    setTimeout(function () { resolve(page.data); }, 20);
  });
}

(async function () {
  const unclosed = await load('unclosed');
  const done = await load('done');

  // 1. 横幅：仅进行中页、只统计到点未触达级别
  ok(!!unclosed.remindBanner, 'TR-01 进行中页生成提醒横幅');
  ok(unclosed.remindBanner.count === 1, 'TR-02 仅 1 项到点（旧数据无 remind 不算、已完成不算）');
  ok(unclosed.remindBanner.first.id === 'r1', 'TR-03 横幅首条指向接送任务');
  ok(unclosed.remindBanner.first.label === '前30分钟', 'TR-04 到点级别=前30分钟');
  ok(unclosed.remindBanner.preview.indexOf('接朵朵') !== -1, 'TR-05 摘要含任务标题');
  ok(done.remindBanner === null, 'TR-06 已完成页不展示横幅');

  // 2. 卡片标签：到点任务带标签，旧数据/已完成不带
  const items = unclosed.groups[0].items;
  const byId = {};
  items.forEach(function (it) { byId[it.id] = it; });
  ok(byId.r1 && byId.r1.remindLabel === '前30分钟', 'TR-07 到点任务卡显示提醒级别');
  ok(byId.r2 && !byId.r2.remindLabel, 'TR-08 旧数据任务卡无提醒标签');
  ok(byId.r1 && byId.r1.overdue === false, 'TR-09 未到期任务不算逾期');

  // 3. 结构契约（WXML 已绑定横幅与标签，样式存在）
  const wxml = fs.readFileSync(path.join(__dirname, 'pages/tasks/tasks.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(__dirname, 'pages/tasks/tasks.wxss'), 'utf8');
  ok(wxml.indexOf('remindBanner.count') !== -1, 'TR-10 WXML 绑定横幅数量');
  ok(wxml.indexOf('item.remindLabel') !== -1, 'TR-11 WXML 绑定卡片提醒标签');
  ok(wxml.indexOf('bindtap="goRemindDetail"') !== -1 &&
    typeof pageDef.goRemindDetail === 'function',
    'TR-12 横幅绑定 goRemindDetail 跳转首个提醒任务');
  ok(wxss.indexOf('.remind-banner') !== -1 && wxss.indexOf('.task-remind') !== -1, 'TR-13 样式已补齐');

  Date.now = RealDateNow;
  console.log('\nTOTAL ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail === 0 ? 0 : 1);
})();
