// 家序 · 回收站二期（档案条目软删 + L-06 借阅卡级联恢复）定向测试
// 运行：node _test_recycle2.js
// 覆盖：T-01 迁移口径 / T-02 软删 / T-03 恢复 / T-04 彻底删除 / T-05 过期 / T-06 权限 / T-07~T-09 L-06 级联恢复与孤儿守卫
const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const now = Date.now();
const oldTs = now - 31 * 86400000;
const nowIso = new Date(now).toISOString();

const mem = {
  jiashi_family_ctx_v1: { familyId: 42, meId: 'u1', meName: '爸爸' },
};
global.wx = {
  getStorageSync: function (k) { return mem[k] === undefined ? '' : mem[k]; },
  setStorageSync: function (k, v) { mem[k] = v; },
  removeStorageSync: function (k) { delete mem[k]; },
  showToast: function () {}, showModal: function () {}, showLoading: function () {}, hideLoading: function () {},
};

// ---------- 内存云库：支持 select / insert / update / delete / eq / gt / gte / lt / order ----------
const tables = {
  home_items: [
    { id: 1, owner_id: 'u1', owner_name: '爸爸', title: '少儿图书馆借阅卡', type: 'item', scene: 'borrow', location: '书桌', space: '书房', category: '证件', visibility: 'core_family', family_id: 42, deleted_at: 0, created_at: nowIso },
    { id: 2, owner_id: 'u1', owner_name: '爸爸', title: '驾照', type: 'info', category: '证件', scene: '', location: '', space: '', expire_at: '2027-01-01', remind_before: 7, remind_to: 'owner', remind_off: false, visibility: 'only_me', family_id: 42, deleted_at: 0, created_at: nowIso },
    { id: 3, owner_id: 'u1', owner_name: '爸爸', title: '旧相机', type: 'item', scene: '', location: '柜子', space: '书房', category: '数码', visibility: 'only_me', family_id: null, deleted_at: 0, created_at: nowIso },
  ],
  home_item_history: [
    { id: 1, item_id: 1, owner_id: 'u1', action: 'create', to_value: '创建', created_at: nowIso, visibility: 'core_family' },
    { id: 2, item_id: 3, owner_id: 'u1', action: 'create', to_value: '创建', created_at: nowIso, visibility: 'only_me' },
  ],
  home_item_moves: [
    { id: 1, item_id: 1, owner_id: 'u1', from_location: '客厅', to_location: '书桌', created_at: nowIso },
    { id: 2, item_id: 3, owner_id: 'u1', from_location: '卧室', to_location: '柜子', created_at: nowIso },
  ],
  home_item_old_locations: [
    { id: 1, item_id: 1, owner_id: 'u1', old_location: '客厅', old_space: '客厅', created_at: nowIso },
    { id: 2, item_id: 3, owner_id: 'u1', old_location: '卧室', old_space: '卧室', created_at: nowIso },
  ],
  archive_lottery: [
    { id: 1, owner_id: 'u1', title: '车牌摇号', code: 'A1', draw_date: '2027-02-01', status: 'pending', visibility: 'only_me', family_id: null, deleted_at: 0, created_at: nowIso },
    { id: 2, owner_id: 'u1', title: '学位摇号', code: 'B2', draw_date: '2027-03-01', status: 'pending', visibility: 'only_me', family_id: null, deleted_at: 0, created_at: nowIso },
  ],
  archive_gift: [
    { id: 1, owner_id: 'u1', owner_name: '爸爸', family_id: 42, visibility: 'family', giver: '姥姥', belong_to: '', belong_name: '朵朵', gift_date: '2026-02-17', note: '', deleted_at: 0, created_at: nowIso },
  ],
  archive_bills: [
    { id: 1, owner_id: 'u1', owner_name: '爸爸', family_id: null, visibility: 'only_me', bill_type: 'subscription', title: '视频会员', issuer: '腾讯', period: 'monthly', next_date: '2027-01-15', trial_end: null, auto_debit: false, remind_before: 3, remind_off: false, anchor_day: 15, channel: 'wechat', status: 'active', deleted_at: 0, created_at: nowIso },
  ],
  archive_schedule: [
    { id: 1, owner_id: 'u1', owner_name: '爸爸', family_id: 42, visibility: 'family', child_name: '女儿', term: '2026 秋季学期', weekday: 1, period: 1, subject: '语文', room: '101', teacher: '王老师', start_time: '08:00', remind_before: 1, remind_off: false, note: '', deleted_at: 0, created_at: nowIso },
  ],
  tasks: [
    { id: 10, family_id: 42, owner_id: 'u1', title: '《小王子》还书', kind: 'return', source_id: '1', source_seq: 1, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso },
    { id: 11, family_id: 42, owner_id: 'u1', title: '驾照 到期', kind: 'expire', source_id: '2', source_seq: 1, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso },
    { id: 12, family_id: 42, owner_id: 'u1', title: '车牌摇号提醒', kind: 'draw', source_id: '1', source_seq: 1, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso },
    { id: 14, family_id: 42, owner_id: 'u1', title: '视频会员 扣费', kind: 'bill', source_id: '1', source_seq: 1, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso },
    { id: 15, family_id: 42, owner_id: 'u1', title: '女儿 语文 上课', kind: 'course', source_id: '1', source_seq: 1, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso },
    { id: 20, family_id: 42, owner_id: 'u1', title: '旧待办', state: 'active', deleted_at: now - 500, meta: {}, logs: [], created_at: nowIso },
    { id: 21, family_id: 42, owner_id: 'u1', title: '旧还书提醒（改期作废）', kind: 'return', source_id: '1', source_seq: 0, state: 'active', deleted_at: now - 600, meta: { reason: 'replaced' }, logs: [], created_at: nowIso },
    { id: 30, family_id: 42, owner_id: 'u1', title: '过期待办', state: 'active', deleted_at: oldTs, meta: {}, logs: [], created_at: nowIso },
    { id: 40, family_id: 42, owner_id: 'u1', title: '普通已删待办', state: 'active', deleted_at: now - 700, meta: {}, logs: [], created_at: nowIso },
  ],
};
const seqs = {};

function from(table) {
  const st = { table: table, op: 'select', cols: null, where: [], updateRow: null, insertRows: null, orderBy: null };
  const q = {
    select(cols) { if (st.op === 'select' && st.cols === null) st.cols = cols; return q; },
    eq(k, v) { st.where.push({ t: 'eq', k: k, v: v }); return q; },
    gt(k, v) { st.where.push({ t: 'gt', k: k, v: v }); return q; },
    gte(k, v) { st.where.push({ t: 'gte', k: k, v: v }); return q; },
    lt(k, v) { st.where.push({ t: 'lt', k: k, v: v }); return q; },
    order(k, o) { st.orderBy = { k: k, asc: !(o && o.ascending === false) }; return q; },
    insert(rows) { st.op = 'insert'; st.insertRows = Array.isArray(rows) ? rows : [rows]; return q; },
    update(row) { st.op = 'update'; st.updateRow = row; return q; },
    delete() { st.op = 'delete'; return q; },
    then(onOk, onFail) { return Promise.resolve(exec()).then(onOk, onFail); },
  };
  function hit(row) {
    return st.where.every(function (w) {
      if (w.t === 'eq') return String(row[w.k]) === String(w.v);
      const rv = Number(row[w.k]);
      const v = Number(w.v);
      if (!isFinite(rv) || !isFinite(v)) return false;
      if (w.t === 'gt') return rv > v;
      if (w.t === 'gte') return rv >= v;
      if (w.t === 'lt') return rv < v;
      return true;
    });
  }
  function exec() {
    const list = tables[table] || (tables[table] = []);
    if (st.op === 'insert') {
      const made = st.insertRows.map(function (r) {
        const id = r.id !== undefined ? r.id : (seqs[table] = (seqs[table] || 100) + 1);
        return Object.assign({ id: id }, r);
      });
      made.forEach(function (r) { list.push(r); });
      return { data: made.map(function (r) { return Object.assign({}, r); }), error: null };
    }
    if (st.op === 'update') {
      const affected = [];
      list.forEach(function (r, i) {
        if (!hit(r)) return;
        const nr = Object.assign({}, r, st.updateRow);
        list[i] = nr; affected.push(Object.assign({}, nr));
      });
      return { data: affected, error: null };
    }
    if (st.op === 'delete') {
      const removed = [];
      for (let i = list.length - 1; i >= 0; i--) {
        if (hit(list[i])) { removed.push(list[i]); list.splice(i, 1); }
      }
      return { data: removed, error: null };
    }
    let rows = list.filter(hit).map(function (r) { return Object.assign({}, r); });
    if (st.orderBy) {
      const k = st.orderBy.k;
      rows.sort(function (a, b) {
        const av = a[k], bv = b[k];
        const cmp = (typeof av === 'number' && typeof bv === 'number') ? av - bv : String(av || '').localeCompare(String(bv || ''));
        return st.orderBy.asc ? cmp : -cmp;
      });
    }
    return { data: rows, error: null };
  }
  return q;
}

const cloudPath = require.resolve(path.join(__dirname, 'utils', 'cloud.js'));
const fakeCloud = {
  auth: { getSession: function () { return Promise.resolve({ data: { user: { id: 'u1', name: '爸爸' } } }); } },
  database: { from: from },
};
require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: { cloud: fakeCloud } };

const homeStore = require('./utils/home-store');
const lotteryStore = require('./utils/lottery-store');
const gift = require('./utils/gift-store');
const bill = require('./utils/bill-store');
const schedule = require('./utils/schedule-store');
const archiveLink = require('./utils/archive-link');
const cloudStore = require('./utils/cloud-store');
const recycle = require('./utils/recycle-store');
const store = require('./utils/store');

(async function () {
  const home = homeStore.createStore();
  const lottery = lotteryStore.createStore();
  const taskStore = cloudStore.createTaskStore();
  const taskIn = function (id) { return tables.tasks.find(function (t) { return String(t.id) === String(id); }); };

  // ---------- 1. 软删：5 类实体 ----------
  homeStore.setSecretValue(1, 'pwd-1');
  const hBefore = tables.home_item_history.filter(function (x) { return x.item_id === 1; }).length;
  const mBefore = tables.home_item_moves.filter(function (x) { return x.item_id === 1; }).length;
  const oBefore = tables.home_item_old_locations.filter(function (x) { return x.item_id === 1; }).length;
  let r = await home.remove(1);
  ok(r.data && r.data.removed === 1 && r.data.soft === true && Number(tables.home_items.find(function (x) { return x.id === 1; }).deleted_at) > 0,
    'T-02a 家藏软删：行保留并写 deleted_at', r.data);
  const hList = await home.list({ familyId: 42 });
  ok(hList.data && !hList.data.some(function (x) { return x.id === 1; }), 'T-02b 家藏 list 过滤已删行');
  ok(homeStore.getSecretValue(1) === 'pwd-1', 'T-03a 软删保留本机密文（Q3）');
  ok(tables.home_item_history.filter(function (x) { return x.item_id === 1; }).length === hBefore
    && tables.home_item_moves.filter(function (x) { return x.item_id === 1; }).length === mBefore
    && tables.home_item_old_locations.filter(function (x) { return x.item_id === 1; }).length === oBefore,
    'T-03b 软删保留历史 / 移动 / 旧位置');
  ok(taskIn(10).deleted_at > 0 && taskIn(10).meta && taskIn(10).meta.reason === 'deleted', 'T-07a 删借阅卡 → 还书待办级联软删并写 reason=deleted', taskIn(10));
  ok(Number(taskIn(12).deleted_at) === 0 && Number(taskIn(14).deleted_at) === 0, 'T-07b 家藏级联只作用于 return/expire，不误删同 id 的摇号 / 账单待办（跨表防串）');

  gift.setAmount(1, 500);
  r = await gift.removeGift(1);
  ok(r.data && r.data.soft === true && Number(tables.archive_gift[0].deleted_at) > 0 && gift.getAmount(1) === 500, 'T-02c 压岁钱软删：行保留、本机金额保留');
  const gList = await gift.listGifts({ familyId: 42 });
  ok(gList.data && !gList.data.some(function (x) { return x.id === 1; }), 'T-02d 压岁钱 list 过滤已删行');

  bill.setLocalAmount(1, 25);
  bill.setLocalTail(1, '8842');
  r = await bill.removeBill(1);
  ok(r.data && r.data.soft === true && Number(tables.archive_bills[0].deleted_at) > 0 && bill.localAmountOf(1) === 25 && bill.localTailOf(1) === '8842',
    'T-02e 账单软删：行保留、本机金额与尾号保留（Q3）');
  const bList = await bill.listBills({});
  ok(bList.data && !bList.data.some(function (x) { return x.id === 1; }), 'T-02f 账单 list 过滤已删行');
  const bGet = await bill.getBill(1);
  ok(!!bGet.error && bGet.error.code === 'NOT_FOUND', 'T-02g 已删账单 getBill 不再返回（派生联动 / 完成回调不处理已删账单）');
  await archiveLink.removeDerivedBySource(taskStore, '1', 'bill');
  ok(taskIn(14).deleted_at > 0 && taskIn(14).meta.reason === 'deleted', 'T-07c 删账单 → 扣费待办级联软删 reason=deleted');

  r = await schedule.removeCourse(1);
  ok(r.data && r.data.soft === true && Number(tables.archive_schedule[0].deleted_at) > 0, 'T-02p 课程表软删：行保留并写 deleted_at', r.data);
  const scList = await schedule.listCourses({});
  ok(scList.data && !scList.data.some(function (x) { return x.id === 1; }), 'T-02q 课程表 list 过滤已删行');
  await archiveLink.removeDerivedBySource(taskStore, '1', 'course');
  ok(taskIn(15).deleted_at > 0 && taskIn(15).meta.reason === 'deleted', 'T-07e 删课程 → 课前提醒待办级联软删 reason=deleted');

  r = await lottery.remove(1);
  ok(r.data && r.data.soft === true && Number(tables.archive_lottery[0].deleted_at) > 0, 'T-02h 摇号软删');
  const lList = await lottery.list();
  ok(lList.data && !lList.data.some(function (x) { return x.id === 1; }), 'T-02i 摇号 list 过滤已删行');
  await archiveLink.removeDerivedBySource(taskStore, '1', 'draw');
  ok(taskIn(12).deleted_at > 0 && taskIn(12).meta.reason === 'deleted', 'T-07d 删摇号记录 → 摇号待办级联软删 reason=deleted');

  // ---------- 2. 聚合列表 ----------
  const la = await recycle.listAll();
  const all = (la.data && la.data.items) || [];
  const cnt = (la.data && la.data.counts) || {};
  ok(!la.error && all.length === 12 && cnt.all === 12 && cnt.task === 7 && cnt.item === 1 && cnt.lottery === 1 && cnt.gift === 1 && cnt.bill === 1 && cnt.schedule === 1,
    'T-02j 聚合列表 6 源归一化 + 计数正确', { len: all.length, cnt: cnt, ids: all.map(function(x){return x.type+':'+x.id;}) });
  const sorted = all.every(function (x, i, a) { return i === 0 || (a[i - 1].deletedAt || 0) >= (x.deletedAt || 0); });
  ok(sorted, 'T-02k 列表按删除时间倒序');
  const it1 = all.filter(function (x) { return x.type === 'item' && x.id === 1; })[0];
  ok(it1 && it1.title === '少儿图书馆借阅卡' && it1.typeLabel === '家藏' && it1.canRestore === true && it1.canPurge === true, 'T-02l 家藏归一化字段', it1);
  const g1 = all.filter(function (x) { return x.type === 'gift' && x.id === 1; })[0];
  ok(g1 && g1.title === '姥姥 · 朵朵' && g1.subtitle.indexOf('2026-02-17') >= 0, 'T-02m 压岁钱归一化字段', g1);
  const b1 = all.filter(function (x) { return x.type === 'bill' && x.id === 1; })[0];
  ok(b1 && b1.title === '视频会员' && b1.subtitle.indexOf('订阅') >= 0, 'T-02n 账单归一化字段', b1);
  const t10item = all.filter(function (x) { return x.type === 'task' && String(x.id) === '10'; })[0];
  ok(t10item && t10item.reasonText === '来源档案已删除', 'T-02o 待办来源提示（reason=deleted）', t10item);
  const sc1 = all.filter(function (x) { return x.type === 'schedule' && x.id === 1; })[0];
  ok(sc1 && sc1.title === '语文' && sc1.typeLabel === '课表' && sc1.subtitle.indexOf('女儿') >= 0 && sc1.subtitle.indexOf('周一') >= 0 && sc1.subtitle.indexOf('第1节') >= 0,
    'T-02r 课程表归一化字段（标题 / 孩子 / 星期节次）', sc1);

  // ---------- 3. 孤儿守卫 ----------
  const ss1 = await archiveLink.sourceState('return', '1');
  const ss2 = await archiveLink.sourceState('expire', '999');
  const ss3 = await archiveLink.sourceState('draw', '2');
  ok(ss1.state === 'deleted' && ss2.state === 'missing' && ss3.state === 'active', 'T-09a sourceState：deleted / missing / active', [ss1.state, ss2.state, ss3.state]);
  r = await taskStore.restore(10);
  ok(!!r.error && r.error.code === 'ARCHIVE_ORPHAN', 'T-09b 来源卡在回收站时单独恢复还书待办 → 拒绝（孤儿守卫）', r.error);
  ok(taskIn(10).deleted_at > 0, 'T-09c 被拒后待办仍在回收站');

  // ---------- 4. 恢复 + 级联恢复（L-06） ----------
  r = await recycle.restore('item', 1);
  ok(!r.error && r.data.restored === 1 && r.data.cascaded === 1, 'T-08a 恢复借阅卡 → 还书待办一并恢复（cascaded=1）', r);
  const hAfter = await home.list({ familyId: 42 });
  ok(hAfter.data.some(function (x) { return x.id === 1; }) && homeStore.getSecretValue(1) === 'pwd-1', 'T-08b 借阅卡回到列表，本机密文仍在');
  ok(Number(taskIn(10).deleted_at) === 0 && !(taskIn(10).meta && taskIn(10).meta.reason), 'T-08c 还书待办恢复为活跃且清掉 reason 标记', taskIn(10));
  ok(Number(taskIn(21).deleted_at) > 0, 'T-08d reason=replaced 的旧条不复活');
  ok(Number(taskIn(12).deleted_at) > 0 && Number(taskIn(14).deleted_at) > 0, 'T-08e 恢复借阅卡不误恢复摇号 / 账单待办');
  ok(tables.home_item_history.filter(function (x) { return x.item_id === 1; }).length === hBefore
    && tables.home_item_old_locations.filter(function (x) { return x.item_id === 1; }).length === oBefore, 'T-08f 恢复后历史 / 旧位置完整');

  r = await recycle.restore('gift', 1);
  ok(!r.error && r.data.restored === 1 && gift.getAmount(1) === 500, 'T-03c 压岁钱恢复，本机金额仍在');
  r = await recycle.restore('bill', 1);
  ok(!r.error && r.data.restored === 1 && r.data.cascaded === 1 && bill.localAmountOf(1) === 25 && bill.localTailOf(1) === '8842',
    'T-03d 账单恢复：金额 / 尾号仍在 + 扣费待办级联恢复', r);
  ok(Number(taskIn(14).deleted_at) === 0, 'T-08g 扣费待办恢复为活跃');
  r = await recycle.restore('lottery', 1);
  ok(!r.error && r.data.restored === 1 && r.data.cascaded === 1 && Number(taskIn(12).deleted_at) === 0,
    'T-08h 摇号恢复：记录与摇号待办一并恢复', r);
  r = await recycle.restore('schedule', 1);
  ok(!r.error && r.data.restored === 1 && r.data.cascaded === 1 && Number(taskIn(15).deleted_at) === 0,
    'T-08i 课程表恢复：课程与课前提醒待办一并恢复（级联恢复）', r);
  ok(!(taskIn(15).meta && taskIn(15).meta.reason), 'T-08j 课前提醒恢复后清掉 reason 标记');

  // ---------- 5. INV-2：同源已有活跃派生待办时跳过级联恢复 ----------
  r = await home.remove(2);
  ok(!r.error && taskIn(11).deleted_at > 0 && taskIn(11).meta.reason === 'deleted', 'T-09d 删驾照条目 → 到期待办级联软删');
  tables.tasks.push({ id: 22, family_id: 42, owner_id: 'u1', title: '驾照 到期（新）', kind: 'expire', source_id: '2', source_seq: 2, state: 'active', deleted_at: 0, meta: {}, logs: [], created_at: nowIso });
  r = await recycle.restore('item', 2);
  ok(!r.error && r.data.restored === 1 && r.data.cascaded === 0 && r.data.skipped === 1, 'T-09e 同源已有活跃待办 → 级联恢复跳过（INV-2）', r.data);
  ok(taskIn(11).deleted_at > 0, 'T-09f 被跳过的旧条仍在回收站');

  // ---------- 6. 过期：不展示、拒绝恢复、purgeExpired 物理清理并清本机 ----------
  tables.archive_gift.push({ id: 9, owner_id: 'u1', owner_name: '爸爸', family_id: 42, visibility: 'family', giver: '过期', belong_name: '', gift_date: '2025-01-01', note: '', deleted_at: oldTs });
  gift.setAmount(9, 77);
  tables.archive_schedule.push({ id: 9, owner_id: 'u1', owner_name: '爸爸', family_id: 42, visibility: 'family', child_name: '女儿', term: '', weekday: 1, period: 1, subject: '过期课', room: '', teacher: '', start_time: '', remind_before: null, remind_off: true, note: '', deleted_at: oldTs });
  const gDel = await gift.listDeletedGifts({});
  ok(gDel.data && !gDel.data.some(function (x) { return x.id === 9; }), 'T-05a 超 30 天不在回收站列表');
  r = await gift.restoreGift(9);
  ok(!!r.error && r.error.code === 'RECYCLE_EXPIRED', 'T-05b 超 30 天拒绝恢复', r.error);
  r = await recycle.purgeExpired();
  ok(!r.error && r.data.purged >= 3, 'T-05c 聚合 purgeExpired 清理多源过期项', r.data);
  ok(!tables.archive_schedule.some(function (x) { return x.id === 9; }), 'T-05f 过期课程表物理删');
  ok(!tables.archive_gift.some(function (x) { return x.id === 9; }) && gift.getAmount(9) === 0, 'T-05d 过期压岁钱物理删 + 本机金额清除');
  ok(!tables.tasks.some(function (x) { return x.id === 30; }), 'T-05e 过期待办物理删');

  // ---------- 7. 彻底删除 ----------
  homeStore.setSecretValue(3, 'pwd-3');
  await home.remove(3);
  ok(homeStore.getSecretValue(3) === 'pwd-3', 'T-04a 软删相机条目后本机密文仍在');
  r = await recycle.purge('item', 3);
  ok(!r.error && r.data.purged === 1 && !tables.home_items.some(function (x) { return x.id === 3; }), 'T-04b 彻底删除家藏：行物理删除');
  ok(homeStore.getSecretValue(3) === '', 'T-04c 彻底删除家藏：本机密文清除');
  ok(tables.home_item_history.filter(function (x) { return x.item_id === 3; }).length === 0
    && tables.home_item_moves.filter(function (x) { return x.item_id === 3; }).length === 0
    && tables.home_item_old_locations.filter(function (x) { return x.item_id === 3; }).length === 0,
    'T-04d 彻底删除家藏：历史 / 移动 / 旧位置三表级联清理');

  await gift.removeGift(1);
  r = await recycle.purge('gift', 1);
  ok(!r.error && r.data.purged === 1 && !tables.archive_gift.some(function (x) { return x.id === 1; }) && gift.getAmount(1) === 0, 'T-04e 彻底删除压岁钱：物理删 + 清本机金额');

  await bill.removeBill(1);
  r = await recycle.purge('bill', 1);
  ok(!r.error && r.data.purged === 1 && !tables.archive_bills.some(function (x) { return x.id === 1; })
    && bill.localAmountOf(1) === 0 && bill.localTailOf(1) === '', 'T-04f 彻底删除账单：物理删 + 清本机金额 b:<id> 与尾号');

  await lottery.remove(1);
  r = await recycle.purge('lottery', 1);
  ok(!r.error && r.data.purged === 1 && !tables.archive_lottery.some(function (x) { return x.id === 1; }), 'T-04g 彻底删除摇号：物理删');

  await schedule.removeCourse(1);
  r = await recycle.purge('schedule', 1);
  ok(!r.error && r.data.purged === 1 && !tables.archive_schedule.some(function (x) { return x.id === 1; }), 'T-04j 彻底删除课程表：物理删');

  r = await recycle.purge('task', 20);
  ok(!r.error && r.data.purged === 1 && !tables.tasks.some(function (x) { return x.id === 20; }), 'T-04h 彻底删除待办：物理删（仅创建者）');

  tables.archive_gift.push({ id: 50, owner_id: 'u1', family_id: 42, visibility: 'family', giver: '在用', gift_date: '2026-02-17', deleted_at: 0 });
  const act = await gift.purgeGift(50);
  ok(!!act.error && act.error.code === 'NOT_FOUND' && tables.archive_gift.some(function (x) { return x.id === 50; }), 'T-04i 未软删的在用记录不可彻底删除');

  // ---------- 8. 权限：他人记录仅展示不可处理 ----------
  tables.archive_gift.push({ id: 51, owner_id: 'u2', owner_name: '妈妈', family_id: 42, visibility: 'family', giver: '他人', gift_date: '2026-02-17', deleted_at: now - 1000 });
  const la2 = await recycle.listAll();
  const other = (la2.data.items || []).filter(function (x) { return x.type === 'gift' && x.id === 51; })[0];
  ok(other && other.canRestore === false && other.canPurge === false && other.lockedText.indexOf('仅记录人') >= 0,
    'T-06a 他人软删记录可见但不可恢复 / 彻底删除（仅记录人可处理）', other);
  r = await gift.restoreGift(51);
  ok(!!r.error && r.error.code === 'FORBIDDEN' && Number(tables.archive_gift.find(function (x) { return x.id === 51; }).deleted_at) > 0,
    'T-06b 他人恢复被拒（记录人校验 + RLS owner-only 双兜底）', r.error);
  tables.archive_schedule.push({ id: 51, owner_id: 'u2', owner_name: '妈妈', family_id: 42, visibility: 'family', child_name: '儿子', term: '', weekday: 2, period: 1, subject: '数学', room: '', teacher: '', start_time: '', remind_before: null, remind_off: true, note: '', deleted_at: now - 1000 });
  const la3 = await recycle.listAll();
  const otherSc = (la3.data.items || []).filter(function (x) { return x.type === 'schedule' && x.id === 51; })[0];
  ok(otherSc && otherSc.canRestore === false && otherSc.canPurge === false && otherSc.lockedText.indexOf('仅记录人') >= 0,
    'T-06d 他人软删课表可见但不可恢复 / 彻底删除', otherSc);
  r = await schedule.restoreCourse(51);
  ok(!!r.error && r.error.code === 'FORBIDDEN' && Number(tables.archive_schedule.find(function (x) { return x.id === 51; }).deleted_at) > 0,
    'T-06e 他人恢复课程被拒（记录人校验）', r.error);

  // ---------- 9. 普通待办恢复不回退（无 sourceId / kind） ----------
  r = await taskStore.restore(40);
  ok(!r.error && Number(taskIn(40).deleted_at) === 0, 'T-10a 普通待办恢复不受孤儿守卫影响');

  // ---------- 10. 页面 / 文案 / 注册检查 ----------
  const wxml = fs.readFileSync(path.join(__dirname, 'pages', 'recycle', 'recycle.wxml'), 'utf8');
  ok(/wx:if="\{\{item\.canPurge\}\}"/.test(wxml), 'T-06c 非创建者隐藏彻底删除按钮');
  ok(/type-\{\{item\.type\}\}/.test(wxml) && /item\.lockedText/.test(wxml) && /chips/.test(wxml), 'T-10b 回收站页含类型色块 / 筛选 chips / 只读提示');
  const copies = [
    ['pages/jiacang/jiacang.js', '移入回收站，30 天内可恢复'],
    ['pages/archive-borrow/archive-borrow.js', '移入回收站，30 天内可恢复'],
    ['pages/archive-gift/archive-gift.js', '移入回收站，30 天内可恢复'],
    ['pages/archive-lottery/archive-lottery.js', '移入回收站，30 天内可恢复'],
    ['pages/archive-bills/archive-bills.js', '移入回收站，30 天内可恢复'],
    ['pages/archive-schedule/archive-schedule.js', '移入回收站，30 天内可恢复'],
  ];
  let copyOk = true;
  copies.forEach(function (c) {
    const txt = fs.readFileSync(path.join(__dirname, c[0]), 'utf8');
    if (txt.indexOf(c[1]) < 0) copyOk = false;
  });
  ok(copyOk, 'T-10c 六处删除确认文案已改为「移入回收站，30 天内可恢复」');
  const billPage = fs.readFileSync(path.join(__dirname, 'pages', 'archive-bills', 'archive-bills.js'), 'utf8');
  ok(billPage.indexOf('clearLocal(f.id)') < 0, 'T-10d 账单软删不再清本机金额 / 尾号（彻底删除时才清）');

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('EXCEPTION', e); process.exit(1); });
