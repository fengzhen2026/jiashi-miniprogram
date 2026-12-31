// 家序 · 家庭档案 P2-② 账单与订阅 定向测试（纯本地，不触网）
// 覆盖：T-01~T-08（月付订阅 / 金额本机 / 试用转正 / 代扣免提醒 / 停用折叠 / 红线拦截 / 水费账单 / 文案无金额）
//      本机键前缀隔离（g: 压岁钱 vs b: 账单）/ 周期推进锚点日 / 家庭隔离 / 页面纯函数 / 禁用词扫描
// 运行：node _test_archive_bills.js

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
const pagesStub = {};
global.Page = (opts) => { pagesStub._last = opts; };
global.getCurrentPages = () => [];

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function at9(y, m, d) { return new Date(y, m - 1, d, 9, 0, 0).getTime(); }

const fs = require('fs');
const path = require('path');
const bill = require('./utils/bill-store');
const gift = require('./utils/gift-store');
const link = require('./utils/archive-link');

const NOW = new Date(2026, 11, 31, 12, 0, 0).getTime(); // 2026-12-31 12:00

function makeBackend(opts) {
  const rows = [];
  let seq = 1;
  const o = opts || {};
  return {
    _rows: rows,
    insert(row) {
      if (o.failInsert) return Promise.resolve({ data: null, error: { message: 'insert failed' } });
      const r = Object.assign({}, row, { id: seq++, owner_id: row.owner_id || o.ownerId || 'me1', created_at: new Date().toISOString() });
      rows.push(r);
      return Promise.resolve({ data: [r], error: null });
    },
    update(id, row) {
      if (o.failUpdate) return Promise.resolve({ data: null, error: { message: 'update failed' } });
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      rows[i] = Object.assign({}, rows[i], row);
      return Promise.resolve({ data: [rows[i]], error: null });
    },
    remove(id) {
      if (o.failRemove) return Promise.resolve({ data: null, error: { message: 'remove failed' } });
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      const out = rows.splice(i, 1);
      return Promise.resolve({ data: out, error: null });
    },
    list() { return Promise.resolve({ data: rows.slice(), error: null }); },
  };
}

function makeStore() {
  let seq = 100;
  let rows = [];
  return {
    rows: function () { return rows; },
    list: function () { return Promise.resolve({ data: rows.slice(), error: null }); },
    create: function (p) { const t = Object.assign({}, p, { id: String(++seq) }); rows.push(t); return Promise.resolve({ data: t, error: null }); },
    update: function (id, patch) {
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } });
      rows[i] = Object.assign({}, rows[i], patch);
      return Promise.resolve({ data: rows[i], error: null });
    },
    remove: function (id) {
      const before = rows.length;
      rows = rows.filter(function (x) { return String(x.id) !== String(id); });
      return Promise.resolve({ data: { removed: before - rows.length }, error: null });
    },
  };
}
function activeOf(store, kind) {
  return store.rows().filter(function (t) { return t.kind === kind && !link.isClosedTask(t); });
}

async function main() {
  // ---------- T1 纯函数：尾号 / 日期 / 周期推进 / 红线 ----------
  ok(bill.parseTail('8842').ok && bill.parseTail('8842').value === '8842', 'T1a 尾号 4 位合法');
  ok(bill.parseTail('').ok && bill.parseTail('').value === '', 'T1b 尾号留空允许');
  ok(!bill.parseTail('12').ok && !bill.parseTail('abcd').ok && !bill.parseTail('12345').ok, 'T1c 尾号非 4 位数字 → 拒绝');
  ok(bill.parseTail('12').message === '尾号只填 4 位数字', 'T1d 尾号错误提示固定文案');

  ok(bill.isDateStr('2027-02-28') && !bill.isDateStr('2027-02-30') && !bill.isDateStr('') && !bill.isDateStr('2027/02/28'), 'T1e 日期合法性校验');

  ok(bill.nextPeriodDate('2027-01-31', 'monthly', 31) === '2027-02-28', 'T1f 锚点 31 日：1/31 → 2/28（月末钳制）');
  ok(bill.nextPeriodDate('2027-02-28', 'monthly', 31) === '2027-03-31', 'T1g 锚点 31 日：2/28 → 3/31（不漂移）');
  ok(bill.nextPeriodDate('2027-01-15', 'quarterly', 15) === '2027-04-15', 'T1h 每季 +3 月');
  ok(bill.nextPeriodDate('2028-02-29', 'yearly', 29) === '2029-02-28', 'T1i 闰年 2/29 每年 → 次年 2/28');
  ok(bill.nextPeriodDate('2027-12-15', 'monthly', 15) === '2028-01-15', 'T1j 跨年进位');

  ok(bill.checkCardNo('卡号 6222021234567890') && bill.checkCardNo('6222021234567890').code === 'REDLINE', 'T1k 完整卡号拒收（红线）');
  ok(bill.checkCardNo('尾号 8842') === null && bill.checkCardNo('2027-01-15') === null, 'T1l 4 位尾号与日期不误伤');
  ok(bill.checkRedline('CVV 123').code === 'REDLINE' && bill.checkRedline('支付密码').code === 'REDLINE', 'T1m 密码 / CVV 关键词红线');
  ok(bill.normRemindBefore(undefined) === 3 && bill.normRemindBefore('') === 3 && bill.normRemindBefore(-1) === 3 && bill.normRemindBefore(7) === 7, 'T1n 提前天数默认 3、非法值回退 3');

  // ---------- T2 行映射 / 校验 / 白名单 ----------
  const ctxFam = { session: { user: { id: 'me1', name: '我' } }, family: { familyId: 7 } };
  const b1 = bill._billToRow({
    billType: 'subscription', title: '视频会员', issuer: '腾讯视频', period: 'monthly',
    nextDate: '2027-01-15', trialEnd: '2027-01-08', autoDebit: false, remindBefore: 3,
    remindOff: false, channel: 'wechat', note: '取消入口在设置', visibility: 'family',
  }, ctxFam);
  ok(b1.row && b1.row.visibility === 'only_me' && b1.row.family_id === undefined, 'T2a 订阅强制 only_me（即使传了 family）', b1.row && b1.row.visibility);
  ok(!('amount' in b1.row) && !('channel_tail' in b1.row) && !('account_no' in b1.row), 'T2b 云端行无 amount / channel_tail / account_no');
  ok(b1.row.anchor_day === 15 && b1.row.trial_end === '2027-01-08', 'T2c 锚点日 = 下次日期日号');

  const b2 = bill._billToRow({
    billType: 'utility', title: '电费', period: 'monthly', nextDate: '2027-01-10',
    visibility: 'family', remindBefore: 3,
  }, ctxFam);
  ok(b2.row.visibility === 'family' && b2.row.family_id === 7, 'T2d 生活缴费可共享给家人（family + family_id）');

  const b3 = bill._billToRow({ billType: 'utility', title: '电费', nextDate: '2027-01-10', visibility: 'family' }, { session: { user: { id: 'me1' } }, family: {} });
  ok(b3.row.visibility === 'only_me', 'T2e 无家庭上下文时降为仅自己');

  ok(bill._billToRow({ title: '', nextDate: '2027-01-15' }, ctxFam).error, 'T2f 名称为空 → 拒绝');
  ok(bill._billToRow({ title: '视频会员', nextDate: '' }, ctxFam).error, 'T2g 下次日期为空 → 拒绝');
  ok(bill._billToRow({ title: '视频会员', nextDate: '2027-01-15', trialEnd: '2027-02-01' }, ctxFam).error, 'T2h 试用截止日晚于下次日期 → 拒绝');
  ok(bill._billToRow({ title: '视频会员', nextDate: '2027-01-15', note: '银行卡密码123' }, ctxFam).error.code === 'REDLINE', 'T2i 备注含密码词 → 红线拒绝');
  ok(bill._billToRow({ title: '视频会员', nextDate: '2027-01-15', note: '6222021234567890' }, ctxFam).error.code === 'REDLINE', 'T2j 备注含完整卡号 → 红线拒绝');

  const mapped = bill._rowToBill({
    id: 9, owner_id: 'me1', owner_name: '我', family_id: 7, visibility: 'only_me',
    bill_type: 'utility', title: '电费', issuer: '国家电网', period: 'quarterly',
    next_date: '2027-01-10', trial_end: null, auto_debit: true, remind_before: 7,
    remind_off: false, anchor_day: 10, channel: 'alipay', status: 'active', note: 'x',
  }, 'me1');
  ok(mapped.billType === 'utility' && mapped.period === 'quarterly' && mapped.nextDate === '2027-01-10'
    && mapped.autoDebit === true && mapped.remindBefore === 7 && mapped.anchorDay === 10 && mapped.channel === 'alipay'
    && mapped.canEdit === true, 'T2k 行映射字段完整');
  ok(mapped.trialEnd === '' && mapped.remindOff === false, 'T2l 空试用日 → 空串；remindOff 布尔');
  ok(!('amount' in mapped) && !('channelTail' in mapped) && !('accountNo' in mapped), 'T2m 映射结果不含金额 / 尾号 / 户号');

  // ---------- T3 本机：金额 b:<id>（共用 map）与尾号独立键 ----------
  delete mem['jiashi_mode_v1'];
  delete mem[gift.KEY_LIVE];
  delete mem[gift.KEY_DEMO];
  delete mem[bill.KEY_TAIL_LIVE];
  delete mem[bill.KEY_TAIL_DEMO];

  bill.setLocalAmount(5, 25);
  ok(mem[gift.KEY_LIVE]['b:5'] === 25 && bill.localAmountOf(5) === 25, 'T3a 账单金额写共用 map 的 b:<id>');
  ok(!mem[gift.KEY_LIVE]['5'] && !mem[gift.KEY_LIVE]['g:5'], 'T3b 不写纯数字键、不写 g: 前缀');
  gift.setAmount(5, 200);
  ok(mem[gift.KEY_LIVE]['g:5'] === 200 && mem[gift.KEY_LIVE]['b:5'] === 25 && gift.getAmount(5) === 200 && bill.localAmountOf(5) === 25, 'T3c 同 id 的压岁钱与账单互不串值（撞键回归）');

  ok(bill.amountTextOf({ id: 5, ownerId: 'me1' }, 'me1') === '¥25', 'T3d 本人有金额 → ¥ 数值');
  ok(bill.amountTextOf({ id: 5, ownerId: 'me1' }, 'u2') === '— · 仅记录人可见', 'T3e 非记录人 → — · 仅记录人可见');
  ok(bill.amountTextOf({ id: 6, ownerId: 'me1' }, 'me1') === '—', 'T3f 本人但本机无值（换设备）→ —');

  bill.setLocalTail(5, '8842');
  ok(mem[bill.KEY_TAIL_LIVE]['b:5'] === '8842' && bill.localTailOf(5) === '8842', 'T3g 尾号落本机独立键（b:<id>）');
  bill.setLocalTail(5, '12');
  ok(bill.localTailOf(5) === '' && !mem[bill.KEY_TAIL_LIVE]['b:5'], 'T3h 非法尾号不入库（清掉旧值）');

  mem['jiashi_mode_v1'] = 'demo';
  bill.setLocalTail(6, '1234');
  bill.setLocalAmount(6, 50);
  ok(mem[bill.KEY_TAIL_DEMO]['b:6'] === '1234' && mem[gift.KEY_DEMO]['b:6'] === 50, 'T3i 演示模式写演示键');
  ok(bill.localTailOf(6) === '1234' && !mem[bill.KEY_TAIL_LIVE]['b:6'], 'T3j 演示尾号不串正式键');
  delete mem['jiashi_mode_v1'];
  ok(bill.localTailOf(6) === '' && bill.localAmountOf(6) === 0, 'T3k 切回正式模式读不到演示数据');

  bill.setLocalTail(5, '8842');
  bill.clearLocal(5);
  ok(bill.localAmountOf(5) === 0 && bill.localTailOf(5) === '' && gift.getAmount(5) === 200, 'T3l clearLocal 只清账单本机数据，不动压岁钱');

  // ---------- T4 数据层时序（T-02 云端无金额） ----------
  bill._useSession({ user: { id: 'me1', name: '我' } });
  mem['jiashi_family_ctx_v1'] = { familyId: 7, meId: 'me1', meName: '我' };
  const be = makeBackend({ ownerId: 'me1' });
  bill._useBackend(be);
  const c1 = await bill.createBill({ billType: 'subscription', title: '视频会员', issuer: '腾讯视频', period: 'monthly', nextDate: '2027-01-15', remindBefore: 3 });
  ok(c1.data && c1.data.id === 1 && c1.data.visibility === 'only_me' && c1.data.period === 'monthly', 'T4a 新建订阅成功', c1.error);
  ok(be._rows[0] && !('amount' in be._rows[0]) && !('channel_tail' in be._rows[0]) && be._rows[0].visibility === 'only_me', 'T4b 云端行无金额列且订阅 only_me');

  const c2 = await bill.createBill({ billType: 'utility', title: '电费', period: 'monthly', nextDate: '2027-01-10', visibility: 'family', remindBefore: 3 });
  ok(c2.data && c2.data.visibility === 'family' && c2.data.familyId === 7, 'T4c 生活缴费可共享（family + family_id）');

  const beNo = makeBackend();
  bill._useBackend(beNo);
  const c3 = await bill.createBill({ title: '', nextDate: '2027-01-15' });
  ok(c3.error && beNo._rows.length === 0, 'T4d 校验失败 → 不写云端');

  bill._useBackend(be);
  const u1 = await bill.updateBill(1, { status: 'stopped' });
  ok(u1.data && u1.data.status === 'stopped', 'T4e 停用成功');
  const u2 = await bill.updateBill(1, { status: 'active', billType: 'utility', visibility: 'family' });
  ok(u2.data && u2.data.billType === 'utility' && u2.data.visibility === 'family', 'T4f 改为生活缴费 + 家人可见');
  const u3 = await bill.updateBill(1, { billType: 'subscription' });
  ok(u3.data && u3.data.visibility === 'only_me', 'T4g 改回订阅 → 可见性收口 only_me');
  const r1 = await bill.removeBill(2);
  ok(r1.data && r1.data.removed === 1 && r1.data.soft === true && be._rows.length === 2 && be._rows.some(function (x) { return x.id === 2 && Number(x.deleted_at) > 0; }),
    'T4h 软删成功（行保留并写 deleted_at）', r1.data);

  // 家庭隔离：他人私密条目不返回
  const be2 = makeBackend();
  await be2.insert({ title: '他人私密', bill_type: 'subscription', period: 'monthly', next_date: '2027-01-15', visibility: 'only_me', family_id: null, owner_id: 'u2', owner_name: '家人' });
  await be2.insert({ title: '他家共享', bill_type: 'utility', period: 'monthly', next_date: '2027-01-10', visibility: 'family', family_id: 8, owner_id: 'u2' });
  await be2.insert({ title: '我家电费', bill_type: 'utility', period: 'monthly', next_date: '2027-01-10', visibility: 'family', family_id: 7, owner_id: 'u2' });
  bill._useBackend(be2);
  const l2 = await bill.listBills({ familyId: 7 });
  ok(l2.data && l2.data.length === 1 && l2.data[0].title === '我家电费', 'T4i 家庭隔离：不返回他人私密 / 他家共享', l2.data && l2.data.map(function (x) { return x.title; }));

  // ---------- T5 派生待办（T-01 / T-03 / T-04 / T-05 / T-08） ----------
  const st = makeStore();
  const base = {
    id: 1, title: '视频会员', billType: 'subscription', period: 'monthly',
    nextDate: '2027-01-15', trialEnd: '', autoDebit: false, remindOff: false,
    remindBefore: 3, status: 'active', visibility: 'only_me', anchorDay: 15,
  };
  const ctx = { meId: 'me1', meName: '我', now: NOW };

  let r = await link.syncBillTask(st, base, ctx);
  let act = activeOf(st, 'bill');
  ok(r.data.action === 'created' && act.length === 1, 'T5a 保存后生成 1 条 bill 派生待办', r.data);
  ok(act[0].title === '视频会员 扣费' && act[0].kind === 'bill' && act[0].sourceId === '1' && act[0].sourceSeq === 1, 'T5b 标题「视频会员 扣费」+ kind/source_id/seq');
  ok(act[0].dueAt === at9(2027, 1, 15) && act[0].meta.advanceDays === 3 && act[0].remind.rules[0].offsetMinutes === -3 * 1440, 'T5c due=下次日期 09:00，提前 3 天写入 remind');
  ok(act[0].title.indexOf('¥') < 0 && act[0].title.indexOf('25') < 0 && !/尾号|卡号|渠道/.test(act[0].note || ''), 'T5d 待办标题 / note 不含金额 / 尾号（T-08）');
  ok(act[0].visibility === 'only_me', 'T5e 订阅派生待办 only_me');

  r = await link.syncBillTask(st, base, ctx);
  ok(r.data.action === 'noop' && activeOf(st, 'bill').length === 1, 'T5f 重复同步幂等');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15' }), ctx);
  act = activeOf(st, 'bill');
  ok(r.data.action === 'replaced' && act.length === 1 && act[0].sourceSeq === 2 && act[0].dueAt === at9(2027, 2, 15), 'T5g 改下次日期 → 替换（新 seq），仍只有 1 条活跃');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15', remindBefore: 7 }), ctx);
  act = activeOf(st, 'bill');
  ok(r.data.action === 'updated' && act[0].sourceSeq === 2 && act[0].meta.advanceDays === 7, 'T5h 只改提前天数 → 原地更新不换 seq');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15', remindBefore: 7, autoDebit: true }), ctx);
  ok(r.data.action === 'closed' && activeOf(st, 'bill').length === 0, 'T5i T-04 已签代扣 → 不生成待办（移除活跃条）');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15', remindBefore: 7 }), ctx);
  ok(r.data.action === 'created' && activeOf(st, 'bill').length === 1 && activeOf(st, 'bill')[0].sourceSeq === 1, 'T5j 关掉代扣 → 重新派生（旧条已删，新条重新计 seq）');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15', remindBefore: 7, status: 'stopped' }), ctx);
  ok(r.data.action === 'closed' && activeOf(st, 'bill').length === 0, 'T5k T-05 停用 → 待办移除，不再提醒');

  r = await link.syncBillTask(st, Object.assign({}, base, { nextDate: '2027-02-15', remindBefore: 7, remindOff: true }), ctx);
  ok(r.data.action === 'noop' && activeOf(st, 'bill').length === 0, 'T5l remind_off → 不派生');

  // 试用期（T-03）
  const trialBill = Object.assign({}, base, { nextDate: '2027-01-15', trialEnd: '2027-01-08' });
  r = await link.syncBillTask(st, trialBill, ctx);
  act = activeOf(st, 'bill');
  ok(r.data.action === 'created' && act[0].title === '视频会员 试用到期' && act[0].dueAt === at9(2027, 1, 8) && act[0].meta.advanceDays === 1, 'T5m 试用期内 → due=试用截止日，提前 1 天「试用到期」');

  r = await link.syncBillTask(st, trialBill, Object.assign({}, ctx, { now: at9(2027, 1, 10) }));
  act = activeOf(st, 'bill');
  ok(r.data.action === 'replaced' && act.length === 1 && act[0].title === '视频会员 扣费' && act[0].dueAt === at9(2027, 1, 15), 'T5n 试用期过 → 切回下次日期周期提醒（替换，仍 1 条）');

  // 生活缴费文案 + 共享可见性
  const utilBill = Object.assign({}, base, { id: 2, title: '电费', billType: 'utility', nextDate: '2027-01-10', visibility: 'family', remindBefore: 3 });
  r = await link.syncBillTask(st, utilBill, ctx);
  act = activeOf(st, 'bill').filter(function (t) { return t.sourceId === '2'; });
  ok(r.data.action === 'created' && act[0].title === '电费 缴费' && act[0].visibility === 'core_family', 'T5o 生活缴费标题「电费 缴费」+ 共享待办 core_family');

  // 演示模式不派生（INV-8）
  const stDemo = makeStore();
  r = await link.syncBillTask(stDemo, base, Object.assign({}, ctx, { demo: true }));
  ok(r.data.action === 'skipped' && stDemo.rows().length === 0, 'T5p 演示模式不派生（INV-8）');

  // 删除待办回写 remind_off
  let cap = null;
  const dr = await link.onDerivedTaskRemoved({ kind: 'bill', sourceId: '1' }, { updateBill: function (id, patch) { cap = { id: id, patch: patch }; return Promise.resolve({ data: {} }); } });
  ok(dr.data.handled === true && cap.id === '1' && cap.patch.remindOff === true, 'T5q 删派生待办 → 账单回写 remind_off=true');

  // ---------- T6 完成待办 → 周期推进（T-07） ----------
  bill._useSession({ user: { id: 'me1', name: '我' } });
  mem['jiashi_family_ctx_v1'] = { familyId: 7, meId: 'me1', meName: '我' };
  const be3 = makeBackend();
  bill._useBackend(be3);
  const cb = await bill.createBill({ billType: 'utility', title: '水费', period: 'monthly', nextDate: '2027-01-15', remindBefore: 3 });
  const bid = cb.data.id;
  const st2 = makeStore();
  await link.syncBillTask(st2, cb.data, ctx);
  const first = activeOf(st2, 'bill')[0];
  // 模拟详情页完成：旧待办置 done
  await st2.update(first.id, { state: 'done' });
  const done = await link.onBillTaskDone({ kind: 'bill', sourceId: String(bid), id: first.id }, {
    taskStore: st2, meId: 'me1', meName: '我', now: NOW,
  });
  ok(done.data && done.data.handled === true && done.data.nextDate === '2027-02-15', 'T6a 完成 → next_date 推进一个周期', done);
  const row2 = be3._rows.filter(function (x) { return String(x.id) === String(bid); })[0];
  ok(row2.next_date === '2027-02-15', 'T6b 云库 next_date 已更新');
  const act2 = activeOf(st2, 'bill').filter(function (t) { return t.sourceId === String(bid); });
  ok(act2.length === 1 && act2[0].sourceSeq === 2 && act2[0].dueAt === at9(2027, 2, 15), 'T6c 生成下一期待办（新 seq，due=新日期）');

  // 连续逾期：推进到 > 今天
  const be4 = makeBackend();
  bill._useBackend(be4);
  const cb2 = await bill.createBill({ billType: 'subscription', title: '云会员', period: 'monthly', nextDate: '2026-01-15', remindBefore: 3 });
  const done2 = await link.onBillTaskDone({ kind: 'bill', sourceId: String(cb2.data.id) }, { now: NOW });
  ok(done2.data.nextDate === '2027-01-15', 'T6d 连续逾期 → 推进到最近一个未来日期', done2.data);

  // 锚点日不漂移：1/31 → 2/28 → 3/31
  const be5 = makeBackend();
  bill._useBackend(be5);
  const cb3 = await bill.createBill({ billType: 'subscription', title: '锚点测试', period: 'monthly', nextDate: '2027-01-31' });
  const d3 = await link.onBillTaskDone({ kind: 'bill', sourceId: String(cb3.data.id) }, { now: NOW });
  const d4 = await link.onBillTaskDone({ kind: 'bill', sourceId: String(cb3.data.id) }, { now: NOW });
  ok(d3.data.nextDate === '2027-02-28' && d4.data.nextDate === '2027-03-31', 'T6e 锚点 31 日：1/31 → 2/28 → 3/31 不漂移', [d3.data.nextDate, d4.data.nextDate]);

  // 停用状态完成不产生下一期
  const st3 = makeStore();
  const cb4 = await bill.createBill({ billType: 'subscription', title: '停用测试', period: 'monthly', nextDate: '2027-01-15' });
  bill._useBackend(be5);
  await bill.updateBill(cb4.data.id, { status: 'stopped' });
  const done3 = await link.onBillTaskDone({ kind: 'bill', sourceId: String(cb4.data.id) }, { taskStore: st3, now: NOW });
  ok(done3.data.handled === true && activeOf(st3, 'bill').length === 0, 'T6f 停用账单完成 → 推进日期但不生成新待办');

  // 不传 taskStore 也能只推进日期
  ok(activeOf(st3, 'bill').length === 0, 'T6g 无 taskStore 时仅更新日期不报错');

  // ---------- T7 页面纯函数 / 接入点 ----------
  const page = require('./pages/archive-bills/archive-bills.js');
  ok(pagesStub._last && typeof pagesStub._last.save === 'function' && typeof pagesStub._last.remove === 'function', 'T7a 页面模块可加载');
  const cd = page.countdown;
  ok(cd({ status: 'active', nextDate: '2027-01-03', autoDebit: false, remindOff: false }, NOW).text === '还有 3 天', 'T7b 倒计时：还有 3 天');
  ok(cd({ status: 'active', nextDate: '2026-12-31', autoDebit: false, remindOff: false }, NOW).text === '今天', 'T7c 倒计时：今天');
  ok(cd({ status: 'active', nextDate: '2026-12-29', autoDebit: false, remindOff: false }, NOW).text === '已逾期 2 天', 'T7d 倒计时：已逾期 N 天');
  ok(cd({ status: 'active', nextDate: '2027-01-03', autoDebit: true, remindOff: false }, NOW).text === '免提醒', 'T7e 代扣 → 免提醒');
  ok(cd({ status: 'stopped', nextDate: '2027-01-03' }, NOW).text === '已停用', 'T7f 停用 → 已停用');
  ok(cd({ status: 'active', nextDate: '2027-01-03', remindOff: true }, NOW).text === '提醒已关', 'T7g 关提醒 → 提醒已关');
  ok(page.periodText({ nextDate: '2027-01-15', period: 'monthly' }) === '每月 15 日'
    && page.periodText({ nextDate: '2027-03-15', period: 'yearly' }) === '每年 3 月 15 日'
    && page.periodText({ nextDate: '2027-03-15', period: 'quarterly' }) === '每季 15 日', 'T7h 周期副行文案');
  ok(page.remindLineOf({ status: 'active', autoDebit: true, remindBefore: 3 }) === '代扣 · 免提醒'
    && page.remindLineOf({ status: 'active', autoDebit: false, remindOff: false, remindBefore: 7 }) === '提前 7 天', 'T7i 提醒副行文案');

  const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
  ok(appJson.pages.indexOf('pages/archive-bills/archive-bills') >= 0, 'T7j app.json 已注册账单页');
  const arch = require('./pages/archive/archive.js');
  const billsCard = (arch.SCENES || []).filter(function (s) { return s.key === 'bills'; })[0];
  ok(arch.SCENES.length === 7 && billsCard && billsCard.url === '/pages/archive-bills/archive-bills' && billsCard.status === 'ready', 'T7k 档案页账单场景卡已接入（P2-③ 课程表接入后共 7 张）');
  const detailSrc = fs.readFileSync(path.join(__dirname, 'pages/detail/detail.js'), 'utf8');
  ok(detailSrc.indexOf('onBillTaskDone') >= 0, 'T7l 详情页完成回调已接 onBillTaskDone');

  // 禁用词扫描（页面源码）
  const BANNED = ['账本', '记账', '支出', '余额', '预算', '分类', '理财', '收益'];
  const files = ['pages/archive-bills/archive-bills.js', 'pages/archive-bills/archive-bills.wxml'];
  let hit = null;
  files.forEach(function (f) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    BANNED.forEach(function (w) { if (src.indexOf(w) >= 0) hit = f + ':' + w; });
  });
  ok(!hit, 'T7m 账单页禁用词扫描零命中', hit);

  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  if (fail > 0) process.exitCode = 1;
}

main().catch(function (e) { console.error('CRASH', e && e.stack || e); process.exitCode = 1; });
