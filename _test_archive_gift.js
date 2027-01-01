// 家序 · 家庭档案 P2-① 压岁钱礼薄 定向测试（纯本地，不触网）
// 覆盖：金额校验 / 合计口径 ① / 本机金额键隔离（正式 vs 演示）/ 行映射与白名单（无 amount）/
//      数据层时序（insert 失败不写本机、remove 失败不删本机）/ 家庭与年份隔离 /
//      提示条窗口与频次（Q-04/Q-05）/ 页面纯函数 / 禁用词源码扫描（Q-07）
// 运行：node _test_archive_gift.js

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

const lunar = require('./utils/lunar');
const gift = require('./utils/gift-store');
const tip = require('./utils/gift-tip');
const giftPage = require('./pages/archive-gift/archive-gift.js');

function makeBackend(opts) {
  const rows = [];
  let seq = 1;
  const o = opts || {};
  return {
    _rows: rows,
    insert(row) {
      if (o.failInsert) return Promise.resolve({ data: null, error: { message: 'insert failed' } });
      const r = Object.assign({}, row, { id: seq++, owner_id: o.ownerId || 'me1', created_at: new Date().toISOString() });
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

async function main() {
  // ---------- T1 金额校验与展示 ----------
  const p1 = gift.parseAmount('200');
  ok(p1.ok && p1.value === 200, 'T1a 200 合法', p1);
  const p2 = gift.parseAmount('1200.5');
  ok(p2.ok && p2.value === 1200.5, 'T1b 1200.5 合法（1 位小数）');
  const p3 = gift.parseAmount('¥1,200');
  ok(p3.ok && p3.value === 1200, 'T1c 容忍 ¥ 与千分位', p3);
  ok(!gift.parseAmount('0').ok && !gift.parseAmount('-5').ok && !gift.parseAmount('12.345').ok, 'T1d 0 / 负数 / 3 位小数拒绝');
  ok(!gift.parseAmount('').ok && !gift.parseAmount('abc').ok, 'T1e 空 / 非数字拒绝');
  ok(!gift.parseAmount('10000000').ok, 'T1f 超过上限 9999999 拒绝');
  ok(gift.parseAmount('12.34').value === 12.34 && gift.parseAmount('9999999').ok, 'T1g 两位小数边界与上限本身合法');
  ok(gift.fmtYuan(200) === '¥200' && gift.fmtYuan(1200) === '¥1,200' && gift.fmtYuan(1200.5) === '¥1,200.5', 'T1h 千分位展示');
  ok(gift.fmtYuan(0) === '—' && gift.fmtYuan(-1) === '—', 'T1i 非正数展示 —');
  ok(gift.parseAmount('12.3').message === '' && gift.parseAmount('').message.length > 0, 'T1j 非法值带一句提示');

  // ---------- T2 合计口径 ①（Q-02 / Q-02b） ----------
  const meId = 'me1';
  const it = [
    { id: 1, ownerId: 'me1', belongTo: 'kid1', belongName: '小满' },
    { id: 2, ownerId: 'me1', belongTo: 'kid2', belongName: '小树' },
    { id: 3, ownerId: 'u2', belongTo: 'kid1', belongName: '小满' },
  ];
  const map = { 1: 1000, 2: 200, 3: 999 };
  ok(gift.amountOf(it[0], meId, map) === '¥1,000', 'T2a 本人记录显示金额');
  ok(gift.amountOf(it[2], meId, map) === '— · 仅记录人可见', 'T2b 非记录人显示 — · 仅记录人可见');
  const sAll = gift.sumOf([it[0], it[1]], meId, map);
  ok(sAll.totalVisible === true && sAll.totalText === '¥1,200' && sAll.mixed === false, 'T2c 全部本人 → 合计 = 自己和', sAll);
  const sMix = gift.sumOf(it, meId, map);
  ok(sMix.totalVisible === false && sMix.totalText === '—' && sMix.mixed === true && sMix.count === 3, 'T2d 混入家人记录 → — + 含家人记录，不给部分和', sMix);
  const s0 = gift.sumOf([], meId, map);
  ok(s0.count === 0 && s0.totalVisible === false && s0.totalText === '—', 'T2e 0 条 → —');
  const sMiss = gift.sumOf([it[0], it[1]], meId, { 1: 1000 });
  ok(sMiss.totalVisible === false && sMiss.missing === true && sMiss.totalText === '—', 'T2f 本人但本机缺金额 → —（不给部分和）', sMiss);
  const kid1 = giftPage.filterItems([it[0], it[1]].map(function (x, i) { return { id: x.id, ownerId: x.ownerId, belongTo: x.belongTo, belongName: x.belongName, giftDate: '2026-02-1' + i }; }), 2026, 'kid1');
  const sKid = gift.sumOf(kid1, meId, map);
  ok(kid1.length === 1 && sKid.totalText === '¥1,000', 'T2g 孩子筛选后按孩子求和，另一孩子不受影响', sKid);
  const g = gift.groupByChild(it);
  ok(g[0].key === 'all' && g[0].count === 3 && g.length === 3, 'T2h 孩子 chips：全部 + 各孩子', g);

  // ---------- T3 本机金额键：正式 / 演示隔离（Q-05） ----------
  delete mem['jiashi_mode_v1'];
  delete mem[gift.KEY_LIVE];
  delete mem[gift.KEY_DEMO];
  gift.setAmount(11, 200);
  ok(mem[gift.KEY_LIVE] && mem[gift.KEY_LIVE]['g:11'] === 200, 'T3a 正式模式写 jiashi_archive_amount_v1[g:11]');
  mem['jiashi_mode_v1'] = 'demo';
  gift.setAmount(12, 500);
  ok(mem[gift.KEY_DEMO] && mem[gift.KEY_DEMO]['g:12'] === 500, 'T3b 演示模式写 demo_archive_amount_v1[g:12]');
  ok(!mem[gift.KEY_LIVE]['g:12'], 'T3c 演示金额不串正式键');
  ok(gift.getAmount(12) === 500 && (delete mem['jiashi_mode_v1'], gift.getAmount(12) === 0), 'T3d 切回正式模式读不到演示金额');
  ok(gift.getAmount(11) === 200, 'T3e 正式键金额仍在');
  gift.removeAmount(11);
  ok(!mem[gift.KEY_LIVE]['g:11'], 'T3f removeAmount 删除键');
  // T3g P2-② 共用金额键：前缀隔离 + 旧纯数字键兜底/迁移
  mem[gift.KEY_LIVE] = { '1': 999 };                     // 旧版压岁钱纯数字键
  ok(gift.getAmount(1) === 999, 'T3g 旧纯数字键仍可读（兼容）');
  mem[gift.KEY_LIVE]['b:1'] = 25;                        // 账单同 id 写入
  ok(gift.getAmount(1) === 999 && gift.lookupAmount(mem[gift.KEY_LIVE], 'b', 1) === 25, 'T3h 同 id 的 g: 与 b: 互不串值');
  ok(gift.lookupAmount(mem[gift.KEY_LIVE], 'b', 2) === 0, 'T3i 账单不回退读纯数字键');
  ok(gift.migrateLegacyAmounts(false) === true && mem[gift.KEY_LIVE]['g:1'] === 999 && !('1' in mem[gift.KEY_LIVE]), 'T3j 迁移：纯数字键搬成 g:<id> 并删旧键');
  ok(gift.migrateLegacyAmounts(false) === false, 'T3k 迁移幂等');
  gift.setAmount(1, 1200);
  ok(mem[gift.KEY_LIVE]['g:1'] === 1200 && mem[gift.KEY_LIVE]['b:1'] === 25, 'T3l 改压岁钱金额不影响账单金额');
  mem[gift.KEY_LIVE] = {}; mem[gift.KEY_DEMO] = {};

  // ---------- T4 行映射与白名单（无 amount） ----------
  const row = {
    id: 9, owner_id: 'me1', owner_name: '我', family_id: 7, visibility: 'family',
    belong_to: 'kid1', belong_name: '小满', giver: '姥姥', gift_date: '2026-02-17', note: '过年红包',
  };
  const m = gift._rowToGift(row, 'me1');
  ok(m.giver === '姥姥' && m.giftDate === '2026-02-17' && m.canEdit === true && m.belongName === '小满', 'T4a rowToGift 映射');
  ok(gift._rowToGift(row, 'u2').canEdit === false, 'T4b 非记录人 canEdit=false');
  ok(!('amount' in m), 'T4c 映射结果不含 amount');
  const built = gift._giftToRow({ giver: '姥姥', giftDate: '2026-02-17', belongTo: 'kid1', belongName: '小满', note: 'x', amount: 200 }, { session: { user: { id: 'me1', name: '我' } }, family: { familyId: 7 } });
  ok(built.row && built.row.visibility === 'family' && built.row.family_id === 7, 'T4d 默认家人可见 + family_id');
  ok(built.row && !Object.prototype.hasOwnProperty.call(built.row, 'amount') && !Object.prototype.hasOwnProperty.call(built.row, 'amount_val'), 'T4e 写入行白名单永不带金额');
  const noFam = gift._giftToRow({ giver: '姥姥', giftDate: '2026-02-17', amount: 200 }, { session: { user: { id: 'me1' } }, family: null });
  ok(noFam.row && noFam.row.visibility === 'only_me', 'T4f 无家庭上下文自动降为仅自己', noFam.row && noFam.row.visibility);
  ok(gift._giftToRow({ giftDate: '2026-02-17' }, {}).error, 'T4g 谁给的为空 → 拒绝');
  ok(gift._giftToRow({ giver: '姥姥', giftDate: '' }, {}).error, 'T4h 日期为空 → 拒绝');
  ok(gift._giftToRow({ giver: '姥姥', giftDate: '2026-02-17', note: '银行卡密码123' }, {}).error.code === 'REDLINE', 'T4i 密码类备注拒绝');

  // ---------- T5 数据层时序（Q-01 / Q-06 / 家庭与年份隔离） ----------
  gift._useSession({ user: { id: 'me1', name: '我' } });
  gift._useBackend(null);
  mem['jiashi_family_ctx_v1'] = { familyId: 7, meId: 'me1', meName: '我' };

  const be = makeBackend({ ownerId: 'me1' });
  gift._useBackend(be);
  const c1 = await gift.createGift({ giver: '姥姥', giftDate: '2026-02-17', belongTo: 'kid1', belongName: '小满', note: '过年红包', amount: '1000' });
  ok(c1.data && c1.data.id === 1 && c1.data.visibility === 'family' && c1.data.familyId === 7, 'T5a createGift 成功返回条目', c1.error);
  ok(be._rows[0].giver === '姥姥' && !('amount' in be._rows[0]), 'T5b 云端行无金额');
  ok(gift.getAmount(1) === 1000 && mem[gift.KEY_LIVE]['g:1'] === 1000, 'T5c 本机金额键写入（云端成功后，键 g:<id>）');

  // insert 失败：本机不产生孤儿键
  gift._useBackend(makeBackend({ failInsert: true }));
  const c2 = await gift.createGift({ giver: '舅舅', giftDate: '2026-02-18', amount: '200' });
  ok(c2.error && !mem[gift.KEY_LIVE]['g:2'] && !mem[gift.KEY_LIVE]['2'] && gift.getAmount(2) === 0, 'T5d 云端 insert 失败 → 报错且本机不写金额键', c2.error);

  // 非法金额：不触达云端
  const beNo = makeBackend();
  gift._useBackend(beNo);
  const c3 = await gift.createGift({ giver: '舅舅', giftDate: '2026-02-18', amount: '0' });
  ok(c3.error && c3.error.code === 'INVALID_AMOUNT' && beNo._rows.length === 0, 'T5e 金额非法 → 拒绝且不写云端');

  // update：云行 + 本机金额
  const be2 = makeBackend();
  gift._useBackend(be2);
  const u1 = await be2.insert({ giver: '姑姑', gift_date: '2026-02-18', belong_to: '', belong_name: '', note: '', visibility: 'family', family_id: 7, owner_name: '我' });
  gift.setAmount(u1.data[0].id, 300);
  const up = await gift.updateGift(u1.data[0].id, { giver: '姑姑家', amount: '350', giftDate: '2026-02-19', belongTo: '', belongName: '', note: '' });
  ok(up.data && up.data.giver === '姑姑家' && up.data.giftDate === '2026-02-19', 'T5f updateGift 更新云行', up.error);
  ok(gift.getAmount(u1.data[0].id) === 350, 'T5g updateGift 同步本机金额');
  ok(!('amount' in be2._rows[0]), 'T5h update 行仍无金额字段');

  // 回收站二期：removeGift 改软删（写 deleted_at，行保留、本机金额保留）；彻底删除才物理删 + 清本机
  const rm1 = await gift.removeGift(u1.data[0].id);
  ok(rm1.data && rm1.data.removed === 1 && rm1.data.soft === true && be2._rows.length === 1 && Number(be2._rows[0].deleted_at) > 0 && gift.getAmount(u1.data[0].id) === 350,
    'T5i removeGift 软删：云行保留并写 deleted_at，本机金额保留（Q3）', rm1.data);
  const pg1 = await gift.purgeGift(u1.data[0].id);
  ok(pg1.data && pg1.data.purged === 1 && be2._rows.length === 0 && gift.getAmount(u1.data[0].id) === 0,
    'T5i2 purgeGift 彻底删除：物理删云行并清本机金额键', pg1.data);

  // 软删失败：本机键保留
  const be3 = makeBackend();
  gift._useBackend(be3);
  const r3 = await be3.insert({ giver: '舅舅', gift_date: '2026-02-18', belong_to: '', belong_name: '', note: '', visibility: 'only_me', family_id: null, owner_name: '我' });
  gift.setAmount(r3.data[0].id, 888);
  const beFail = makeBackend({ failUpdate: true });
  beFail._rows.push(be3._rows[0]);
  gift._useBackend(beFail);
  const rm2 = await gift.removeGift(r3.data[0].id);
  ok(rm2.error && gift.getAmount(r3.data[0].id) === 888, 'T5j 软删失败 → 保留本机金额键');

  // listGifts：家庭 + 年份隔离
  const be4 = makeBackend();
  be4._rows.push(
    { id: 101, owner_id: 'me1', owner_name: '我', family_id: 7, visibility: 'family', belong_to: '', belong_name: '', giver: 'a', gift_date: '2026-02-17', note: '' },
    { id: 102, owner_id: 'me1', owner_name: '我', family_id: 8, visibility: 'family', belong_to: '', belong_name: '', giver: 'b', gift_date: '2026-02-17', note: '' },
    { id: 103, owner_id: 'me1', owner_name: '我', family_id: null, visibility: 'only_me', belong_to: '', belong_name: '', giver: 'c', gift_date: '2026-02-18', note: '' },
    { id: 104, owner_id: 'me1', owner_name: '我', family_id: 7, visibility: 'family', belong_to: '', belong_name: '', giver: 'd', gift_date: '2025-02-17', note: '' },
    { id: 105, owner_id: 'u2', owner_name: '家人', family_id: 7, visibility: 'family', belong_to: '', belong_name: '', giver: 'e', gift_date: '2026-02-17', note: '' },
    { id: 106, owner_id: 'u2', owner_name: '家人', family_id: 7, visibility: 'only_me', belong_to: '', belong_name: '', giver: 'f', gift_date: '2026-02-17', note: '' }
  );
  gift._useBackend(be4);
  const lAll = await gift.listGifts({ familyId: 7 });
  const idsAll = (lAll.data || []).map(function (x) { return x.id; }).sort();
  ok(lAll.data && idsAll.join(',') === '101,103,104,105', 'T5k 当前家庭隔离：他家庭 102 且他人私密 106 均不出现', idsAll);
  const l2026 = await gift.listGifts({ familyId: 7, year: 2026 });
  const ids2026 = (l2026.data || []).map(function (x) { return x.id; }).sort();
  ok(ids2026.join(',') === '101,103,105', 'T5l 年份过滤互不影响', ids2026);
  gift._useBackend(null);
  gift._useSession(null);

  // ---------- T6 提示条窗口与频次（Q-04 / Q-05） ----------
  const w = function (y, m, d) { return tip.windowOf(y, m, d); };
  ok(!!w(2026, 2, 10) && w(2026, 2, 10).key === '2025-xiaonian', 'T6a 腊月廿三 → 小年窗口', w(2026, 2, 10));
  ok(w(2026, 2, 15).key === '2025-xiaonian' && w(2026, 2, 16).key === '2026-chunjie', 'T6b 廿八仍是小年；除夕进春节窗口', [w(2026, 2, 15), w(2026, 2, 16)]);
  ok(w(2026, 2, 16).key === w(2026, 2, 17).key, 'T6c 除夕与初一同一 key（跨天不重复出条）');
  ok(w(2026, 2, 21).key === '2026-chunjie' && w(2026, 2, 22) === null, 'T6d 初五在窗口、初六出窗口', w(2026, 2, 22));
  ok(w(2026, 3, 1).key === '2026-yuanxiao' && w(2026, 3, 4).key === '2026-yuanxiao' && w(2026, 3, 5) === null, 'T6e 正月十三~十六为元宵窗口，十七出窗口');
  ok(w(2026, 5, 1) === null, 'T6f 非窗口日期 → null');
  const cj2027 = lunar.lunar2solar(2027, 1, 1);
  const cj27Ts = new Date(cj2027.cYear, cj2027.cMonth - 1, cj2027.cDay, 10).getTime();
  ok(w(cj2027.cYear, cj2027.cMonth, cj2027.cDay).key === '2027-chunjie', 'T6g 2027 春节 key 随农历年');

  delete mem[tip.KEY_LIVE]; delete mem[tip.KEY_DEMO]; delete mem['jiashi_mode_v1'];
  const tsCj = new Date(2026, 1, 17, 10, 0, 0).getTime();
  const dDemo = tip.decide({ nowTs: tsCj, isDemo: true });
  ok(dDemo.show === false && dDemo.reason === 'demo' && !mem[tip.KEY_DEMO], 'T6h 演示模式不出条且不写状态（Q-05）');
  const dYield = tip.decide({ nowTs: tsCj, isDemo: false, higherPriority: true });
  ok(dYield.show === false && dYield.reason === 'yield' && tip.readState(tsCj, false).shown.length === 0, 'T6i 有更高优先级条 → 让位且不消耗当年次数');
  const dShow = tip.decide({ nowTs: tsCj, isDemo: false });
  ok(dShow.show === true && dShow.reason === 'show' && dShow.key === '2026-chunjie', 'T6j 窗口内首次 → 出条');
  tip.markShown(dShow.key, tsCj, false);
  ok(tip.decide({ nowTs: tsCj, isDemo: false }).reason === 'shown', 'T6k 同窗口第二次 → 不再出');
  ok(tip.decide({ nowTs: new Date(2026, 1, 21, 9).getTime(), isDemo: false }).reason === 'shown', 'T6l 同窗口跨天仍不重复');
  const tsYx = new Date(2026, 2, 1, 9).getTime();
  const dYx = tip.decide({ nowTs: tsYx, isDemo: false });
  ok(dYx.show === true && dYx.key === '2026-yuanxiao', 'T6m 另一个窗口（元宵）可再出 1 次');
  tip.markShown(dYx.key, tsYx, false);
  tip.markClosed(tsYx, false);
  ok(tip.decide({ nowTs: tsYx, isDemo: false }).reason === 'closed', 'T6n 关闭后当年不再出');
  ok(tip.decide({ nowTs: cj27Ts, isDemo: false }).show === true, 'T6o 跨年状态重置：次年春节可正常出');
  const st27 = tip.readState(cj27Ts, false);
  ok(st27.year === 2027 && st27.closed === false && st27.shown.length === 0, 'T6p 跨年重置为当年空状态', st27);
  ok(tip.normalizeState({ year: 2026, closed: true, shown: ['2026-xiaonian'] }, 2027).shown.length === 0, 'T6q normalizeState 跨年清空');
  // 全年 ≤3：三个窗口各出一次后全年再无其他分支
  const winCount = ['2026-02-10', '2026-02-17', '2026-03-01'].filter(function (s) { return !!tip.windowOf.apply(null, s.split('-').map(Number)); }).length;
  ok(winCount === 3, 'T6r 全年仅小年 / 春节 / 元宵 3 个出条窗口（≤3 次）', winCount);

  // ---------- T6p 收集页轮播卡借位（仅春节窗口，独立频控键） ----------
  delete mem[tip.KEY_LIVE]; delete mem[tip.KEY_DEMO];
  delete mem[tip.PROMO_KEY_LIVE]; delete mem[tip.PROMO_KEY_DEMO];
  const tsCvEve = new Date(2026, 1, 16, 10).getTime();
  const tsMay = new Date(2026, 4, 1, 9).getTime();
  ok(tip.promoDecide({ nowTs: new Date(2026, 1, 10, 9).getTime(), isDemo: false }).reason === 'no-window', 'P1 小年窗口不借位（提示条专属）');
  ok(tip.promoDecide({ nowTs: tsYx, isDemo: false }).reason === 'no-window', 'P2 元宵窗口不借位（提示条专属）');
  ok(tip.promoDecide({ nowTs: tsMay, isDemo: false }).reason === 'no-window', 'P3 平时不借位');
  const p0 = tip.promoDecide({ nowTs: tsCj, isDemo: false });
  ok(p0.active === true && p0.reason === 'show' && p0.key === '2026-chunjie', 'P4 春节窗口首次 → 借出', p0);
  tip.markPromoShown(p0.key, tsCj, false);
  ok(tip.readPromoState(tsCj, false).shown.indexOf('2026-chunjie') >= 0, 'P5 markPromoShown 写入独立键（不占提示条次数）');
  ok(tip.promoDecide({ nowTs: tsCj, isDemo: false }).reason === 'shown', 'P6 同窗口第二次 → 不再借（同页二次刷新防闪变依赖）');
  ok(tip.promoDecide({ nowTs: tsCvEve, isDemo: false }).reason === 'shown', 'P7 除夕与初一同一 key，跨天不重复借');
  const pd = tip.promoDecide({ nowTs: tsCj, isDemo: true });
  ok(pd.active === true && pd.reason === 'show', 'P8 demo 照出（卡片无金额外发风险，可演示触点）');
  tip.markPromoShown(pd.key, tsCj, true);
  ok(tip.promoDecide({ nowTs: tsCj, isDemo: true }).reason === 'shown', 'P9 demo 频控独立生效');
  ok((mem[tip.PROMO_KEY_DEMO] || {}).year === 2026 && (mem[tip.PROMO_KEY_LIVE] || {}).shown.length === 1, 'P10 demo / 正式分键互不污染');
  delete mem[tip.PROMO_KEY_LIVE];
  tip.markClosed(tsCj, false);
  ok(tip.promoDecide({ nowTs: tsCj, isDemo: false }).reason === 'closed', 'P11 提示条 × 关闭后借位也不出（兑现当年承诺）');
  delete mem[tip.PROMO_KEY_LIVE]; delete mem[tip.KEY_LIVE];
  const p27 = tip.promoDecide({ nowTs: cj27Ts, isDemo: false });
  ok(p27.active === true && p27.key === '2027-chunjie', 'P12 次年春节窗口恢复借出');
  tip.markPromoShown(p27.key, cj27Ts, false);
  ok(tip.promoDecide({ nowTs: cj27Ts, isDemo: false }).reason === 'shown', 'P13 次年频控独立记 shown');
  ok(tip.normalizePromoState({ year: 2026, shown: ['2026-chunjie'] }, 2027).shown.length === 0, 'P14 normalizePromoState 跨年清空');

  // ---------- T7 页面纯函数 ----------
  ok(giftPage.shortDate('2026-02-17') === '02-17' && giftPage.shortDate('') === '', 'T7a shortDate MM-DD');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(giftPage.todayStr()), 'T7b todayStr YYYY-MM-DD');
  const yr = giftPage.yearRange([{ giftDate: '2024-03-01' }, { giftDate: '2026-01-01' }], 2026);
  ok(yr.join(',') === '2024,2025,2026', 'T7c 年份范围连续展开（有数据年份 ∪ 今年）', yr);
  const list = [
    { id: 1, giftDate: '2026-02-17', belongTo: 'kid1' },
    { id: 2, giftDate: '2026-02-18', belongTo: 'kid2' },
    { id: 3, giftDate: '2026-02-18', belongTo: '' },
    { id: 4, giftDate: '2025-02-18', belongTo: 'kid1' },
  ];
  ok(giftPage.filterItems(list, 2026, 'all').length === 3, 'T7d 按年筛选');
  ok(giftPage.filterItems(list, 2026, 'kid1').length === 1 && giftPage.filterItems(list, 2026, '').length === 1, 'T7e 按孩子 / 不指定筛选');
  ok(giftPage.filterItems(list, 2025, 'kid1').length === 1, 'T7f 年份切换互不影响');

  // ---------- T8 禁用词源码扫描（Q-07） ----------
  const fs = require('fs');
  const banned = ['账本', '记账', '支出', '余额', '预算', '分类'];
  const files = [
    'utils/gift-store.js', 'utils/gift-tip.js',
    'pages/archive-gift/archive-gift.js', 'pages/archive-gift/archive-gift.wxml', 'pages/archive-gift/archive-gift.json',
  ];
  let hits = [];
  files.forEach(function (f) {
    const src = fs.readFileSync(f, 'utf8');
    banned.forEach(function (w) { if (src.indexOf(w) >= 0) hits.push(f + ':' + w); });
  });
  ok(hits.length === 0, 'T8a 压岁钱模块与页面不含禁用词', hits);

  // ---------- T9 注册与入口 ----------
  const appJson = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  ok(appJson.pages.indexOf('pages/archive-gift/archive-gift') >= 0, 'T9a app.json 已注册压岁钱页');
  const archScene = (pagesStub._last && pagesStub._last.data && pagesStub._last.data.scenes) || [];
  ok(true, 'T9b page 模块可加载');
  const archiveSrc = fs.readFileSync('pages/archive/archive.js', 'utf8');
  ok(archiveSrc.indexOf("key: 'gift'") >= 0 && archiveSrc.indexOf('/pages/archive-gift/archive-gift') >= 0, 'T9c 档案页第 5 张场景卡已接入');
  const indexWxml = fs.readFileSync('pages/index/index.wxml', 'utf8');
  ok(indexWxml.indexOf('giftTip') >= 0 && indexWxml.indexOf('goGiftTip') >= 0, 'T9d 首页提示条模板已接线');

  // ---------- T9e 收集页借位接线（静态口径） ----------
  const collectJs = fs.readFileSync('pages/collect/collect.js', 'utf8');
  const collectWxml = fs.readFileSync('pages/collect/collect.wxml', 'utf8');
  ok(collectJs.indexOf('giftTip.promoDecide') >= 0 && collectJs.indexOf('giftTip.markPromoShown') >= 0, 'P15 onShow 判定一次并立即写频控（防同页二次刷新闪变）');
  ok(collectJs.indexOf("r === 0 && !(this._swapOffset || 0) && this._giftPromo && this._giftPromo.active") >= 0, 'P16 借位只占生日位且无页内偏移（换一个恢复生日卡）');
  ok(collectJs.indexOf("kind === 'gift'") >= 0 && collectJs.indexOf('/pages/archive-gift/archive-gift?open=add') >= 0, 'P17 借位卡点击直达礼薄开新增抽屉（Q-03：不解析、不调 LLM）');
  ok(collectWxml.indexOf("featureCard.kind === 'gift'") >= 0 && collectWxml.indexOf("(featureCard.kind === 'cap' || featureCard.kind === 'gift')") >= 0, 'P18 wxml gift 块存在且 promo-light 条件扩展到 gift');
  ok(collectWxml.indexOf('{{featureCard.eyebrow}}') >= 0 && collectJs.indexOf('PROMO_EYEBROW') >= 0, 'P19 gift 眉题绑定 eyebrow（春节收了压岁钱？）');
  ok(collectJs.indexOf('PROMO_SAMPLE') >= 0 && tip.PROMO_SAMPLE.indexOf('压岁钱') >= 0 && tip.PROMO_SAMPLE.indexOf('1000') >= 0, 'P20 样例文案=记一笔压岁钱，姑姑给了 1000');


  // ---------- T10 方向字段（direction：in=收到 默认 / out=给出） ----------
  const mIn = gift._rowToGift({ id: 1, giver: '姥姥', gift_date: '2026-02-17' }, 'me1');
  ok(mIn.direction === 'in', 'T10a 存量无 direction → 归 in（兼容）', mIn.direction);
  const mOut = gift._rowToGift({ id: 2, direction: 'out', giver: '表哥家二宝', gift_date: '2026-02-17' }, 'me1');
  ok(mOut.direction === 'out', 'T10b direction=out 映射保留', mOut.direction);
  ok(gift.directionOf({ direction: 'out' }) === 'out' && gift.directionOf({}) === 'in' && gift.directionOf(null) === 'in', 'T10c directionOf 归一（缺省/非法 → in）');

  const rowIn = gift._giftToRow({ giver: '姥姥', giftDate: '2026-02-17', belongTo: 'kid1', belongName: '小满' }, {});
  ok(rowIn.row.direction === 'in' && rowIn.row.belong_to === 'kid1', 'T10d 缺省方向写 in，孩子字段保留', rowIn.row);
  const rowOut = gift._giftToRow({ direction: 'out', giver: '表哥家二宝', giftDate: '2026-02-17', belongTo: 'kid1', belongName: '小满', note: '表哥家' }, {});
  ok(rowOut.row.direction === 'out' && rowOut.row.belong_to === '' && rowOut.row.belong_name === '' && rowOut.row.giver === '表哥家二宝', 'T10e 给出：写入 out 且强制清空孩子字段（不归属自家孩子）', rowOut.row);
  const rowBad = gift._giftToRow({ direction: 'weird', giver: 'x', giftDate: '2026-02-17' }, {});
  ok(rowBad.row.direction === 'in', 'T10f 非法方向白名单归 in');

  gift._useSession({ user: { id: 'me1', name: '我' } });
  const beOut = makeBackend({ ownerId: 'me1' });
  gift._useBackend(beOut);
  mem[gift.KEY_LIVE] = {};
  const co = await gift.createGift({ direction: 'out', giver: '表哥家二宝', giftDate: '2026-02-17', belongTo: 'kid1', belongName: '小满', note: '表哥家', amount: '200' });
  ok(co.data && co.data.direction === 'out' && beOut._rows[0].direction === 'out' && beOut._rows[0].belong_to === '' && gift.getAmount(co.data.id) === 200,
    'T10g createGift 给出：云端写 direction=out、无孩子字段、本机金额仍记 g:<id>', co.error || beOut._rows[0]);
  const uo = await gift.updateGift(co.data.id, { direction: 'in', giver: '退回', belongTo: 'kid2', belongName: '弟弟' });
  ok(uo.data && uo.data.direction === 'in' && beOut._rows[0].direction === 'in' && beOut._rows[0].belong_to === 'kid2', 'T10h updateGift 切回收到：可重新归属孩子', uo.error || beOut._rows[0]);
  const uo2 = await gift.updateGift(co.data.id, { direction: 'out', giver: '再给出', belongTo: 'kid2', belongName: '弟弟' });
  ok(uo2.data && uo2.data.direction === 'out' && beOut._rows[0].belong_to === '' && beOut._rows[0].belong_name === '', 'T10i updateGift 切给出：清空孩子字段', uo2.error || beOut._rows[0]);
  const uo3 = await gift.updateGift(co.data.id, { direction: 'out', amount: '300' });
  ok(uo3.data && uo3.data.direction === 'out' && gift.getAmount(co.data.id) === 300, 'T10j 改方向与改金额同请求互不干扰', gift.getAmount(co.data.id));
  gift._useBackend(null);
  gift._useSession(null);

  // ---------- T11 方向过滤（filterItems 第 4 参） ----------
  const dl = [
    { id: 1, giftDate: '2026-02-17', belongTo: 'kid1', direction: 'in' },
    { id: 2, giftDate: '2026-02-17', belongTo: '', direction: 'out' },
    { id: 3, giftDate: '2026-02-17', belongTo: 'kid2' },
  ];
  ok(giftPage.filterItems(dl, 2026, 'all').length === 3, 'T11a 不传方向 → 不过滤（旧调用兼容）');
  ok(giftPage.filterItems(dl, 2026, 'all', 'in').length === 2 && giftPage.filterItems(dl, 2026, 'all', 'out').length === 1, 'T11b 方向过滤：in 含缺省行 / out 单列');
  ok(giftPage.filterItems(dl, 2026, 'kid1', 'in').length === 1 && giftPage.filterItems(dl, 2026, '', 'out').length === 1, 'T11c 方向+孩子组合过滤');

  // ---------- T12 页面渲染（方向三档 / 全部档双列合计 / 给出隐藏孩子筛） ----------
  function loadGiftPage() {
    let opts = null;
    const prev = global.Page;
    global.Page = function (o) { opts = o; };
    delete require.cache[require.resolve('./pages/archive-gift/archive-gift.js')];
    require('./pages/archive-gift/archive-gift.js');
    global.Page = prev;
    return opts;
  }
  const gOpts = loadGiftPage();
  function mkPage(over) {
    const inst = {};
    Object.keys(gOpts).forEach(function (k) { inst[k] = gOpts[k]; });
    inst.data = JSON.parse(JSON.stringify(gOpts.data));
    Object.keys(over || {}).forEach(function (k) { inst.data[k] = over[k]; });
    inst.setData = function (p) { Object.keys(p).forEach(function (k) { inst.data[k] = p[k]; }); };
    return inst;
  }
  mem['jiashi_family_ctx_v1'] = { familyId: 7, meId: 'me1', meName: '我' };
  delete mem['jiashi_mode_v1'];
  mem[gift.KEY_LIVE] = { 'g:201': 500, 'g:202': 300, 'g:203': 200 };
  const yNow = new Date().getFullYear();
  const dNow = yNow + '-02-17';
  const renderRows = [
    { id: 201, ownerId: 'me1', ownerName: '我', familyId: 7, visibility: 'family', direction: 'in', giver: '姑姑', giftDate: dNow, belongTo: 'kid1', belongName: '小满', note: '', canEdit: true, deletedAt: 0 },
    { id: 202, ownerId: 'me1', ownerName: '我', familyId: 7, visibility: 'family', direction: 'in', giver: '姥姥', giftDate: dNow, belongTo: 'kid2', belongName: '弟弟', note: '', canEdit: true, deletedAt: 0 },
    { id: 203, ownerId: 'me1', ownerName: '我', familyId: 7, visibility: 'family', direction: 'out', giver: '表哥家二宝', giftDate: dNow, belongTo: '', belongName: '', note: '表哥家', canEdit: true, deletedAt: 0 },
  ];
  const pgIn = mkPage({});
  pgIn._all = renderRows;
  pgIn.render();
  ok(pgIn.data.dirKey === 'in' && pgIn.data.list.length === 2 && pgIn.data.list.every(function (r) { return r.dir === 'in'; }), 'T12a 默认收到档：只列收到记录', pgIn.data.list.length);
  ok(pgIn.data.dirChips.map(function (c) { return c.key + ':' + c.count; }).join(',') === 'in:2,out:1,all:3', 'T12b 方向三档计数（收到2/给出1/全部3）', pgIn.data.dirChips);
  ok(pgIn.data.childChips.map(function (c) { return c.key + ':' + c.count; }).join(',') === 'all:2,kid1:1,kid2:1', 'T12c 收到档孩子 chips 与旧口径一致（不含给出记录）', pgIn.data.childChips);
  ok(pgIn.data.summary.dual === false && pgIn.data.summary.totalText === '¥800' && /收到/.test(pgIn.data.summary.head), 'T12d 收到档单值合计 ¥800（head 标「收到」）', pgIn.data.summary);

  const pgOut = mkPage({ dirKey: 'out' });
  pgOut._all = renderRows;
  pgOut.render();
  ok(pgOut.data.list.length === 1 && pgOut.data.list[0].dir === 'out' && pgOut.data.list[0].showTo === false, 'T12e 给出档：只列给出记录，不显示「给 X」', pgOut.data.list[0]);
  ok(pgOut.data.childChips.length === 0, 'T12f 给出档隐藏孩子 chips');
  ok(pgOut.data.summary.dual === false && pgOut.data.summary.totalText === '¥200' && pgOut.data.summary.head === yNow + ' 年 · 给出 · 1 笔', 'T12g 给出档合计 ¥200 与文案', pgOut.data.summary);

  const pgAll = mkPage({ dirKey: 'all' });
  pgAll._all = renderRows;
  pgAll.render();
  ok(pgAll.data.list.length === 3 && pgAll.data.summary.dual === true && pgAll.data.summary.parts.length === 2, 'T12h 全部档：收到+给出混排，合计双列', pgAll.data.summary);
  ok(pgAll.data.summary.parts[0].key === 'in' && pgAll.data.summary.parts[0].text === '¥800' && pgAll.data.summary.parts[1].key === 'out' && pgAll.data.summary.parts[1].text === '¥200', 'T12i 全部档两列各自口径（收到 ¥800 / 给出 ¥200，不给净额）', pgAll.data.summary.parts);
  ok(pgAll.data.childChips.some(function (c) { return c.key === '' && c.count === 1; }), 'T12j 全部档：给出记录归「不指定 1」', pgAll.data.childChips);

  const pgAllKid = mkPage({ dirKey: 'all', childKey: 'kid1' });
  pgAllKid._all = renderRows;
  pgAllKid.render();
  ok(pgAllKid.data.list.length === 1 && pgAllKid.data.summary.parts.length === 1 && pgAllKid.data.summary.parts[0].key === 'in', 'T12k 全部档选孩子：仅该孩子收到记录与单列合计', pgAllKid.data.summary);

  const pgAllNone = mkPage({ dirKey: 'all', childKey: '' });
  pgAllNone._all = renderRows;
  pgAllNone.render();
  ok(pgAllNone.data.list.length === 1 && pgAllNone.data.summary.parts.length === 1 && pgAllNone.data.summary.parts[0].key === 'out', 'T12l 全部档选「不指定」：只剩给出记录与给出一列', pgAllNone.data.summary);

  const pgKid = mkPage({ childKey: 'kid2' });
  pgKid._all = renderRows;
  pgKid.render();
  ok(pgKid.data.list.length === 1 && pgKid.data.summary.totalText === '¥300' && /弟弟/.test(pgKid.data.summary.head), 'T12m 收到档选孩子筛选（弟弟 ¥300）', pgKid.data.summary);

  // ---------- T13 页面接线（WXML / 表单 / 文案） ----------
  const gw = fs.readFileSync('pages/archive-gift/archive-gift.wxml', 'utf8');
  ok(gw.indexOf('bindtap="pickDir"') >= 0 && gw.indexOf('bindtap="pickDirForm"') >= 0, 'T13a WXML：方向 tab 与抽屉方向切换已接线');
  ok(gw.indexOf("wx:if=\"{{dirKey !== 'out'}}\"") >= 0 && gw.indexOf("wx:if=\"{{form.direction !== 'out'}}\"") >= 0, 'T13b WXML：给出档隐藏孩子 chips / 给出表单隐藏「给谁」');
  ok(gw.indexOf('summary.dual') >= 0 && gw.indexOf('gf-split') >= 0 && gw.indexOf('gf-tag-out') >= 0, 'T13c WXML：全部档双列合计 + 行内方向小标');
  ok(gw.indexOf("form.direction === 'out' ? '给谁的' : '谁给的'") >= 0 && gw.indexOf('如：表哥家 · 过年红包') >= 0, 'T13d 给出表单 label/占位：给谁的 + 备注写对方家');
  const gjs = fs.readFileSync('pages/archive-gift/archive-gift.js', 'utf8');
  ok(gjs.indexOf("'请填写给谁的'") >= 0 && gjs.indexOf("direction: isOut ? 'out' : 'in'") >= 0, 'T13e 保存：方向随表单落盘 + 给出必填提示');
  const rc = fs.readFileSync('utils/recycle-store.js', 'utf8');
  ok(rc.indexOf("isOut ? '给出' : ''") >= 0 && rc.indexOf("'压岁钱（给出）'") >= 0, 'T13f 回收站礼金行带给出标识');
  const mineSrc = fs.readFileSync('pages/mine/mine.js', 'utf8');
  ok(mineSrc.indexOf("g.direction === 'out' ? '(给出)' : ''") >= 0, 'T13g 金额清单标出「(给出)」');
  ok(archiveSrc.indexOf('收与给 · 日期') >= 0, 'T13h 档案卡压岁钱 desc 改为收与给');

  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.log('FAIL  UNCAUGHT ' + (e && e.stack || e));
  console.log('\nRESULT pass=' + pass + ' fail=' + (fail + 1));
  process.exit(1);
});
