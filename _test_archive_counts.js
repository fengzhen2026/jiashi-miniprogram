// 家序 · 档案场景卡计数与两段式排序定向测试（纯本地，不触网）
// 覆盖：7 场景计数口径（生日/借阅双口径/摇号/到期30天分层/压岁钱/账单/课程表）
//      胶囊三态（数量签/红到期签/空CTA）+「都还完了」弱签 + 两段式排序（全0退化/保序）
//      onShow 数据接线（成功/全0/失败降级）+ 排序快照缓存 + emptyCta 文案与禁词扫描
// 运行：node _test_archive_counts.js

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
  navigateTo: () => {},
};
const pagesStub = {};
let setDataCalls = [];
global.Page = (opts) => {
  const page = Object.assign({}, opts);
  page.data = JSON.parse(JSON.stringify(opts.data || {}));
  page.setData = function (d) {
    const patch = JSON.parse(JSON.stringify(d));
    this.data = Object.assign({}, this.data, patch);
    setDataCalls.push(patch);
  };
  pagesStub._last = page;
};
global.getCurrentPages = () => [];

const store = require('./utils/store');
const home = require('./utils/home-store');
const archiveLink = require('./utils/archive-link');
const giftStore = require('./utils/gift-store');
const billStore = require('./utils/bill-store');
const scheduleStore = require('./utils/schedule-store');
const lotteryStore = require('./utils/lottery-store');

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, name) { ok(a === b, name, { got: a, want: b }); }
function flush() { return new Promise((r) => setTimeout(r, 15)); }

// ===== 模块加载（stub 各 store 导出方法，archive.js 运行时解引用）=====
const arch = require('./pages/archive/archive.js');

// ===== A. SCENES 结构与 emptyCta =====
const DEFAULT_KEYS = ['birthday', 'borrow', 'lottery', 'expire', 'gift', 'bills', 'schedule'];
eq(arch.SCENES.length, 7, 'A1 场景卡仍为 7 张');
ok(arch.SCENES.every((s) => s.status === 'ready' && s.url), 'A2 全部 ready 且有 url（兼容 T8n/T7k/T6j）');
const CTA_MAP = {};
arch.SCENES.forEach((s) => { CTA_MAP[s.key] = s.emptyCta; });
eq(CTA_MAP.birthday, '+ 记个日子', 'A3 重要日子 CTA');
eq(CTA_MAP.borrow, '+ 添加借阅卡', 'A4 借阅卡 CTA');
eq(CTA_MAP.lottery, '+ 记摇号编号', 'A5 摇号 CTA');
eq(CTA_MAP.expire, '+ 记到期日', 'A6 到期 CTA');
eq(CTA_MAP.gift, '+ 记一笔压岁钱', 'A7 压岁钱 CTA');
eq(CTA_MAP.bills, '+ 添加账单', 'A8 账单 CTA');
eq(CTA_MAP.schedule, '+ 排一节课', 'A9 课程表 CTA');
ok(arch.SCENES.every((s) => /^[+＋]/.test(s.emptyCta) && s.emptyCta.length <= 10), 'A10 全部 CTA 动词开头且 ≤10 字');
// 禁词扫描（Q-07 口径）
const BANNED = ['账本', '记账', '支出', '余额', '预算', '分类'];
const fs = require('fs');
const wxml = fs.readFileSync('./pages/archive/archive.wxml', 'utf8');
const jsSrc = fs.readFileSync('./pages/archive/archive.js', 'utf8');
{
  const allCta = Object.keys(CTA_MAP).map((k) => CTA_MAP[k]).join('|');
  const bad = BANNED.filter((w) => allCta.indexOf(w) >= 0);
  eq(bad.length, 0, 'A11 CTA 文案无 Q-07 禁词', bad);
}
ok(wxml.indexOf('scene-empty') >= 0 && wxml.indexOf('st-cta') >= 0, 'A12 wxml 含空卡虚线类与 CTA 类绑定');
ok(wxml.indexOf('item.emptyCta') >= 0 && wxml.indexOf('item.chipLabel') >= 0, 'A13 wxml 绑定 chipLabel/emptyCta');
ok(jsSrc.indexOf('jiashi_archive_order_v1') >= 0, 'A14 排序快照缓存键存在');

// ===== B. 计数口径 =====
eq(arch.countBirthday([{ kind: 'birthday' }, { kind: 'birthday', state: 'done' }, { kind: 'birthday', state: 'declined' }, { kind: 'return' }, { title: '妈妈的生日' }]), 1, 'B1 生日计数排除 done/declined/legacy');
const borrowItems = [
  { id: 'c1', type: 'info', scene: 'borrow' },
  { id: 'c2', type: 'info', scene: 'borrow' },
  { id: 'c3', type: 'info', scene: 'borrow' },
  { id: 'c4', type: 'info', scene: 'other' },
  { id: 'c5', type: 'item', scene: 'borrow' },
];
const borrowTasks = [
  { id: 't1', kind: 'return', sourceId: 'c1', state: 'active' },
  { id: 't2', kind: 'return', sourceId: 'c2', state: 'active' },
  { id: 't3', kind: 'return', sourceId: 'c2', state: 'done' },
  { id: 't4', kind: 'expire', sourceId: 'c1', state: 'active' },
  { id: 't5', kind: 'return', sourceId: 'c9', state: 'active' },
];
const cb = arch.countBorrow(borrowItems, borrowTasks);
eq(cb.total, 3, 'B2 借阅判层=卡面总数（排除非 info/非 borrow）');
eq(cb.onLoan, 2, 'B3 借阅胶囊=在借数（排除 done/其他 kind/非卡面来源）');
const cb0 = arch.countBorrow(borrowItems, [{ id: 't1', kind: 'return', sourceId: 'c1', state: 'done' }]);
ok(cb0.total === 3 && cb0.onLoan === 0, 'B4 全还完：total=3 onLoan=0（双口径分离核心）');
// 到期 30 天分层：字符串日期（线上口径）+ 数字时间戳双形态
{
  const now = new Date(2027, 0, 1, 12, 0, 0).getTime();
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  const mkStr = (days) => {
    const d = new Date(now + days * 86400000);
    return { type: 'info', expireAt: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) };
  };
  const mkNum = (days) => ({ type: 'info', expireAt: now + days * 86400000 });
  const items = [mkStr(0), mkStr(29), mkStr(30), mkStr(31), mkStr(-5), mkStr(45), mkNum(10), { type: 'item', expireAt: now }, {}];
  const ce = arch.countExpire(items, now);
  // days 口径=expireLabel（due 日 T23:59:59 距今 0 点的自然日差）：同日=1、29 天后=30、30 天后=31 不计
  ok(ce.total === 7 && ce.soon === 3 && ce.overdue === 1, 'B5 到期分层：同日/29 天/时间戳10 计 soon、31 天不计、过期单列 overdue、非 info 不计（字符串+数字双形态）', ce);
  const ceEmpty = arch.countExpire([], now);
  ok(ceEmpty.total === 0 && ceEmpty.soon === 0 && ceEmpty.overdue === 0, 'B6 空列表到期计数 0/0/0');
  // B7 仅过期无 soon：overdue 独立计数，不与 soon 混
  const onlyOver = arch.countExpire([mkStr(-30), mkStr(-1), mkNum(60), mkStr(45)], now);
  ok(onlyOver.total === 4 && onlyOver.soon === 1 && onlyOver.overdue === 1, 'B7 过期单列 overdue 不进 soon（含 31 天外与数字时间戳混合形态）', onlyOver);
  // B8 过期边界严格沿用 home.expireLabel 的 days（t=到期日T23:59:59 起算）：days<0 才算已过期；昨天到期=days 0 归 soon（浅红）
  const edge = arch.countExpire([mkStr(-2), mkStr(-1), mkStr(0)], now);
  ok(edge.overdue === 1 && edge.soon === 2, 'B8 过期边界与 expireLabel 对齐（前天过期计 overdue；昨/今天到期仍归 soon）', edge);
}

// ===== C. 胶囊三态 =====
function chipOf(key, c) { const ch = arch.sceneChip(key, c); return ch; }
ok(chipOf('birthday', { total: 4 }).label === '4 个日子' && chipOf('birthday', { total: 4 }).cls === 'st-ready' && !chipOf('birthday', { total: 4 }).empty, 'C1 生日数量签');
ok(chipOf('borrow', { total: 3, onLoan: 2 }).label === '在借 2 本', 'C2 借阅在借签');
{
  const ch = chipOf('borrow', { total: 3, onLoan: 0 });
  ok(ch.label === '都还完了' && ch.cls === 'st-dim' && !ch.empty, 'C3 都还完了弱签（留上层 empty=false）');
}
ok(chipOf('borrow', { total: 0, onLoan: 0 }).empty === true, 'C4 借阅全空 → CTA');
ok(chipOf('lottery', { total: 3 }).label === '3 个编号', 'C5 摇号签');
{
  const w = chipOf('expire', { total: 5, soon: 2 });
  ok(w.label === '30 天内到期 2' && w.cls === 'st-warn' && !w.empty, 'C6 到期红签');
  const b = chipOf('expire', { total: 5, soon: 0 });
  ok(b.label === '5 件' && b.cls === 'st-ready', 'C7 到期蓝签分层');
  ok(chipOf('expire', { total: 0, soon: 0 }).empty === true, 'C8 到期空 → CTA');
  // C6b 过期优先：overdue>0 压过 soon，用实心红签 st-overdue
  const o1 = chipOf('expire', { total: 5, soon: 2, overdue: 1 });
  ok(o1.label === '已过期 1 件' && o1.cls === 'st-overdue' && !o1.empty, 'C6b 过期优先压过 30 天内（实心红签）', o1);
  const o2 = chipOf('expire', { total: 5, soon: 0, overdue: 3 });
  ok(o2.label === '已过期 3 件' && o2.cls === 'st-overdue', 'C6c 仅过期 → 已过期 N 件 st-overdue', o2);
  const o3 = chipOf('expire', { total: 5, soon: 0, overdue: 0 });
  ok(o3.label === '5 件' && o3.cls === 'st-ready', 'C7b overdue=0 回退蓝签（无过期时行为不变）', o3);
  const o4 = chipOf('expire', { total: 5, soon: 2 });
  ok(o4.label === '30 天内到期 2' && o4.cls === 'st-warn', 'C7c 未传 overdue 字段兼容旧调用（回退 soon 红签）', o4);
}
ok(chipOf('gift', { total: 12 }).label === '12 笔', 'C9 压岁钱签');
ok(chipOf('bills', { total: 5 }).label === '5 个', 'C10 账单签');
ok(chipOf('schedule', { total: 16 }).label === '16 节课', 'C11 课程表签');
ok(chipOf('gift', { total: 0 }).empty && chipOf('bills', {}).empty && chipOf('schedule', {}).empty && chipOf('lottery', { total: 0 }).empty, 'C12 空态统一 empty=true');

// ===== D. 两段式排序 =====
{
  const r = arch.orderKeys(DEFAULT_KEYS, new Set(['gift', 'expire']));
  ok(JSON.stringify(r) === JSON.stringify(['expire', 'gift', 'birthday', 'borrow', 'lottery', 'bills', 'schedule']), 'D1 两段式：active 按默认序相对位置浮前、其余沉底保序', r);
}
ok(JSON.stringify(arch.orderKeys(DEFAULT_KEYS, new Set())) === JSON.stringify(DEFAULT_KEYS), 'D2 全 0 退化默认序');
ok(JSON.stringify(arch.orderKeys(DEFAULT_KEYS, new Set(DEFAULT_KEYS))) === JSON.stringify(DEFAULT_KEYS), 'D3 全 active 保持默认序');
ok(JSON.stringify(arch.orderKeys(DEFAULT_KEYS, null)) === JSON.stringify(DEFAULT_KEYS), 'D4 null activeSet 退化默认序');

// ===== E. onShow 数据接线 =====
function patchStores(map) {
  // map: { items, tasks, lottery, gift, bills, sched }；null = 模拟该源失败（reject）
  store.createTaskStore = () => ({ list: () => map.tasks === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.tasks || [] }) });
  home.createStore = () => ({ list: () => map.items === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.items || [] }) });
  lotteryStore.createStore = () => ({ list: () => map.lottery === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.lottery || [] }) });
  giftStore.listGifts = () => map.gift === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.gift || [] });
  billStore.listBills = () => map.bills === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.bills || [] });
  scheduleStore.listCourses = () => map.sched === null ? Promise.reject(new Error('x')) : Promise.resolve({ data: map.sched || [] });
}
function freshPage() {
  setDataCalls = [];
  const opts = pagesStub._last;
  const page = Object.assign({}, opts);
  page.data = JSON.parse(JSON.stringify(opts.data));
  page.setData = function (d) { this.data = Object.assign(this.data, d); setDataCalls.push(d); };
  return page;
}
const orderCacheKey = 'jiashi_archive_order_v1';

(async () => {
  // E1 成功 + 部分有数：borrow(在借2)/expire(soon2)/gift/bills 有数，其余空
  patchStores({
    items: borrowItems.concat([{ type: 'info', expireAt: Date.now() + 10 * 86400000 }, { type: 'info', expireAt: Date.now() + 20 * 86400000 }]),
    tasks: borrowTasks,
    lottery: [],
    gift: [{ id: 'g1' }, { id: 'g2' }],
    bills: [{ id: 'b1' }],
    sched: [],
  });
  let page = freshPage();
  await Promise.resolve(page.onShow());
  await flush();
  const s1 = page.data.scenes;
  eq(s1.length, 7, 'E1 卡数不变');
  ok(JSON.stringify(s1.map((c) => c.key)) === JSON.stringify(['borrow', 'expire', 'gift', 'bills', 'birthday', 'lottery', 'schedule']), 'E1 两段式顺序（有记录前、空沉底、层内默认序）', s1.map((c) => c.key));
  const borrowCard = s1.filter((c) => c.key === 'borrow')[0];
  ok(borrowCard.chipLabel === '在借 2 本' && borrowCard.empty === false && borrowCard.status === 'ready' && borrowCard.url, 'E1 借阅卡 chip 与原字段保留');
  const expireCard = s1.filter((c) => c.key === 'expire')[0];
  ok(expireCard.chipCls === 'st-warn' && expireCard.chipLabel.indexOf('30 天内到期') === 0, 'E1 到期红签渲染字段');
  const schedCard = s1.filter((c) => c.key === 'schedule')[0];
  ok(schedCard.empty === true && schedCard.emptyCta === '+ 排一节课' && schedCard.chipLabel === '', 'E1 空卡 CTA 字段');
  ok(!!mem[orderCacheKey] && mem[orderCacheKey].allOk === true, 'E1 成功后写排序快照缓存');
  ok(JSON.stringify(mem[orderCacheKey].order) === JSON.stringify(['borrow', 'expire', 'gift', 'bills', 'birthday', 'lottery', 'schedule']), 'E1 缓存内容为新顺序');

  // E2 全 0：默认序 + 全 CTA + 缓存仍写（allOk 且 order=默认序）
  patchStores({ items: [], tasks: [], lottery: [], gift: [], bills: [], sched: [] });
  page = freshPage();
  await Promise.resolve(page.onShow());
  await flush();
  ok(JSON.stringify(page.data.scenes.map((c) => c.key)) === JSON.stringify(DEFAULT_KEYS), 'E2 全 0 退化默认序');
  ok(page.data.scenes.every((c) => c.empty === true), 'E2 全 0 全部 CTA');
  ok(!!mem[orderCacheKey] && mem[orderCacheKey].allOk === true, 'E2 全 0 也写缓存（合法成功态）');

  // E3 home_items 失败：默认序降级、borrow/expire 显示 CTA、gift 计数照常、缓存不更新
  const cachedBefore = JSON.stringify(mem[orderCacheKey]);
  patchStores({ items: null, tasks: [{ kind: 'birthday' }], lottery: [], gift: [{ id: 'g1' }], bills: [], sched: [] });
  page = freshPage();
  await Promise.resolve(page.onShow());
  await flush();
  ok(JSON.stringify(page.data.scenes.map((c) => c.key)) === JSON.stringify(DEFAULT_KEYS), 'E3 失败降级整页默认序');
  const fb = page.data.scenes.filter((c) => c.key === 'borrow')[0];
  const fg = page.data.scenes.filter((c) => c.key === 'gift')[0];
  ok(fb.empty === true, 'E3 失败卡显示邀请 CTA（不误判沉底文案）');
  ok(fg.chipLabel === '1 笔' && fg.empty === false, 'E3 成功源计数照常显示');
  ok(JSON.stringify(mem[orderCacheKey]) === cachedBefore, 'E3 失败时不覆盖快照缓存');

  // E4 快照渲染：预置缓存顺序 → onShow 同步阶段先按缓存序渲染
  patchStores({ items: [], tasks: [], lottery: [], gift: [], bills: [], sched: [] });
  mem[orderCacheKey] = { order: ['gift', 'bills', 'birthday', 'borrow', 'lottery', 'expire', 'schedule'], allOk: true };
  page = freshPage();
  setDataCalls = [];
  await Promise.resolve(page.onShow());
  const firstCall = setDataCalls[0];
  ok(firstCall && JSON.stringify((firstCall.scenes || []).map((c) => c.key)) === JSON.stringify(['gift', 'bills', 'birthday', 'borrow', 'lottery', 'expire', 'schedule']), 'E4 快照先上屏（同步 setData 用缓存顺序）');
  await flush();
  ok(page.data.scenes.every((c) => c.empty === true), 'E4 快照后全 0 数据落定全 CTA');

  // E5 demo 分键：demo 标记下读写 demo_ 前缀键
  mem['jiashi_demo_mode_v1'] = '1';
  patchStores({ items: [], tasks: [], lottery: [], gift: [], bills: [], sched: [] });
  page = freshPage();
  await Promise.resolve(page.onShow());
  await flush();
  ok(!!mem['demo_jiashi_archive_order_v1'], 'E5 demo 模式写独立缓存键（demo_ 前缀分键）');
  delete mem['jiashi_demo_mode_v1'];
  delete mem['demo_jiashi_archive_order_v1'];
  delete mem[orderCacheKey];

  console.log('');
  console.log('PASS=' + pass + ' FAIL=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR ' + (e && e.message)); console.log('PASS=' + pass + ' FAIL=' + (fail + 1)); process.exit(1); });
