// 退出演示确认层：点击链路回归（不依赖开发者工具，纯 Node 模拟 Page/wx）
// 校验点：
//  EXIT-01 横幅点击 → exitConfirm 置 true（自绘弹层出现，替代原生 showModal）
//  EXIT-02 「再想想」→ 弹层关闭，模式仍为 demo、数据仍在
//  EXIT-03 「退出并清空」→ 清 demo_* / 模式切 live / reLaunch 到 setup
//  EXIT-04 退出后 signOut 再调用不会抛错（幂等）
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

// ---------- mock 小程序运行时 ----------
const storage = { jiashi_mode_v1: 'demo', jiashi_onboarding_v1: true };
const calls = { reLaunch: [], toast: [] };
global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k]; },
  setStorageSync: function (k, v) { storage[k] = v; },
  removeStorageSync: function (k) { delete storage[k]; },
  showToast: function (o) { calls.toast.push(o.title); },
  reLaunch: function (o) { calls.reLaunch.push(o.url); if (o.success) o.success(); },
  navigateTo: function () {},
  switchTab: function () {},
  setNavigationBarTitle: function () {},
  request: function () {},
  getSystemInfoSync: function () { return { platform: 'devtools', windowWidth: 375 }; },
};
let conf = null;
global.Page = function (c) { conf = c; };
global.getApp = function () { return { globalData: {} }; };
global.Component = function () {};

require('./pages/index/index.js');
ok(!!conf, 'INIT 首页 Page 配置已注册');

const page = Object.assign({}, conf);
page.data = JSON.parse(JSON.stringify(conf.data));
page.setData = function (patch) {
  Object.keys(patch).forEach(function (k) { page.data[k] = patch[k]; });
};

// ---------- 用例 ----------
ok(page.data.exitConfirm === false, 'EXIT-00 初始不显示确认层');
ok(typeof page.exitDemo === 'function', 'EXIT-00b exitDemo 存在');
ok(typeof page.confirmExitClear === 'function', 'EXIT-00c confirmExitClear 存在');
ok(typeof page.confirmExitKeep === 'function', 'EXIT-00d confirmExitKeep 存在');
ok(typeof page.cancelExitDemo === 'function', 'EXIT-00d cancelExitDemo 存在');

page.exitDemo();
ok(page.data.exitConfirm === true, 'EXIT-01 点击后确认层出现（不依赖 wx.showModal）');

page.cancelExitDemo();
ok(page.data.exitConfirm === false, 'EXIT-02a 再想想 → 弹层关闭');
ok(storage.jiashi_mode_v1 === 'demo', 'EXIT-02b 取消后仍为演示模式');

// 造一份 demo 数据，验证确认后被清空
storage.demo_tasks_v1 = [{ id: '1', title: '示例' }];
storage.demo_seeded_v1 = true;
page.exitDemo();
page.confirmExitClear();

// _leaveDemo 内部走 Promise 微任务，等一拍再断言
setTimeout(function () {
  const reLaunched = calls.reLaunch[calls.reLaunch.length - 1];
  ok(page.data.exitConfirm === false, 'EXIT-03a 确认后弹层关闭');
  ok(storage.jiashi_mode_v1 === 'live', 'EXIT-03b 模式切回 live');
  ok(!storage.demo_tasks_v1 && !storage.demo_seeded_v1, 'EXIT-03c demo_* 数据已清空');
  ok(!!reLaunched && reLaunched.indexOf('/pages/setup/setup') !== -1, 'EXIT-03d 跳转到正式入口 setup', reLaunched);
  ok(calls.toast.length > 0, 'EXIT-03e 有明确的退出反馈', JSON.stringify(calls.toast));

  // 幂等：正式模式下再次退出不应抛错
  let threw = false;
  try {
    const store = require('./utils/store');
    const r = store.signOut();
    ok(!!r && typeof r.then === 'function', 'EXIT-04a 正式模式 signOut 返回 Promise');
  } catch (e) { threw = true; }
  ok(!threw, 'EXIT-04b 退出后重复调用不抛错');

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail > 0) process.exit(1);
}, 20);
