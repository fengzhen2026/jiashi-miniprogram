// 演示数据保留与导入：回归用例（Node 模拟 wx / Page，不依赖开发者工具）
// 覆盖：seed 标记 → 自建计数 → 保留退出 → 待导入清单 → 全部清空 → 导入幂等
const storage = {};
global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k]; },
  setStorageSync: function (k, v) { storage[k] = v; },
  removeStorageSync: function (k) { delete storage[k]; },
  showToast: function () {},
  reLaunch: function () {},
  navigateTo: function () {},
  switchTab: function () {},
  setNavigationBarTitle: function () {},
  request: function () {},
  getSystemInfoSync: function () { return { platform: 'devtools' }; },
};
let conf = null;
global.Page = function (c) { conf = c; };
global.getApp = function () { return { globalData: {} }; };
global.Component = function () {};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

const localStore = require('./utils/local-store');
const store = require('./utils/store');

// ---------- 进入演示模式并生成内置示例 ----------
localStore.setMode('demo');
localStore.seedDemo();

const seeded = storage.demo_tasks_v1 || [];
ok(seeded.length === 6, 'IMP-01 内置示例 6 条', String(seeded.length));
ok(seeded.every(function (t) { return t.seed === true; }), 'IMP-02 内置示例全部带 seed 标记');
ok(seeded[0].id === 'seed-task-1' && seeded[5].id === 'seed-task-6', 'IMP-03 内置示例使用固定 id', seeded[0].id);
ok(localStore.countUserTasks() === 0, 'IMP-04 只有示例时自建计数为 0');

// ---------- 用户自建 2 条 ----------
seeded.push({ id: 'u1', title: '周五接孩子', assignee: '我', state: 'pending', viewType: 'todo', dueAt: 0, createdAt: 1 });
seeded.push({ id: 'u2', title: '交水电费', assignee: '妈妈', state: 'pending', viewType: 'todo', dueAt: 0, createdAt: 2 });
storage.demo_tasks_v1 = seeded;
ok(localStore.countUserTasks() === 2, 'IMP-05 自建 2 条被正确计数', String(localStore.countUserTasks()));

// ---------- 存量兼容：升级前写入的示例没有 seed 字段 ----------
storage.demo_tasks_v1 = [
  { id: 'x1', title: '交物业费', rawText: '物业费交一下', demo: true },
  { id: 'x2', title: '今天取快递', rawText: '今天取一下快递', demo: true },
];
ok(localStore.countUserTasks() === 0, 'IMP-05b 存量示例靠签名识别，不误算为用户自建', String(localStore.countUserTasks()));
storage.demo_tasks_v1 = seeded;

const extracted = localStore.extractUserTasks();
ok(extracted.length === 2, 'IMP-06 抽取只带自建、不带示例', String(extracted.length));
ok(extracted[0].title === '周五接孩子' && extracted[1].title === '交水电费', 'IMP-07 抽取内容正确');
ok(extracted[0].id === undefined, 'IMP-08 抽取不带本地 id（避免与云端冲突）');

// ---------- 待导入清单去重 ----------
localStore.clearPendingImport();
localStore.savePendingImport(extracted);
localStore.savePendingImport(extracted);
ok(localStore.getPendingImport().length === 2, 'IMP-09 重复保存不产生重复项', String(localStore.getPendingImport().length));

// ---------- 首页：N>0 → 保留并退出 ----------
require('./pages/index/index.js');
const page = Object.assign({}, conf);
page.data = JSON.parse(JSON.stringify(conf.data));
page.setData = function (patch) { Object.keys(patch).forEach(function (k) { page.data[k] = patch[k]; }); };

page.exitDemo();
ok(page.data.exitConfirm === true, 'IMP-10 点横幅打开确认层');
ok(page.data.exitMineCount === 2, 'IMP-11 确认层识别出 2 条自建', String(page.data.exitMineCount));

page.confirmExitKeep();
setTimeout(function () {
  ok(localStore.currentMode() === 'live', 'IMP-12 保留退出后切回正式模式');
  ok(!storage.demo_tasks_v1, 'IMP-13 示例数据已清空');
  ok(localStore.getPendingImport().length === 2, 'IMP-14 自建 2 条留在待导入清单', String(localStore.getPendingImport().length));

  // ---------- 全部清空分支 ----------
  localStore.setMode('demo');
  localStore.seedDemo();
  const d2 = storage.demo_tasks_v1;
  d2.push({ id: 'u3', title: '买牛奶', assignee: '我', state: 'pending', viewType: 'todo', dueAt: 0, createdAt: 3 });
  storage.demo_tasks_v1 = d2;
  localStore.clearPendingImport();

  page.confirmExitClear();
  setTimeout(function () {
    ok(localStore.currentMode() === 'live', 'IMP-15 全部清空后切回正式模式');
    ok(!storage.demo_tasks_v1, 'IMP-16 自建与示例一并清空');
    ok(localStore.getPendingImport().length === 0, 'IMP-17 清空分支不产生待导入清单');

    // ---------- 导入成功后清单清空（模拟 setup 行为） ----------
    localStore.savePendingImport([{ title: '周五接孩子', createdAt: 1 }]);
    localStore.clearPendingImport();
    ok(localStore.getPendingImport().length === 0, 'IMP-18 导入完成/放弃后清单可清空');

    console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
    if (fail > 0) process.exit(1);
  }, 30);
}, 30);
