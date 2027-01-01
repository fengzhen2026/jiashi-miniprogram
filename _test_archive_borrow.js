// 家序 · 借阅卡「借出 / 借入」定向测试（纯本地，不触网）
// 覆盖：archive-link loan 识别/标题/载荷/创建/更新/完成；archive.js 借阅三态胶囊；
//      archive-borrow 页面合并加载、表单增改、完成、删除；WXML/WXSS 接线
// 运行：node _test_archive_borrow.js

const fs = require('fs');
const mem = {};
let toasts = [];
let modalConfirm = true;
let modalCalls = 0;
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
  showToast: (o) => { toasts.push((o && o.title) || ''); },
  showModal: (o) => { modalCalls++; if (modalConfirm && o && o.success) o.success({ confirm: true }); },
  showLoading: () => {}, hideLoading: () => {},
  navigateTo: () => {},
};
const pagesStub = {};
global.Page = (opts) => { pagesStub._last = opts; };
global.getCurrentPages = () => [];

const store = require('./utils/store');
const home = require('./utils/home-store');
const link = require('./utils/archive-link');

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, name) { ok(a === b, name, { got: a, want: b }); }
function flush() { return new Promise((r) => setTimeout(r, 15)); }
function at9(y, m, d) { return new Date(y, m - 1, d, 9, 0, 0).getTime(); }
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function ymd(dt) { return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate()); }

// ===== A. archive-link 纯函数 =====
{
  const loanOut = { kind: 'return', meta: { sourceType: 'loan', loan: 'out', item: '电钻', counterparty: '张姐' } };
  const loanIn = { kind: 'return', meta: { sourceType: 'loan', loan: 'in', item: '小王子', counterparty: '小李' } };
  const bookT = { kind: 'return', meta: { book: '小王子', cardId: '11', sourceType: 'borrow' }, sourceId: '11' };
  ok(link.isLoanTask(loanOut) && link.isLoanTask(loanIn), 'A1 借出/借入识别（kind=return + meta.sourceType=loan）');
  ok(!link.isLoanTask(bookT) && !link.isLoanTask({ kind: 'return' }) && !link.isLoanTask(null), 'A2 图书借阅/无 meta/null 不算借出借入');
  ok(!link.isLoanTask({ kind: 'expire', meta: { sourceType: 'loan' } }), 'A3 kind 非 return 不算借出借入');
  ok(link.loanDirOf(loanOut) === 'out' && link.loanDirOf(loanIn) === 'in' && link.loanDirOf({ meta: { sourceType: 'loan' } }) === 'out',
    'A4 loanDirOf 归一（缺省 out）');

  eq(link.loanTitle('out', '电钻', '张姐'), '向张姐收回电钻', 'A5a 借出标题「向张姐收回电钻」');
  eq(link.loanTitle('in', '小王子', '张姐'), '归还张姐的小王子', 'A5b 借入标题「归还张姐的小王子」');
  eq(link.loanTitle('out', ' 电钻 ', ' 张姐 '), '向张姐收回电钻', 'A5c 标题两端空白裁剪');

  const pOut = link.loanPayload({ loan: 'out', item: '电钻', counterparty: '张姐', dueDate: '2027-03-01' }, { meId: 'me1', meName: '我' });
  ok(pOut.kind === 'return' && pOut.title === '向张姐收回电钻' && pOut.sourceId === '' && pOut.sourceSeq === 0,
    'A6 载荷：kind=return、标题、sourceId 空（不挂卡不参与级联）', pOut);
  ok(pOut.meta && pOut.meta.sourceType === 'loan' && pOut.meta.loan === 'out' && pOut.meta.item === '电钻' && pOut.meta.counterparty === '张姐',
    'A7 载荷 meta 四件套齐全', pOut.meta);
  ok(pOut.visibility === 'only_me' && pOut.assigneeId === 'me1' && pOut.state === 'active' && pOut.force === true,
    'A8 默认仅自己可见 + 指派自己 + force（不被同标题判重拦）', { vis: pOut.visibility, st: pOut.state, force: pOut.force });
  ok(pOut.dueAt === at9(2027, 3, 1) && pOut.remind && pOut.remind.rules[0].offsetMinutes === -1440,
    'A9 应还日 09:00 + 提前 1 天提醒', { dueAt: pOut.dueAt, r: pOut.remind && pOut.remind.rules[0] });
  ok(pOut.note === '来自家庭档案 · 借阅卡', 'A10 无备注保留默认来源 note', pOut.note);
  const pIn = link.loanPayload({ loan: 'in', item: '小王子', counterparty: '小李', dueDate: '2027-03-01', note: '下周还', visibility: 'core_family' }, { meId: 'me1', meName: '我' });
  ok(pIn.title === '归还小李的小王子' && pIn.visibility === 'core_family' && pIn.note === '下周还' && pIn.meta.note === '下周还',
    'A11 借入标题 + 可改家人可见 + 备注进任务 note 与 meta.note', { t: pIn.title, vis: pIn.visibility, note: pIn.note });
  const pFam = link.loanPayload({ loan: 'out', item: '雨伞', counterparty: '王姐', dueDate: '2027-03-01', visibility: 'family' }, {});
  eq(pFam.visibility, 'core_family', 'A12 visibility=family 兼容映射 core_family');

  ok(link.isArchiveTask(loanOut) && link.archiveKindTagOf(loanOut) === '📦 借出', 'A13 跟进来源标：借出 = 📦 借出', link.archiveKindTagOf(loanOut));
  ok(link.archiveKindTagOf(loanIn) === '📦 借入', 'A14 跟进来源标：借入 = 📦 借入', link.archiveKindTagOf(loanIn));
  ok(link.archiveKindTagOf(bookT) === '📚 还书', 'A15 图书借阅来源标不变（📚 还书）');
  ok(link.archiveKindTagOf({ kind: 'todo', title: 'x' }) === '' && !link.isArchiveTask({ kind: 'todo' }), 'A16 普通待办不归档案');
}

// ===== B. createLoanTask / updateLoanTask / completeReturnTask（内存假 taskStore） =====
function fakeTaskStore() {
  let rows = [];
  let seq = 0;
  return {
    rows: () => rows,
    list: () => Promise.resolve({ data: rows.slice(), error: null }),
    create: (p) => { seq++; const t = Object.assign({ id: 'lt' + seq }, p); rows = rows.concat([t]); return Promise.resolve({ data: t, error: null }); },
    update: (id, patch) => {
      let out = null;
      rows = rows.map((t) => { if (String(t.id) === String(id)) { out = Object.assign({}, t, patch); return out; } return t; });
      return Promise.resolve({ data: out, error: out ? null : { code: 'NOT_FOUND' } });
    },
    remove: (id) => { rows = rows.filter((t) => String(t.id) !== String(id)); return Promise.resolve({ data: { removed: 1 }, error: null }); },
  };
}

(async () => {
  const st = fakeTaskStore();
  const bad1 = await link.createLoanTask(st, { item: '', counterparty: '张姐', dueDate: '2027-03-01', meId: 'me1' });
  eq(bad1.error && bad1.error.code, 'INVALID_PAYLOAD', 'B1a 缺物品 → INVALID_PAYLOAD');
  const bad2 = await link.createLoanTask(st, { item: '电钻', counterparty: '', dueDate: '2027-03-01', meId: 'me1' });
  eq(bad2.error && bad2.error.code, 'INVALID_PAYLOAD', 'B1b 缺对方 → INVALID_PAYLOAD');
  const bad3 = await link.createLoanTask(st, { item: '电钻', counterparty: '张姐', dueDate: '', meId: 'me1' });
  eq(bad3.error && bad3.error.code, 'INVALID_PAYLOAD', 'B1c 缺日期 → INVALID_PAYLOAD');
  const bad4 = await link.createLoanTask(st, { item: '电钻', counterparty: '张姐', dueDate: '2027-03-01', meId: 'me1', demo: true });
  eq(bad4.error && bad4.error.code, 'INVALID_PAYLOAD', 'B1d 演示模式不生成（INV-8）');
  eq(st.rows().length, 0, 'B1e 校验失败/演示不落库');

  const c1 = await link.createLoanTask(st, { loan: 'out', item: '电钻', counterparty: '张姐', dueDate: '2027-03-01', note: '配了钻头', meId: 'me1', meName: '我' });
  ok(c1.data && c1.data.id && c1.data.title === '向张姐收回电钻' && c1.data.kind === 'return' && c1.data.visibility === 'only_me' && c1.data.meta.note === '配了钻头',
    'B2 create 借出落库（默认仅自己）', c1.error || c1.data);
  const c2 = await link.createLoanTask(st, { loan: 'in', item: '小王子', counterparty: '小李', dueDate: '2027-03-05', meId: 'me1', meName: '我' });
  ok(c2.data && c2.data.title === '归还小李的小王子' && c2.data.meta.loan === 'in', 'B3 create 借入落库');
  eq(st.rows().length, 2, 'B4 两条记录各占一条待办（不建卡）');

  // 改一下：物品/对方/日期/可见性一起更新，标题与 meta 重算
  const u1 = await link.updateLoanTask(st, c1.data.id, { item: '冲击钻', counterparty: '王姐', dueDate: '2027-03-10', visibility: 'core_family', note: '换了钻头' });
  const u1row = st.rows().filter((t) => String(t.id) === String(c1.data.id))[0];
  ok(u1.data && u1row.title === '向王姐收回冲击钻' && u1row.meta.item === '冲击钻' && u1row.meta.counterparty === '王姐'
    && u1row.meta.note === '换了钻头' && u1row.visibility === 'core_family' && u1row.note === '换了钻头'
    && u1row.dueAt === at9(2027, 3, 10) && u1row.remind && u1row.remind.rules[0].offsetMinutes === -1440,
    'B5 update 改物品/对方/日期/可见性/备注，标题与提醒同步', { r: u1row && { t: u1row.title, m: u1row.meta, vis: u1row.visibility, due: u1row.dueAt } });

  // 不传字段的更新保留原值
  const u2 = await link.updateLoanTask(st, c1.data.id, { note: '只改备注' });
  const u2row = st.rows().filter((t) => String(t.id) === String(c1.data.id))[0];
  ok(u2.data && u2row.title === '向王姐收回冲击钻' && u2row.meta.item === '冲击钻' && u2row.meta.note === '只改备注', 'B6 update 局部字段：其余保留', u2row && u2row.meta);

  // 只传贷款方向借入的更新也能切换方向
  const u3 = await link.updateLoanTask(st, c1.data.id, { loan: 'in' });
  const u3row = st.rows().filter((t) => String(t.id) === String(c1.data.id))[0];
  ok(u3.data && u3row.meta.loan === 'in' && u3row.title === '归还王姐的冲击钻', 'B7 update 可切方向（标题跟着变）', u3row && u3row.title);

  // 非借出借入任务（图书借阅）拒改
  const bookRow = { id: 'bt1', kind: 'return', title: '《小王子》还书', meta: { book: '小王子', cardId: '11', sourceType: 'borrow' }, sourceId: '11', state: 'active' };
  const st2 = fakeTaskStore();
  await st2.create(bookRow);
  const u4 = await link.updateLoanTask(st2, 'bt1', { item: 'x', counterparty: 'y', dueDate: '2027-03-01' });
  eq(u4.error && u4.error.code, 'NOT_FOUND', 'B8 图书借阅任务不可走 loan 更新');
  const u5 = await link.updateLoanTask(st2, 'nope', { item: 'x', counterparty: 'y', dueDate: '2027-03-01' });
  eq(u5.error && u5.error.code, 'NOT_FOUND', 'B9 记录不存在 → NOT_FOUND');

  // 已完成：复用 completeReturnTask
  const done = await link.completeReturnTask(st, c2.data.id);
  ok(done.data && done.data.state === 'done', 'B10 已还/已收回 = 完成待办（复用 completeReturnTask）');
})();

// ===== C. archive.js 借阅计数与胶囊 =====
const arch = require('./pages/archive/archive.js');
{
  const items = [
    { id: 'c1', type: 'info', scene: 'borrow' },
    { id: 'c2', type: 'info', scene: 'borrow' },
  ];
  const tasks = [
    { id: 't1', kind: 'return', sourceId: 'c1', state: 'active' },
    { id: 't2', kind: 'return', sourceId: 'c2', state: 'done' },
    { id: 't3', kind: 'return', sourceId: '', state: 'active', meta: { sourceType: 'loan', loan: 'out', item: '电钻', counterparty: '张姐' } },
    { id: 't4', kind: 'return', sourceId: '', state: 'active', meta: { sourceType: 'loan', loan: 'in', item: '小王子', counterparty: '小李' } },
    { id: 't5', kind: 'return', sourceId: '', state: 'done', meta: { sourceType: 'loan', loan: 'out', item: '雨伞', counterparty: '王姐' } },
  ];
  const cb = arch.countBorrow(items, tasks);
  ok(cb.total === 2 && cb.onLoan === 1 && cb.loanN === 2, 'C1 借阅三口径：卡 2 / 在借 1 / 借出借入 2（排除 done）', cb);
  const cbNoCard = arch.countBorrow([], tasks);
  ok(cbNoCard.total === 0 && cbNoCard.onLoan === 0 && cbNoCard.loanN === 2, 'C2 无卡只有借出借入：total 0 / loanN 2', cbNoCard);

  const chip = (n) => arch.sceneChip('borrow', n);
  const cOld = chip({ total: 3, onLoan: 2 });
  ok(cOld.label === '在借 2 本' && cOld.cls === 'st-ready', 'C3 旧调用（无 loanN）仍「在借 2 本」', cOld);
  const cMix = chip({ total: 2, onLoan: 1, loanN: 2 });
  ok(cMix.label === '借还 3 笔' && cMix.cls === 'st-ready' && !cMix.empty, 'C4 有借出借入 → 借还 3 笔（在借 1 + 借出 2）', cMix);
  const cOnlyLoan = chip({ total: 0, onLoan: 0, loanN: 2 });
  ok(cOnlyLoan.label === '借还 2 笔' && cOnlyLoan.cls === 'st-ready', 'C5 只有借出借入 → 借还 2 笔（不落空 CTA）', cOnlyLoan);
  const cDone = chip({ total: 2, onLoan: 0, loanN: 0 });
  ok(cDone.label === '都还完了' && cDone.cls === 'st-dim' && !cDone.empty, 'C6 全还完 → 都还完了弱签（不变）', cDone);
  const cEmpty = chip({ total: 0, onLoan: 0, loanN: 0 });
  ok(cEmpty.empty === true, 'C7 全空 → CTA');
  const desc = (arch.SCENES || []).filter((s) => s.key === 'borrow')[0].desc;
  eq(desc, '证号 · 在借的书 · 借出/借入', 'C8 借阅卡场景卡 desc 含借出/借入');
}

// ===== D. 借出/借入页面（archive-borrow.js） =====
const DAY = 86400000;
const now0 = Date.now();
const base = new Date(now0 + 5 * DAY);
const futureDate = ymd(base);
const future2 = ymd(new Date(now0 + 9 * DAY));
const taskRows = [];
let taskSeq = 0;

function posixStore() {
  return {
    list: () => Promise.resolve({ data: taskRows.slice(), error: null }),
    create: (p) => { taskSeq++; const t = Object.assign({ id: 'new' + taskSeq, state: 'active', dueAt: p.dueAt || 0 }, p); taskRows.push(t); return Promise.resolve({ data: t, error: null }); },
    update: (id, patch) => {
      let out = null;
      for (let i = 0; i < taskRows.length; i++) {
        if (String(taskRows[i].id) === String(id)) { taskRows[i] = Object.assign({}, taskRows[i], patch); out = taskRows[i]; }
      }
      return Promise.resolve({ data: out, error: out ? null : { code: 'NOT_FOUND' } });
    },
    remove: (id) => {
      const i = taskRows.findIndex((t) => String(t.id) === String(id));
      if (i < 0) return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } });
      taskRows[i] = Object.assign({}, taskRows[i], { deletedAt: Date.now() });
      return Promise.resolve({ data: { removed: 1 }, error: null });
    },
  };
}

let cardsData = [];
home.createStore = () => ({ list: () => Promise.resolve({ data: cardsData.slice(), error: null }) });
store.createTaskStore = () => posixStore();
store.getFamilyContext = () => ({ familyId: 7, meId: 'me1', meName: '我' });
store.isDemoMode = () => false;
store.guardError = () => false;

delete require.cache[require.resolve('./pages/archive-borrow/archive-borrow.js')];
require('./pages/archive-borrow/archive-borrow.js');
const borrowOpts = pagesStub._last;

function setPath(obj, key, val) {
  const parts = String(key).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}
function newPage() {
  const p = Object.assign({}, borrowOpts);
  p.data = JSON.parse(JSON.stringify(borrowOpts.data));
  p.setData = function (d) {
    const self = this;
    Object.keys(d || {}).forEach(function (k) {
      if (k.indexOf('.') >= 0) setPath(self.data, k, d[k]);
      else self.data[k] = d[k];
    });
  };
  return p;
}

(async () => {
  // D1 合并加载：卡 + 图书借阅 + 借出/借入（排除已完成）
  cardsData = [{ id: 11, type: 'info', scene: 'borrow', title: '首图借书卡', issuer: '首都图书馆', value: 'C001', expireAt: '2027-12-31', visibility: 'only_me', canEdit: true }];
  taskRows.length = 0;
  taskRows.push(
    { id: 'bk1', kind: 'return', sourceId: '11', state: 'active', dueAt: new Date(now0 + 3 * DAY).setHours(9, 0, 0, 0), meta: { book: '小王子', cardId: '11', sourceType: 'borrow' } },
    { id: 'l1', kind: 'return', sourceId: '', state: 'active', visibility: 'only_me', dueAt: new Date(now0 + 5 * DAY).setHours(9, 0, 0, 0), meta: { sourceType: 'loan', loan: 'out', item: '电钻', counterparty: '张姐', note: '配了钻头' } },
    { id: 'l2', kind: 'return', sourceId: '', state: 'active', visibility: 'core_family', dueAt: new Date(now0 + 9 * DAY).setHours(9, 0, 0, 0), meta: { sourceType: 'loan', loan: 'in', item: '小王子', counterparty: '小李', note: '' } },
    { id: 'l3', kind: 'return', sourceId: '', state: 'done', meta: { sourceType: 'loan', loan: 'out', item: '已还雨伞', counterparty: '王姐' } }
  );
  let p = newPage();
  p.load();
  await flush();
  ok(p.data.viewState === 'ready' && p.data.cards.length === 1, 'D1 加载：卡面 1 张', p.data.viewState);
  eq(p.data.cards[0].books.length, 1, 'D2 图书在借只算卡下 sourceId 绑定的（借出借入不混入）');
  eq(p.data.cards[0].books[0].book, '小王子', 'D2b 图书书名保持');
  ok(p.data.loans.length === 2 && p.data.loans[0].id === 'l1' && p.data.loans[1].id === 'l2', 'D3 借出借入 2 条（已完成排除）且按日期升序', p.data.loans.map((x) => x.id));
  const lo1 = p.data.loans[0];
  ok(lo1.dir === 'out' && lo1.dirLabel === '借出' && lo1.whoLine === '借给 张姐' && lo1.item === '电钻' && lo1.note === '配了钻头' && lo1.vis === '仅自己',
    'D4 借出行字段（借给谁 + 仅自己 + 备注）', lo1);
  ok(/该收回$/.test(lo1.dueText) && lo1.leftText === '还剩 5 天' && lo1.leftCls === 'gray', 'D5 借出行应收回日与剩余天数', { due: lo1.dueText, left: lo1.leftText, cls: lo1.leftCls });
  const lo2 = p.data.loans[1];
  ok(lo2.dir === 'in' && lo2.dirLabel === '借入' && lo2.whoLine === '向 小李 借' && /应还$/.test(lo2.dueText) && lo2.vis === '家人可见',
    'D6 借入行字段（向谁借 + 应还日 + 家人可见）', lo2);

  // D7 无卡仅借出借入仍为 ready
  cardsData = [];
  p = newPage();
  p.load();
  await flush();
  ok(p.data.viewState === 'ready' && p.data.cards.length === 0 && p.data.loans.length === 2, 'D7 无卡只有借出借入：仍 ready', p.data.viewState);

  // D8 全空：empty
  taskRows.length = 0;
  p = newPage();
  p.load();
  await flush();
  eq(p.data.viewState, 'empty', 'D8 无卡无借出借入 → empty');

  // ===== E. 页面表单与动作 =====
  // E1 新建抽屉默认（借出 / 仅自己 / 空表单）
  p.openNewLoan();
  ok(p.data.sheetVisible === true && p.data.sheetKind === 'loan' && p.data.loanForm.loan === 'out'
    && p.data.loanForm.visibility === 'only_me' && p.data.loanForm.id === '', 'E1 openNewLoan 默认借出 + 仅自己', p.data.loanForm);

  // E2 表单输入与切换
  p.onLoanInput({ currentTarget: { dataset: { field: 'item' } }, detail: { value: '电钻' } });
  p.onLoanInput({ currentTarget: { dataset: { field: 'counterparty' } }, detail: { value: '张姐' } });
  p.onLoanDate({ detail: { value: futureDate } });
  p.pickLoanVis({ currentTarget: { dataset: { key: 'core_family' } } });
  ok(p.data.loanForm.item === '电钻' && p.data.loanForm.counterparty === '张姐' && p.data.loanForm.dueDate === futureDate
    && p.data.loanForm.visibility === 'core_family', 'E2 表单输入/日期/可见性切换', p.data.loanForm);
  p.pickLoanDir({ currentTarget: { dataset: { key: 'in' } } });
  eq(p.data.loanForm.loan, 'in', 'E2b 方向切借入');
  p.pickLoanDir({ currentTarget: { dataset: { key: 'out' } } });
  eq(p.data.loanForm.loan, 'out', 'E2c 方向切回借出');

  // E3 校验提示
  let pv = newPage();
  pv.openNewLoan();
  toasts = [];
  pv.saveLoan();
  ok(toasts[toasts.length - 1] === '请填写借的是什么', 'E3a 缺物品提示', toasts);
  pv.setData({ 'loanForm.item': '电钻' });
  pv.saveLoan();
  ok(toasts[toasts.length - 1] === '请填写借给谁', 'E3b 借出缺对方提示', toasts);
  pv.setData({ 'loanForm.loan': 'in' });
  pv.saveLoan();
  ok(toasts[toasts.length - 1] === '请填写向谁借', 'E3c 借入缺对方提示', toasts);
  pv.setData({ 'loanForm.counterparty': '小李' });
  pv.saveLoan();
  ok(toasts[toasts.length - 1] === '请选择应还日', 'E3d 借入缺日期提示', toasts);
  pv.setData({ 'loanForm.loan': 'out' });
  pv.saveLoan();
  ok(toasts[toasts.length - 1] === '请选择该收回日', 'E3e 借出缺日期提示', toasts);
  eq(taskRows.length, 0, 'E3f 校验不过不落库');

  // E4 新建借出保存成功
  p.onLoanInput({ currentTarget: { dataset: { field: 'note' } }, detail: { value: '配了钻头' } });
  taskRows.length = 0;
  p.saveLoan();
  await flush();
  await flush();
  ok(taskRows.length === 1 && taskRows[0].title === '向张姐收回电钻' && taskRows[0].meta.sourceType === 'loan' && taskRows[0].meta.note === '配了钻头'
    && taskRows[0].visibility === 'core_family' && taskRows[0].sourceId === '', 'E4 saveLoan 新建借出落库（标题/meta/可见性）', taskRows[0]);
  ok(p.data.sheetVisible === false && p.data.sheetKind === '' && p.data.loans.length === 1, 'E4b 保存后关抽屉并刷新列表', { v: p.data.sheetVisible, n: p.data.loans.length });
  ok(toasts[toasts.length - 1] === '已记下，到期前 1 天提醒', 'E4c 新建成功提示', toasts[toasts.length - 1]);

  // E5 编辑回填 + 修改
  const newId = taskRows[0].id;
  toasts = [];
  p.openEditLoan({ currentTarget: { dataset: { id: newId } } });
  ok(p.data.sheetVisible === true && p.data.sheetKind === 'loan' && p.data.loanForm.id === newId && p.data.loanForm.item === '电钻'
    && p.data.loanForm.counterparty === '张姐' && p.data.loanForm.dueDate === futureDate && p.data.loanForm.note === '配了钻头'
    && p.data.loanForm.visibility === 'core_family', 'E5 openEditLoan 回填完整', p.data.loanForm);
  p.onLoanInput({ currentTarget: { dataset: { field: 'counterparty' } }, detail: { value: '王姐' } });
  p.onLoanDate({ detail: { value: future2 } });
  p.saveLoan();
  await flush();
  await flush();
  ok(taskRows.length === 1 && taskRows[0].title === '向王姐收回电钻' && taskRows[0].meta.counterparty === '王姐' && taskRows[0].dueAt === at9(Number(future2.slice(0, 4)), Number(future2.slice(5, 7)), Number(future2.slice(8, 10))),
    'E5b 保存修改：标题/对方/日期同步更新', { t: taskRows[0].title, due: taskRows[0].dueAt });
  ok(toasts[toasts.length - 1] === '已更新', 'E5c 修改成功提示', toasts[toasts.length - 1]);

  // E6 已收回（完成待办，本页移除）
  toasts = [];
  p.markLoanDone({ currentTarget: { dataset: { id: newId, dir: 'out' } } });
  await flush();
  await flush();
  ok(taskRows[0].state === 'done' && p.data.loans.length === 0, 'E6 已收回：任务 done、本页清单移除', { st: taskRows[0].state, n: p.data.loans.length });
  ok(/已收回/.test(toasts[toasts.length - 1] || ''), 'E6b 借出完成 toast 文案含「已收回」', toasts[toasts.length - 1]);

  // E6c 借入完成 toast「已还」
  taskRows.length = 0;
  taskRows.push({ id: 'in1', kind: 'return', sourceId: '', state: 'active', dueAt: new Date(now0 + 2 * DAY).setHours(9, 0, 0, 0), meta: { sourceType: 'loan', loan: 'in', item: '小王子', counterparty: '小李' } });
  p = newPage();
  p.load();
  await flush();
  toasts = [];
  p.markLoanDone({ currentTarget: { dataset: { id: 'in1', dir: 'in' } } });
  await flush();
  await flush();
  ok(taskRows[0].state === 'done' && /已还/.test(toasts[toasts.length - 1] || ''), 'E6c 借入完成 toast 含「已还」', toasts[toasts.length - 1]);
  eq(p.data.loans.length, 0, 'E6d 借入完成后本页移除');

  // E7 删除：确认 → 软删；取消 → 不删
  taskRows.length = 0;
  taskRows.push({ id: 'del1', kind: 'return', sourceId: '', state: 'active', dueAt: new Date(now0 + 2 * DAY).setHours(9, 0, 0, 0), meta: { sourceType: 'loan', loan: 'out', item: '雨伞', counterparty: '王姐' } });
  p = newPage();
  p.load();
  await flush();
  modalConfirm = false;
  modalCalls = 0;
  p.deleteLoan({ currentTarget: { dataset: { id: 'del1' } } });
  await flush();
  ok(modalCalls === 1 && !taskRows[0].deletedAt, 'E7a 取消删除：弹窗一次、不软删', { calls: modalCalls, d: taskRows[0].deletedAt });
  modalConfirm = true;
  p.deleteLoan({ currentTarget: { dataset: { id: 'del1' } } });
  await flush();
  await flush();
  ok(taskRows[0].deletedAt > 0, 'E7b 确认删除：软删（可回收站恢复）', taskRows[0].deletedAt);
  eq(p.data.loans.length, 0, 'E7c 删除后本页移除');

  // ===== F. WXML / WXSS 接线 =====
  const wxml = fs.readFileSync('pages/archive-borrow/archive-borrow.wxml', 'utf8');
  const wxss = fs.readFileSync('pages/archive-borrow/archive-borrow.wxss', 'utf8');
  ok(wxml.indexOf('bindtap="openNewLoan"') >= 0 && wxml.indexOf('catchtap="openEditLoan"') >= 0
    && wxml.indexOf('catchtap="markLoanDone"') >= 0 && wxml.indexOf('catchtap="deleteLoan"') >= 0,
    'F1 WXML：记一笔 / 改一下 / 已收回已还 / 删除 全部接线');
  ok(wxml.indexOf("sheetKind === 'loan'") >= 0 && wxml.indexOf('bindtap="pickLoanDir"') >= 0
    && wxml.indexOf('bindtap="pickLoanVis"') >= 0 && wxml.indexOf('bindtap="saveLoan"') >= 0,
    'F2 WXML：借出借入抽屉（方向 / 可见性 chips / 保存）接线');
  ok(wxml.indexOf('借出 / 借入') >= 0 && wxml.indexOf('还没有借阅卡') >= 0 && wxml.indexOf('仅自己') >= 0 && wxml.indexOf('家人可见') >= 0,
    'F3 WXML：分区标题 + 无卡空态保留 + 可见性两档文案');
  ok(wxml.indexOf("loanForm.loan === 'in' ? '向谁借' : '借给谁'") >= 0 && wxml.indexOf("loanForm.loan === 'in' ? '应还日' : '哪天该收回'") >= 0,
    'F4 WXML：对方/日期标签随方向切换');
  ok(wxss.indexOf('.bw-loan-hd') >= 0 && wxss.indexOf('.bw-ico-in') >= 0 && wxss.indexOf('.bw-ico-out') >= 0, 'F5 WXSS：借出借入分区样式已加');

  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  if (fail) process.exit(1);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
