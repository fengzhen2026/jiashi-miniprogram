// 家序 · 家庭档案 P0 定向测试（纯本地，不触网）
// 覆盖：A-1 kind 识别 / A-3 农历递推 / A-4 advanceDays 仅存 / A-8 缺列降级判定 / A-9 演示轨一致
// 运行：node _test_archive_p0.js

const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  getSystemInfoSync: () => ({ platform: 'ios', SDKVersion: '3.18.2' }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop' } }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  canIUse: () => true,
  request: (opt) => { setTimeout(() => { if (opt && opt.fail) opt.fail({ errMsg: 'offline' }); if (opt && opt.complete) opt.complete({}); }, 0); },
  login: (o) => { if (o && o.success) o.success({ code: 'mock' }); },
  showToast: () => {}, showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
};

const day = 86400000;
let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function at9(y, m, d) { return new Date(y, m - 1, d, 9, 0, 0).getTime(); }

const lunar = require('./utils/lunar');
const repeat = require('./utils/repeat');
const cloudStore = require('./utils/cloud-store');
const localStore = require('./utils/local-store');

// ---------- P1 农历生日递推（repeat.computeNextDue 第 4 参 lunar） ----------
// 农历 2026 年八月十五 → 公历？用 lunar 自己算期望值，不硬编码
const c26 = lunar.lunar2solar(2026, 8, 15, false);
const c27 = lunar.lunar2solar(2027, 8, 15, false);
const from = at9(c26.cYear, c26.cMonth, c26.cDay);
const want = at9(c27.cYear, c27.cMonth, c27.cDay);
ok(repeat.computeNextDue('每年', from, undefined, { lunarMonth: 8, lunarDay: 15 }) === want, 'P1a 农历八月十五 → 次年农历对应公历（不是公历同日）', { want, from });
ok(want !== from + 365 * day && want !== at9(c26.cYear + 1, c26.cMonth, c26.cDay), 'P1b 结果确实区别于公历 +12 月（防止恒等断言）');
const solarNext = repeat.computeNextDue('每年', from);
ok(solarNext === at9(c26.cYear + 1, c26.cMonth, c26.cDay), 'P1c 不传 lunar 时保持旧行为（公历同日）');
// 闰月缺失：isLeapMonth=true 但当年无该闰月 → 按平月，等于不传闰月
const leapSame = repeat.computeNextDue('每年', from, undefined, { lunarMonth: 8, lunarDay: 15, isLeapMonth: true });
ok(leapSame === want || leapSame > from, 'P1d 闰月生日缺闰月时仍返回合法未来日期（按平月）', leapSame);
ok(typeof leapSame === 'number' && leapSame > from, 'P1e 闰月分支不返回 0');
// 非年度规则不受 lunar 影响
const mFrom = at9(2026, 5, 10);
ok(repeat.computeNextDue('每月', mFrom, undefined, { lunarMonth: 8, lunarDay: 15 }) === repeat.computeNextDue('每月', mFrom), 'P1f 每月规则不吃 lunar 参数');
// 无农历字段时回退公历
ok(repeat.computeNextDue('每年', from, undefined, { lunarMonth: 0, lunarDay: 0 }) === solarNext, 'P1g lunarMonth=0 回退公历分支');

// ---------- P2 cloud-store 行映射（taskToRow / rowToTask） ----------
const row = cloudStore._taskToRow({
  title: '妈妈生日', dueAt: at9(2027, 2, 6), repeat: '每年',
  kind: 'birthday',
  meta: { relation: 'parent', calendarType: 'lunar', lunarMonth: 8, lunarDay: 15, isLeapMonth: false, advanceDays: 3 },
}, {});
ok(row.kind === 'birthday', 'P2a taskToRow 写 kind');
ok(row.meta && row.meta.lunarMonth === 8 && row.meta.lunarDay === 15 && row.meta.relation === 'parent', 'P2b taskToRow 写 meta');
ok(row.source_id === '' && row.source_seq === 0, 'P2c source_* 默认空值');
ok(row.repeat_rule === '每年', 'P2d repeat 仍按旧路径落 repeat_rule');

// 兼容：只传顶层生日字段（旧 collect / local-store 同构）也能生成 meta
const row2 = cloudStore._taskToRow({
  title: '爸爸生日', dueAt: at9(2027, 3, 1), repeat: '每年',
  kind: 'birthday', calendarType: 'lunar', lunarMonth: 3, lunarDay: 2, relation: 'parent', advanceDays: 7,
}, {});
ok(row2.meta && row2.meta.lunarMonth === 3 && row2.meta.calendarType === 'lunar' && row2.meta.advanceDays === 7, 'P2e 顶层生日字段兜底生成 meta');

// 普通任务 meta 为空对象
const row3 = cloudStore._taskToRow({ title: '交电费', dueAt: 0 }, {});
ok(row3.meta && Object.keys(row3.meta).length === 0 && row3.kind === '', 'P2f 普通任务 meta={} kind=空');

// rowToTask 读回 + 平铺
const back = cloudStore._rowToTask(Object.assign({ id: 9, family_id: 1, owner_id: 'u1', due_at: at9(2027, 2, 6), repeat_rule: '每年' }, row));
ok(back.kind === 'birthday', 'P2g rowToTask 读回 kind');
ok(back.meta && back.meta.lunarDay === 15, 'P2h rowToTask 读回 meta');
ok(back.calendarType === 'lunar' && back.lunarMonth === 8 && back.lunarDay === 15 && back.isLeapMonth === false, 'P2i meta 农历字段平铺到顶层（首页月历投影零改动）');
ok(back.relation === 'parent' && back.advanceDays === 3, 'P2j relation/advanceDays 平铺');
const back3 = cloudStore._rowToTask(Object.assign({ id: 10, family_id: 1, owner_id: 'u1', due_at: 0, repeat_rule: '' }, row3));
ok(back3.meta && Object.keys(back3.meta).length === 0 && back3.kind === '' && back3.calendarType === 'solar' && back3.lunarMonth === 0, 'P2k 普通任务读回默认值不污染');
// 老行没有 meta/kind 列（降级后读回 undefined）也不报错
const backOld = cloudStore._rowToTask({ id: 11, family_id: 1, owner_id: 'u1', title: '老任务', due_at: 0, repeat_rule: '' });
ok(backOld.meta && typeof backOld.meta === 'object' && backOld.kind === '' && backOld.sourceSeq === 0, 'P2l 旧行缺列读回安全默认');

// ---------- P3 演示轨（local-store）同构 + 生日列表投影数据源 ----------
const store = localStore.createTaskStore();
// 演示模式开关：local-store 的 isDemoMode / setDemoMode
if (localStore.setDemoMode) localStore.setDemoMode(true);
Promise.resolve(store.create({
  title: '朵朵生日', note: '孩子生日 · 提前7天提醒', visibility: 'core_family',
  dueAt: at9(2027, 7, 20), repeat: '每年', state: 'active',
  kind: 'birthday',
  meta: { relation: 'child', calendarType: 'lunar', lunarMonth: 6, lunarDay: 1, isLeapMonth: false, advanceDays: 7 },
})).then(function (r) {
  ok(!r.error && r.data && r.data.kind === 'birthday', 'P3a 演示轨 create 落 kind', r && r.error);
  ok(r.data && r.data.meta && r.data.meta.lunarMonth === 6, 'P3b 演示轨 create 落 meta');
  return store.list();
}).then(function (lr) {
  const list = (lr && lr.data) || [];
  const b = list.filter(function (t) { return t.kind === 'birthday'; })[0];
  ok(!!b && b.title === '朵朵生日', 'P3c 演示轨 list 读回 birthday');
  // 农历递推经 local-store.nextDueAt 透传第 4 参
  const n1 = localStore.nextDueAt(b.dueAt, b.repeat, '', { lunarMonth: 6, lunarDay: 1 });
  const exp = (function () {
    const c = lunar.lunar2solar(2028, 6, 1, false);
    return c ? at9(c.cYear, c.cMonth, c.cDay) : 0;
  })();
  ok(n1 === exp && n1 > b.dueAt, 'P3d local-store.nextDueAt 透传 lunar 第 4 参', { n1, exp });
  const n2 = localStore.nextDueAt(b.dueAt, b.repeat, '');
  ok(n2 === at9(2028, 7, 20), 'P3e nextDueAt 不传 lunar 保持公历递推');
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('FAIL  未捕获异常 :: ' + (e && e.message));
  console.log('\nRESULT pass=' + pass + ' fail=' + (fail + 1));
  process.exit(1);
});
