// 导入进度条：回归用例（Node 模拟 wx / Page，逐条串行写入的真实进度）
// 校验点：
//  PRG-01 打开弹层时进度归零
//  PRG-02 写入过程中 importDone 单调递增，与成功条数一致
//  PRG-03 importPercent 单调不减，且不超过 100
//  PRG-04 全部成功 → 100%，弹层关闭，清单清空
//  PRG-05 部分失败 → 失败数可视化，失败项回写清单可重试
//  PRG-06 写入中点击「丢弃」无效（防止清单被消费造成半途丢数据）
const storage = {};
const calls = { toast: [], setDataLog: [] };
global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k]; },
  setStorageSync: function (k, v) { storage[k] = v; },
  removeStorageSync: function (k) { delete storage[k]; },
  showToast: function (o) { calls.toast.push(o.title); },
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
const facade = require('./utils/store');

require('./pages/setup/setup.js');
const page = Object.assign({}, conf);
page.data = JSON.parse(JSON.stringify(conf.data));
page.setData = function (patch) {
  Object.keys(patch).forEach(function (k) { page.data[k] = patch[k]; });
  if (patch.importDone !== undefined || patch.importPercent !== undefined) {
    calls.setDataLog.push({
      done: patch.importDone,
      fail: patch.importFail,
      pct: patch.importPercent,
      busy: page.data.importBusy,
    });
  }
};

// ---------- mock 门面：3 条待导入，第 2 条写入失败 ----------
const pending = [
  { title: '周五接孩子', assignee: '爸爸', viewType: 'todo', state: 'pending', createdAt: 1 },
  { title: '交水电费', assignee: '妈妈', viewType: 'todo', state: 'pending', createdAt: 2 },
  { title: '买牛奶', assignee: '我', viewType: 'todo', state: 'pending', createdAt: 3 },
];
let pendingList = pending.slice();
let created = [];

facade.getPendingImport = function () { return pendingList.slice(); };
facade.savePendingImport = function (list) { pendingList = pendingList.concat(list || []); };
facade.clearPendingImport = function () { pendingList = []; };
facade.getFamilyContext = function () {
  return { familyId: 'fam-1', familyName: '我们的家', meId: 'u-me', meName: '爸爸' };
};
facade.listMembers = function () {
  return Promise.resolve([{ id: 'u-me', name: '爸爸' }, { id: 'u-mom', name: '妈妈' }]);
};
facade.createTaskStore = function () {
  let seq = 0;
  return {
    create: function (payload) {
      seq += 1;
      if (payload.title === '交水电费') {
        return Promise.resolve({ error: { code: 'X' } }); // 故意失败一条
      }
      created.push(payload);
      return Promise.resolve({ data: { id: 'cloud-' + seq } });
    },
  };
};

// ---------- 用例 ----------
page.maybeImportPending(facade.getFamilyContext());
ok(page.data.importOpen === true, 'PRG-00 有清单时弹层打开');
ok(page.data.importTotal === 3, 'PRG-01a 打开时已知总数 3', String(page.data.importTotal));
ok(page.data.importDone === 0 && page.data.importPercent === 0, 'PRG-01b 打开时进度归零');

// 写入中点击丢弃应无效
page.setData({ importBusy: true });
const before = pendingList.length;
page.skipImport();
ok(pendingList.length === before, 'PRG-06 写入中「丢弃」被拒绝，清单未被清空');
page.setData({ importBusy: false });

page.doImport();

setTimeout(function () {
  const log = calls.setDataLog;
  ok(log.length >= 3, 'PRG-02a 每条写入后都有进度刷新', String(log.length));

  let monoDone = true, monoPct = true, capped = true;
  for (let i = 1; i < log.length; i++) {
    if (log[i].done < log[i - 1].done) monoDone = false;
    if (log[i].pct < log[i - 1].pct) monoPct = false;
  }
  log.forEach(function (x) { if (x.pct > 100) capped = false; });
  ok(monoDone, 'PRG-02b 已导入数单调不减');
  ok(monoPct, 'PRG-03a 百分比单调不减');
  ok(capped, 'PRG-03b 百分比不超过 100');

  const last = log[log.length - 1];
  ok(last.pct === 100, 'PRG-04a 结束时进度 100%', JSON.stringify(last));
  ok(last.done === 2, 'PRG-04b 成功数 = 2（1 条失败）', String(last.done));
  ok(last.fail === 1, 'PRG-05a 失败数被可视化', String(last.fail));

  // 结束后的收尾（280ms 延时关闭 + 清单处理）
  setTimeout(function () {
    ok(page.data.importOpen === false, 'PRG-04c 完成后弹层关闭');
    ok(page.data.importBusy === false, 'PRG-04d 完成后再点导入可重新触发');
    ok(created.length === 2, 'PRG-04e 成功写入 2 条', String(created.length));
    ok(created[0].assigneeId === 'u-me', 'PRG-04f 负责人名映射到真实成员 id', created[0].assigneeId);
    ok(pendingList.length === 1 && pendingList[0].title === '交水电费', 'PRG-05b 失败项回写清单可重试', JSON.stringify(pendingList.map(function (t) { return t.title; })));
    ok(calls.toast.some(function (t) { return t.indexOf('待重试') !== -1; }), 'PRG-05c 结束提示含重试信息', JSON.stringify(calls.toast));

    console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
    if (fail > 0) process.exit(1);
  }, 400);
}, 120);
