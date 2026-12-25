// 家序 · 首页概览「到期提示条」定向测试（P0 端内）
// 运行：node _test_index_remind.js
// 覆盖：countDueSummary 纯函数 / 首页 loadAll 集成（dueBanner + 四卡契约不回归）/ goDueBanner 跳转 / wxml+wxss 契约

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}
function eq(a, b, name) { ok(a === b, name + '（期望 ' + b + '，实际 ' + a + '）'); }

// 固定时钟：本用例用 Date.now() 构造「今日待办」，真实时间过了 23:00 后
// todayTaskTs = Math.min(now+1h, 今天23:00-1min) 会被压到过去 → 今日误判为逾期（IDX-01/02）。
// 锁定到本文件 NOW 常量（2026-06-17 15:00），纯内存测试无副作用。
Date.now = function () { return new Date(2026, 5, 17, 15, 0, 0).getTime(); };

const fs = require('fs');
const path = require('path');
const remind = require('./utils/remind');

// ==================== [1] countDueSummary 纯函数 ====================
console.log('--- [1] countDueSummary 纯函数 ---');
const NOW = new Date(2026, 5, 17, 15, 0, 0).getTime(); // 2026-06-17 15:00 周三
const dayAgo = NOW - 86400000;
const todayLate = new Date(2026, 5, 17, 23, 30, 0).getTime();
const todayEarly = new Date(2026, 5, 17, 9, 0, 0).getTime();
const tomorrow = NOW + 86400000;

const s1 = remind.countDueSummary([
  { state: 'pending', dueAt: dayAgo },       // 逾期（昨天）
  { state: 'pending', dueAt: todayEarly },   // 逾期（今天已过）
  { state: 'pending', dueAt: todayLate },    // 今日待办（今天未到）
  { state: 'pending', dueAt: tomorrow },     // 明天，不计
  { state: 'done', dueAt: dayAgo },          // 完成，不计
  { state: 'pending', dueAt: 0 },            // 无时间，不计
  null,                                      // 脏数据，不计
], NOW);
eq(s1.overdue, 2, 'CS-01 逾期 2 项（昨天 + 今天已过）');
eq(s1.today, 1, 'CS-02 今日待办 1 项（今天未到）');
ok(s1.earliest === dayAgo, 'CS-03 earliest = 最早逾期时间');

const s2 = remind.countDueSummary([{ state: 'pending', dueAt: NOW }], NOW);
eq(s2.overdue, 1, 'CS-04 dueAt 恰等于 now 计入逾期（<=）');
const s3 = remind.countDueSummary([], NOW);
eq(s3.overdue, 0, 'CS-05 空数组 overdue=0');
eq(s3.today, 0, 'CS-06 空数组 today=0');
eq(s3.earliest, 0, 'CS-07 空数组 earliest=0');
const tonightA = new Date(2026, 5, 17, 22, 30, 0).getTime();
const tonightB = new Date(2026, 5, 17, 23, 15, 0).getTime();
const s4 = remind.countDueSummary([
  { state: 'pending', dueAt: tonightB, title: 'A' },
  { state: 'pending', dueAt: tonightA, title: 'B' },
], NOW);
ok(s4.today === 2 && s4.earliest === tonightA, 'CS-08 earliest 取今日最早一条');

// ==================== [2] 首页 loadAll 集成 ====================
console.log('--- [2] 首页 loadAll 集成 ---');
let mem = { jiashi_mode_v1: 'demo' };
let navUrl = '';
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast() {}, showModal() {},
  request(o) { if (o && o.fail) o.fail({ errMsg: 'stub' }); },
  navigateTo(o) { navUrl = o && o.url || ''; },
  switchTab() {}, reLaunch() {}, stopPullDownRefresh() {},
};

const nowReal = Date.now();
const todayEndReal = new Date(nowReal); todayEndReal.setHours(23, 0, 0, 0);
const todayTaskTs = Math.min(nowReal + 3600000, todayEndReal.getTime() - 60000);
let currentTasks = [
  { id: 'a1', title: '逾期证件', viewType: 'todo', state: 'pending', assignee: '我', dueAt: nowReal - 86400000 },
  { id: 'a2', title: '今日体检', viewType: 'todo', state: 'pending', assignee: '我', dueAt: todayTaskTs },
  { id: 'a3', title: '明日开会', viewType: 'todo', state: 'pending', assignee: '我', dueAt: nowReal + 172800000 },
  { id: 'a4', title: '已完成', viewType: 'done', state: 'done', assignee: '我', dueAt: nowReal - 86400000 },
];
const members = [{ id: 'm1', name: '我', color: '#3157d5', avatarUrl: '', avatarKey: '', isMe: true }];
const mockStore = {
  isDemoMode() { return true; },
  guideState() { return 'done'; },
  listMembers() { return Promise.resolve(members); },
  createTaskStore() { return { list() { return Promise.resolve({ data: currentTasks, error: null }); } }; },
  sortByDue(arr) { return arr.slice().sort(function (a, b) { return (a.dueAt || 0) - (b.dueAt || 0); }); },
  dueTextOf() { return ''; },
  guardError() { return false; },
};
const storePath = require.resolve('./utils/store.js');
require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: mockStore };

let pageCfg = null;
global.Page = function (cfg) { pageCfg = cfg; };
const indexPath = require.resolve('./pages/index/index.js');
delete require.cache[indexPath];
require('./pages/index/index.js');

function newPage() {
  const page = Object.create(pageCfg);
  page.data = JSON.parse(JSON.stringify(pageCfg.data));
  page.setData = function (o) { Object.assign(this.data, o); };
  return page;
}

function runLoadAll(tasks) {
  return new Promise(function (resolve) {
    currentTasks = tasks;
    const p = newPage();
    p.loadAll();
    setTimeout(function () { resolve(p); }, 30);
  });
}

(async function () {
  const p1 = await runLoadAll(currentTasks);
  eq(p1.data.dueBanner.overdue, 1, 'IDX-01 首页逾期 1 项');
  eq(p1.data.dueBanner.today, 1, 'IDX-02 首页今日 1 项');
  ok(p1.data.dueBanner.text.indexOf('逾期 1 项') !== -1 && p1.data.dueBanner.text.indexOf('今日 1 项') !== -1,
    'IDX-03 提示文案含逾期与今日');
  // 四卡契约不回归
  eq(p1.data.unclosedTaskCount, 3, 'IDX-04 进行中仍为 3（四卡契约不回归）');
  eq(p1.data.doneCount, 1, 'IDX-05 已完成仍为 1');
  eq(p1.data.memberCount, 1, 'IDX-06 家人数仍为 1');

  const p2 = await runLoadAll([{ id: 'x', title: '明天', viewType: 'todo', state: 'pending', dueAt: nowReal + 172800000 }]);
  ok(p2.data.dueBanner === null, 'IDX-07 无到期项时 dueBanner=null（提示条不显示）');

  const p3 = await runLoadAll([{ id: 'y', title: '仅今日', viewType: 'todo', state: 'pending', dueAt: todayTaskTs }]);
  eq(p3.data.dueBanner.overdue, 0, 'IDX-08 仅今日时逾期=0');
  eq(p3.data.dueBanner.text, '今日 1 项', 'IDX-09 仅今日文案');
  p3.goDueBanner();
  ok(navUrl.indexOf('/pages/tasks/tasks?scope=unclosed') !== -1, 'IDX-10 goDueBanner 跳进行中清单');

  // ==================== [3] wxml + wxss 契约 ====================
  console.log('--- [3] wxml + wxss 契约 ---');
  const wxml = fs.readFileSync(path.join(__dirname, 'pages/index/index.wxml'), 'utf8');
  ok(wxml.indexOf('bindtap="goDueBanner"') !== -1, 'IDX-11 wxml 绑定 goDueBanner');
  ok(['dueBanner.title', 'dueBanner.count', 'dueBanner.sub'].every(function (k) { return wxml.indexOf(k) !== -1; }), 'IDX-12 wxml 渲染 dueBanner.title/count/sub');
  ok(p1.data.dueBanner.text.indexOf('逾期 1 项') !== -1, 'IDX-12b dueBanner.text 兼容字段保留');
  ok(/^\d+ 条$/.test(p1.data.dueBanner.count), 'IDX-12c count 为「N 条」格式');
  ok(p1.data.dueBanner.sub.indexOf('今日 1 条') !== -1, 'IDX-12d sub 含今日分层');
  eq(p3.data.dueBanner.title, '今日提醒', 'IDX-12e 仅今日时标题为今日提醒');
  eq(p3.data.dueBanner.count, '1 条', 'IDX-12f 仅今日时 count=1 条');
  ok(wxml.indexOf('class="due-banner"') !== -1, 'IDX-13 wxml 使用独立 due-banner 类名');
  const wxss = fs.readFileSync(path.join(__dirname, 'pages/index/index.wxss'), 'utf8');
  ok(wxss.indexOf('.due-banner {') !== -1, 'IDX-14 wxss 定义 due-banner 样式');
  const jsSrc = fs.readFileSync(path.join(__dirname, 'pages/index/index.js'), 'utf8');
  ok(jsSrc.indexOf("require('../../utils/remind')") !== -1, 'IDX-15 index.js 引入 remind 模块');
  ok(jsSrc.indexOf('countDueSummary') !== -1, 'IDX-16 index.js 调用 countDueSummary');

  console.log('');
  console.log(`首页到期提示条专项：${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
