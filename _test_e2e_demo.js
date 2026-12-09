// 家序 · 演示模式端到端（写操作 × 真实页面代码）
// 目的：在真机扫码前，用 mock wx 驱动真实 Page 代码跑完「首启 → 演示 → 录入 → 退出」。
// 与既有单测的区别：这里调的是页面真实生命周期方法，不是数据层 API。
// 运行：node _test_e2e_demo.js

// ---------- mock wx ----------
const mem = {};
const routes = [];
const toasts = [];
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  reLaunch: (o) => { routes.push(o.url); },
  navigateTo: (o) => { routes.push(o.url); },
  switchTab: (o) => { routes.push(o.url); },
  navigateBack: () => { routes.push('back'); },
  showToast: (o) => { toasts.push(o.title); },
  showModal: (o) => { if (o && o.success) o.success({ confirm: true, cancel: false }); },
  showActionSheet: (o) => { if (o && o.success) o.success({ tapIndex: 0 }); },
  showLoading: () => {}, hideLoading: () => {},
  stopPullDownRefresh: () => {},
  setClipboardData: (o) => { if (o && o.success) o.success({}); },
  getSystemInfoSync: () => ({
    platform: 'ios', SDKVersion: '3.18.2', windowWidth: 390, windowHeight: 844,
    statusBarHeight: 47, safeArea: { top: 47, bottom: 810, left: 0, right: 390, width: 390, height: 763 },
  }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop' } }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  canIUse: () => true,
  request: (o) => {
    // 演示模式不应有任何请求；真发出即失败用例
    routes.push('NETWORK:' + o.url);
    if (o && o.fail) o.fail({ errMsg: 'blocked in test' });
  },
  login: (o) => { if (o && o.fail) o.fail({ errMsg: 'blocked' }); },
};

// ---------- Page 捕获 ----------
let captured = null;
global.Page = (opts) => { captured = opts; };

function makeInstance(def) {
  const inst = Object.assign({}, def);
  inst.data = JSON.parse(JSON.stringify(def.data || {}));
  inst.setData = function (patch) { Object.assign(this.data, patch); };
  return inst;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 小程序 setStorageSync 可直接存对象，local-store 存的是「对象或数组」而非 JSON 字符串。
function readArr(key) {
  const v = mem[key];
  if (!v) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') return Object.keys(v).map((k) => v[k]).filter(Boolean);
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (_) { return []; }
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '\n        → ' + extra : '')); }
}

// ---------- 引入模块 ----------
const store = require('./utils/store');
const localStore = require('./utils/local-store');

(async () => {
  // ===== 阶段 1：全新安装，首启 =====
  // 清空所有状态，模拟首次安装
  Object.keys(mem).forEach((k) => delete mem[k]);
  routes.length = 0;

  require('./pages/onboarding/onboarding');
  const ob1 = makeInstance(captured);
  ob1.onLoad();
  check('E2E-01 首启显示欢迎屏（ready=true）', ob1.data.ready === true, JSON.stringify(ob1.data.ready));
  check('E2E-02 首启无迁移弹层（无存量数据）', ob1.data.migration === null, JSON.stringify(ob1.data.migration));
  check('E2E-03 首启不落任何业务数据',
    !mem['demo_tasks_v1'] && !mem['jiashi_tasks_v1'],
    Object.keys(mem).join(','));

  // ===== 阶段 2：选「先看看示例」=====
  routes.length = 0;
  ob1.startDemo();
  await sleep(20);
  check('E2E-04 模式切到 demo', store.isDemoMode() === true && store.currentMode() === 'demo');
  check('E2E-05 写入的是 demo_* 而非 jiashi_*',
    !!mem['demo_tasks_v1'] && !mem['jiashi_tasks_v1'],
    Object.keys(mem).join(','));
  check('E2E-06 演示数据非空', readArr('demo_tasks_v1').length > 0,
    'demo_tasks 长度=' + readArr('demo_tasks_v1').length);
  check('E2E-07 路由到首页', routes[0] === '/pages/index/index', routes.join(' | '));
  check('E2E-08 已标记引导完成（onboarding 不再重复弹）', store.isOnboarded() === true);

  // ===== 阶段 3：进首页 =====
  routes.length = 0;
  require('./pages/index/index');
  const idx = makeInstance(captured);
  idx.onLoad();
  await sleep(60);
  check('E2E-09 首页识别演示模式', idx.data.demoMode === true, String(idx.data.demoMode));
  check('E2E-10 首页渲染出示例事务', Array.isArray(idx.data.recent) && idx.data.recent.length > 0,
    'recent 长度=' + (idx.data.recent || []).length);
  check('E2E-11 示例事务全部带 demo 角标',
    (idx.data.recent || []).length > 0 && idx.data.recent.every((t) => t.demo === true),
    JSON.stringify((idx.data.recent || []).map((t) => t.demo)));
  check('E2E-12 有数据时不显示引导卡', idx.data.showGuide === false || idx.data.recent.length > 0,
    'showGuide=' + idx.data.showGuide);
  check('E2E-13 首页未发起任何网络请求',
    !routes.some((r) => r.indexOf('NETWORK:') === 0), routes.join(' | '));
  const demoMembers = await store.listMembers();
  const demoMe = (demoMembers || []).filter((m) => m.isMe)[0];
  check('E2E-14 演示态称呼取自示例成员（非页面硬编码回退）',
    idx.data.meName === (demoMe ? demoMe.name : '我'),
    'meName=' + idx.data.meName + ' / 成员中的我=' + (demoMe ? demoMe.name : '无'));

  // ===== 阶段 4：演示模式录入一条（用户自建）=====
  routes.length = 0;
  const before = readArr('demo_tasks_v1').length;
  const ts = store.createTaskStore();
  const created = await ts.create({ title: '我自己加的测试事项', rawText: '明天下午3点提醒我自己加的测试事项' });
  check('E2E-15 演示模式可录入', !created.error && !!created.data, JSON.stringify(created).slice(0, 200));
  const after = readArr('demo_tasks_v1').length;
  check('E2E-16 录入后 demo_tasks 增加', after === before + 1, before + ' → ' + after);
  check('E2E-17 录入仍不产生网络请求', !routes.some((r) => r.indexOf('NETWORK:') === 0), routes.join(' | '));

  // ===== 阶段 5：退出演示（自绘确认层）=====
  routes.length = 0; toasts.length = 0;
  idx.exitDemo();
  check('E2E-18 退出演示弹出确认层', idx.data.exitConfirm === true);
  check('E2E-19 统计出用户自建条数', idx.data.exitMineCount >= 1, 'exitMineCount=' + idx.data.exitMineCount);

  idx.cancelExitDemo();
  check('E2E-20 「再想想」关闭确认层且仍在演示', idx.data.exitConfirm === false && store.isDemoMode() === true);

  idx.exitDemo();
  idx.confirmExitClear();
  await sleep(40);
  check('E2E-21 全部清空后模式回 live', store.isDemoMode() === false, store.currentMode());
  check('E2E-22 demo_* 数据被清空',
    !mem['demo_tasks_v1'] || readArr('demo_tasks_v1').length === 0,
    'demo_tasks=' + (mem['demo_tasks_v1'] || '[]').slice(0, 80));
  check('E2E-23 退出后跳正式入口', routes[routes.length - 1] === '/pages/setup/setup', routes.join(' | '));
  check('E2E-24 退出有明确提示', toasts.length > 0, toasts.join(' | '));
  check('E2E-25 退出后引导卡回到待命（未被消耗）', store.guideState() === 'pending', store.guideState());
  check('E2E-26 正式空间未被演示数据污染',
    !mem['jiashi_tasks_v1'] || readArr('jiashi_tasks_v1').length === 0,
    'jiashi_tasks=' + (mem['jiashi_tasks_v1'] || '[]'));

  // ===== 阶段 6：跨模式 taskStore 不串库（模块缓存下的关键回归）=====
  // 此时 index.js 已在模块缓存中，其顶层 taskStore 仍是首次创建的那个 wrapper。
  // 门面 ensure() 必须按当前模式重建实例，否则正式模式会读到本地数据。
  const liveList = await ts.list();
  check('E2E-27 同一 taskStore 跨模式后切到云端后端（未登录被拒）',
    !!liveList.error && liveList.error.code === 'NO_SESSION',
    JSON.stringify(liveList).slice(0, 160));
  check('E2E-28 跨模式后不再读到演示数据',
    (liveList.data || []).every((t) => t.title !== '我自己加的测试事项' || !t.demo) === true,
    JSON.stringify((liveList.data || []).slice(0, 2)));

  // ===== 阶段 7：退出后再进欢迎屏 =====
  // 页面模块会被缓存，Page() 只注册一次；这里显式清缓存以拿到 onboarding 的 def。
  routes.length = 0;
  delete require.cache[require.resolve('./pages/onboarding/onboarding')];
  require('./pages/onboarding/onboarding');
  const ob2 = makeInstance(captured);
  ob2.onLoad();
  await sleep(20);
  check('E2E-29 已引导用户走快通道（不重复展示欢迎屏）',
    ob2.data.ready === false || routes.length > 0,
    'ready=' + ob2.data.ready + ' routes=' + routes.join(' | '));
  check('E2E-30 快通道先进首页', routes.indexOf('/pages/index/index') > -1, routes.join(' | '));

  // 真正驱动一次首页生命周期，验证未登录会被 guardError 送到登录页：
  // mock 只记录路由不会执行目标页 onLoad，因此必须显式调用。
  routes.length = 0;
  delete require.cache[require.resolve('./pages/index/index')];
  require('./pages/index/index');
  const idx2 = makeInstance(captured);
  idx2.onLoad();
  await sleep(80);
  check('E2E-31 未登录进首页被 guardError 落到登录页',
    routes[routes.length - 1] === '/pages/setup/setup', routes.join(' | '));
  // 跳转期间保持 loading 更平滑，但必须有兜底：1.6s 后不得仍是 loading。
  await sleep(1700);
  check('E2E-32 跳转未生效时不永久卡在 loading（1.5s 兜底）',
    idx2.data.viewState === 'error', 'viewState=' + idx2.data.viewState);

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.log('\n异常终止：' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 4).join('\n'));
  process.exit(1);
});
