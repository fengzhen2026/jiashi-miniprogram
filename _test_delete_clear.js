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
const calls = { modal: [], toast: [], navigateTo: [], redirectTo: [], navigateBack: [], switchTab: [], removed: [], restored: [], purged: [] };
let modalHandler = null;
let removeError = null;
let recycleItems = [];

global.wx = {
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function (o) { calls.toast.push(o.title); },
  showModal: function (o) {
    calls.modal.push(o);
    if (!o.success) return;
    if (modalHandler) modalHandler(o);
    else o.success({ confirm: false, cancel: true });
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
      remove: function (id) {
        calls.removed.push(id);
        if (removeError) return Promise.resolve({ data: null, error: removeError });
        currentTask = null;
        return Promise.resolve({ data: { removed: 1 }, error: null });
      },
      listDeleted: function () { return Promise.resolve({ data: recycleItems, error: null }); },
      restore: function (id) { calls.restored.push(id); return Promise.resolve({ data: { restored: 1 }, error: null }); },
      purge: function (id) { calls.purged.push(id); return Promise.resolve({ data: { purged: 1 }, error: null }); },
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

// 天气模块 stub：详情页的天气分支不发真实请求，只验证调用参数与渲染/纠错结果。
const weatherCalls = [];
let weatherNext = { text: '', reason: 'failed', candidates: [] };
const weatherStub = {
  getTripWeather: function (city, date, opts) {
    weatherCalls.push({ city: city, date: date, opts: opts });
    return Promise.resolve(weatherNext);
  },
  dateLabelMd: function (ts) {
    const d = new Date(ts);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  },
  stripCitySuffix: function (name) {
    return String(name || '').trim()
      .replace(/.{0,2}(?:机场|航站楼|火车站|高铁站|车站|酒店|宾馆|校区|仓库)$/, '')
      .trim();
  },
};
const weatherPath = require.resolve(path.join(appDir, 'utils', 'weather.js'));
const weatherModule = new Module(weatherPath);
weatherModule.filename = weatherPath;
weatherModule.loaded = true;
weatherModule.exports = weatherStub;
require.cache[weatherPath] = weatherModule;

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
  calls.redirectTo.length = 0;
  removeError = null;

  // 取消 → 不删除
  modalHandler = function (o) { o.success({ confirm: false, cancel: true }); };
  page.removeTask();
  await wait(20);
  ok(calls.modal.length === 1, 'DEL-01a 删除弹一次确认', calls.modal.length);
  ok(calls.modal[0].content.indexOf('回收站') !== -1 && calls.modal[0].content.indexOf('30') !== -1,
    'DEL-01b 文案含回收站与 30 天可恢复', calls.modal[0].content);
  ok(calls.removed.length === 0, 'DEL-01c 取消后不删除', calls.removed.length);

  // 确认 → 软删除成功弹回执（不立即返回）
  modalHandler = function (o) { o.success({ confirm: true, cancel: false }); };
  page.removeTask();
  await wait(30);
  ok(calls.removed.length === 1 && calls.removed[0] === 't1', 'DEL-02a 确认后执行删除', calls.removed);
  ok(page.data.deleteDoneVisible === true, 'DEL-02b 删除成功后弹回执层（含回收站入口）', page.data.deleteDoneVisible);
  ok(calls.navigateBack.length === 0, 'DEL-02c 回执层出现前不自动返回', calls.navigateBack.length);

  // 回执：去回收站用 redirectTo，避免返回落到失效详情页
  page.goRecycleFromDelete();
  ok(calls.redirectTo.length === 1 && calls.redirectTo[0].indexOf('recycle') !== -1,
    'DEL-03 去回收站跳转正确', calls.redirectTo);
  ok(page.data.deleteDoneVisible === false, 'DEL-03b 跳转后关闭回执层', page.data.deleteDoneVisible);

  // 回执：返回按钮触发 navigateBack
  page.data.deleteDoneVisible = true;
  calls.navigateBack.length = 0;
  page.backAfterDelete();
  ok(calls.navigateBack.length === 1, 'DEL-04 返回按钮回到上一页', calls.navigateBack.length);

  // 失败提示带真实原因（不再固定「删除失败」）
  currentTask = { id: 't1', title: '要删的事', state: 'active', viewType: 'todo', assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family', dueAt: 0, dueText: '', repeat: '', logs: [] };
  page.data.task = currentTask;
  page.data.taskId = 't1';
  page.data.deleteDoneVisible = false;
  removeError = { code: 'NO_FAMILY', message: '请先创建或加入家庭' };
  calls.modal.length = 0;
  modalHandler = function (o) { o.success({ confirm: true, cancel: false }); };
  page.removeTask();
  await wait(30);
  ok(calls.modal.length === 2 && calls.modal[1].title === '删除失败'
    && calls.modal[1].content.indexOf('请先创建或加入家庭') !== -1,
    'DEL-05 失败提示展示 r.error.message', calls.modal[1] && calls.modal[1].content);
  ok(page.data.deleteDoneVisible === false, 'DEL-05b 失败不弹成功回执', page.data.deleteDoneVisible);
  removeError = null;
  calls.redirectTo.length = 0;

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

  // ===== 目的地天气：旧数据回填、纠错开关、多候选 =====
  function tripTask(patch) {
    return Object.assign({
      id: 'tw1', title: '行程', state: 'active', viewType: 'todo',
      assignee: '爸爸', assigneeId: 'u1', visibility: 'core_family',
      dueAt: 0, dueText: '', repeat: '', logs: [], rawText: '',
      trip: null, tripDate: 0, tripWeatherOff: false,
    }, patch || {});
  }
  const TW_DATE = new Date(2026, 11, 17).getTime();

  // TRIP-01 多时间锚点：只读回填不能把订票截止日当出行日，也不许因 Date 误传而抛错
  weatherCalls.length = 0;
  weatherNext = { text: '', reason: 'failed', candidates: [] };
  let tw = tripTask({ id: 'tw1', rawText: '周五前订机票，周一飞广州' });
  page.data.task = tw;
  page.data.taskId = 'tw1';
  page._loadTripWeather(tw);
  await wait(30);
  ok(page.data.tripHint === '出行日待确认，暂不提示天气', 'TRIP-01a 多锚点提示待确认', page.data.tripHint);
  ok(weatherCalls.length === 0, 'TRIP-01b 未确定出行日不请求天气', weatherCalls.length);

  // TRIP-02 旧数据单一锚点：从原话回填 tripDate 并渲染天气
  weatherCalls.length = 0;
  weatherNext = { text: '🌧️ 中雨 12~18°', reason: 'ok', candidates: [] };
  tw = tripTask({ id: 'tw2', rawText: '后天从北京到广州的航班' });
  page.data.task = tw;
  page._loadTripWeather(tw);
  await wait(30);
  // 「后天」是相对日期，断言必须按运行当天动态计算，不能写死日历日。
  const afterTomorrow = new Date(Date.now() + 2 * 86400000);
  const expectMd = (afterTomorrow.getMonth() + 1) + '月' + afterTomorrow.getDate() + '日';
  ok(page.data.tripWeather.indexOf('广州 ' + expectMd) === 0, 'TRIP-02a 旧数据只读回填并渲染', page.data.tripWeather);
  ok(page.data.tripWeather.indexOf('中雨') !== -1, 'TRIP-02b 天气文案合并', page.data.tripWeather);
  ok(weatherCalls.length === 1 && weatherCalls[0].city === '广州', 'TRIP-02c 只请求一次且目的地正确', weatherCalls);

  // TRIP-03 用户关闭后不再请求
  weatherCalls.length = 0;
  tw = tripTask({ id: 'tw3', trip: { to: '广州', weatherOff: true }, tripDate: TW_DATE, tripWeatherOff: true });
  page.data.task = tw;
  page._loadTripWeather(tw);
  await wait(30);
  ok(weatherCalls.length === 0 && page.data.tripWeather === '', 'TRIP-03 关闭后天气整段隐藏', weatherCalls.length);

  // TRIP-04 手动纠错重新启用：city 后缀清洗 + jsonb 开关复位
  currentTask = tripTask({
    id: 't1', trip: { to: '广州', toId: '101280101', toAdm1: '广东省', weatherOff: true },
    tripDate: TW_DATE, tripWeatherOff: true,
  });
  page.data.task = currentTask;
  page.data.taskId = 't1';
  page.data.tripInput = '上海虹桥机场';
  weatherNext = { text: '', reason: 'failed', candidates: [] };
  page.onTripConfirm();
  await wait(30);
  ok(currentTask.trip.to === '上海', 'TRIP-04a 机场后缀被清洗', currentTask.trip);
  ok(currentTask.trip.weatherOff === false && currentTask.tripWeatherOff === false,
    'TRIP-04b 重新启用同时清掉两层开关', currentTask.trip);

  // TRIP-05 关闭这条天气：顶层与 jsonb 同时写入
  currentTask = tripTask({
    id: 't1', trip: { to: '广州', weatherOff: false }, tripDate: TW_DATE, tripWeatherOff: false,
  });
  page.data.task = currentTask;
  page.data.tripChoiceVisible = true;
  page.onDisableTripWeather();
  await wait(30);
  ok(currentTask.trip.weatherOff === true && currentTask.tripWeatherOff === true,
    'TRIP-05a 关闭写入两层开关', currentTask.trip);
  ok(page.data.tripChoiceVisible === false && page.data.tripWeather === '', 'TRIP-05b 关闭后立即收起并清空', page.data.tripChoiceVisible);

  // TRIP-06 多候选：点击候选写回 id / 省份，并立刻重查天气
  weatherCalls.length = 0;
  weatherNext = { text: '', reason: 'need_choice', candidates: [{ id: '210100000', adm1: '辽宁省', name: '朝阳' }] };
  tw = tripTask({ id: 'tw6', trip: { to: '朝阳' }, tripDate: TW_DATE });
  currentTask = tw;
  page.data.task = tw;
  page.data.taskId = 'tw6';
  page._loadTripWeather(tw);
  await wait(30);
  ok(page.data.tripHint.indexOf('多个城市') !== -1 && page.data.tripCandidates.length === 1,
    'TRIP-06a 同名城市交用户选择', page.data.tripHint);

  weatherNext = { text: '☀️ 晴 20°', reason: 'ok', candidates: [] };
  page.onPickTripCity({
    currentTarget: { dataset: { id: '210100000', adm: '辽宁省', name: '朝阳' } },
  });
  await wait(30);
  ok(tw.trip.toId === '210100000' && tw.trip.toAdm1 === '辽宁省', 'TRIP-06b 候选写回解析参数', tw.trip);
  ok(page.data.tripWeather.indexOf('晴') !== -1 && page.data.tripCandidates.length === 0,
    'TRIP-06c 选完立即重查并清候选', page.data.tripWeather);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
