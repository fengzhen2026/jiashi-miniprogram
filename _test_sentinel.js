// 家序 · 启动页哨兵回归
// 目的：证明「即使 app.json 首页被改回 setup，用户也不会被困在登录页」。
// 运行：node _test_sentinel.js

// ---------- 最小 wx mock（仅存储 + 路由，不发任何网络请求）----------
const mem = {};
const routeLog = [];
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  reLaunch: (o) => { routeLog.push(o.url); },
  switchTab: (o) => { routeLog.push(o.url); },
  navigateTo: (o) => { routeLog.push(o.url); },
  getAccountInfoSync: () => ({ miniProgram: { appId: 'touristappid' } }),
  getSystemInfoSync: () => ({ platform: 'devtools' }),
  login: (o) => { if (o && o.fail) o.fail({ errMsg: 'mock' }); },
  showModal: () => {},
  showToast: () => {},
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  request: () => {},
};

// ---------- 捕获 Page 定义 ----------
let pageDef = null;
global.Page = (opts) => { pageDef = opts; };

const facade = require('./utils/store');
require('./pages/setup/setup');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

function runOnLoad() {
  routeLog.length = 0;
  const inst = {
    data: JSON.parse(JSON.stringify(pageDef.data || {})),
    setData(patch) { Object.assign(this.data, patch); },
  };
  pageDef.onLoad.call(inst);
  return { inst, routes: routeLog.slice() };
}

// ---------- 用例 1：未引导（全新安装）------------
facade.setMode('live');
mem['jiashi_onboarding_v1'] = false;
(() => {
  const { inst, routes } = runOnLoad();
  check('SEN-01 未引导 → 被送回欢迎屏', routes.indexOf('/pages/onboarding/onboarding') === 0, JSON.stringify(routes));
  check('SEN-02 未引导 → 不留在登录页', routes.indexOf('/pages/setup/setup') === -1, JSON.stringify(routes));
  check('SEN-03 已置 _redirected 标记', inst._redirected === true);
  check('SEN-04 未引导不放行云端 bootstrap', (() => {
    routeLog.length = 0;
    pageDef.bootstrap.call(inst);
    return routeLog.length === 0;
  })());
})();

// ---------- 用例 2：演示模式（已引导）------------
mem['jiashi_onboarding_v1'] = true;
facade.setMode('demo');
(() => {
  const { routes } = runOnLoad();
  check('SEN-05 演示模式 → 被送回欢迎屏（再由 routeByMode 进首页）', routes[0] === '/pages/onboarding/onboarding', JSON.stringify(routes));
})();

// ---------- 用例 3：正式模式已引导（正常路径）------------
facade.setMode('live');
mem['jiashi_onboarding_v1'] = true;
(() => {
  const { inst, routes } = runOnLoad();
  check('SEN-06 正式+已引导 → 不拦截，留在登录页', routes.length === 0, JSON.stringify(routes));
  check('SEN-07 正常路径生成 6 位邀请码', !!inst.data.inviteCode && inst.data.inviteCode.length === 6, inst.data.inviteCode);
  check('SEN-08 正常路径未置 _redirected', !inst._redirected);
})();

// ---------- 用例 4：回退开关关闭时不可被演示态困住 ----------
const config = require('./utils/config');
if (config.DEMO_MODE_ENABLED) {
  mem['jiashi_mode_v1'] = 'live';
  mem['jiashi_onboarding_v1'] = true;
  (() => {
    const { routes } = runOnLoad();
    check('SEN-09 开关开启+正式已引导 → 零跳转', routes.length === 0, JSON.stringify(routes));
  })();
}

(function () {
  // 口播防混守卫：生成侧字符集必须排除 I/O/0/1（存量老码不受影响——校验走宽口径 A-Z0-9）
  const CH = require('./utils/setup-preset').INVITE_CHARS;
  check('SEN-10 邀请码字符集 32 位且排除易混字符 I/O/0/1',
    CH.length === 32 && ['I', 'O', '0', '1'].every(function (c) { return CH.indexOf(c) === -1; }) && /^[A-HJ-NP-Z2-9]+$/.test(CH), CH);
})();

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail === 0 ? 0 : 1);
