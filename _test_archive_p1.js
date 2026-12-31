// 家序 · 家庭档案 P1 定向测试（纯本地，不触网）
// 覆盖：到期提醒派生待办（E-01/E-04/E-07）/ 借阅还书（L-02/L-03/L-04）/ 摇号提醒（D-02/D-03）
//      提醒对象边界（E-05）/ 演示隔离（INV-8）/ home_items 与 archive_lottery 行映射 / 页面纯函数
// 运行：node _test_archive_p1.js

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

const remind = require('./utils/remind');
const link = require('./utils/archive-link');
const home = require('./utils/home-store');
const lottery = require('./utils/lottery-store');

// ---------- T1 buildLeadRemind：提前 N 天真驱动提醒时间 ----------
const r0 = remind.buildLeadRemind(0);
const r3 = remind.buildLeadRemind(3);
ok(r0.rules[0].offsetMinutes === 0 && r0.rules[0].label === '当天', 'T1a 当天提醒 offset=0');
ok(r3.rules[0].offsetMinutes === -4320 && r3.rules[0].label === '提前3天', 'T1b 提前 3 天 = -3*1440 分钟', r3.rules[0]);
ok(r3.status === 'active' && r3.states[0] === 'pending' && r3.rules[0].channel === 'push+inbox', 'T1c 结构与现有 remind 同构');
const due = at9(2027, 3, 1);
const ev = remind.evaluateTask({ id: 'a', title: '驾照到期', dueAt: due, state: 'active', remind: r3 }, due - 3 * 86400000 + 60000);
ok(ev.dueLevels.length >= 1 && ev.dueLevels[0].label === '提前3天', 'T1d evaluateTask 在提前 3 天触发', ev.dueLevels);
const evEarly = remind.evaluateTask({ id: 'a', title: '驾照到期', dueAt: due, state: 'active', remind: r3 }, due - 4 * 86400000);
ok(!evEarly.dueLevels.some(function (x) { return x.label === '提前3天'; }), 'T1e 提前 4 天尚未触发');
const parsed = remind.parseRemindJson(remind.remindToJson(r3));
ok(parsed && parsed.rules[0].offsetMinutes === -4320, 'T1f remindToJson→parseRemindJson 往返不丢');

// ---------- T2 日期与工具 ----------
ok(link.dateToTs('2027-03-01') === at9(2027, 3, 1), 'T2a dateToTs 默认 09:00');
ok(link.dateToTs('') === 0 && link.dateToTs('xx') === 0, 'T2b 非法日期返回 0');
ok(link.tsToDate(at9(2027, 3, 1)) === '2027-03-01', 'T2c tsToDate 往返');
ok(link.daysUntil('2027-03-01', new Date(2027, 1, 27, 15, 0, 0).getTime()) === 2, 'T2d daysUntil 今天=0 基准');
ok(link.deriveEnabled(true) === false && link.deriveEnabled(false) === true, 'T2e 演示模式不派生（INV-8）');

// ---------- T3 提醒对象边界（E-05 / INV-4） ----------
const meItem = { id: 1, title: '驾照', visibility: 'only_me', remindTo: 'family' };
const famItem = { id: 2, title: '车险', visibility: 'family', remindTo: 'owner' };
const members = [
  { id: 'me1', name: '我', isMe: true },
  { id: 'u2', name: '老婆' },
  { id: 'guest_abc', name: '占位成员', isVirtual: true },
];
const meT = link.allowedRemindTargets(meItem, members).map(function (x) { return x.key; });
ok(meT.length === 1 && meT[0] === 'owner', 'T3a only_me 仅可提醒自己', meT);
const famT = link.allowedRemindTargets(famItem, members).map(function (x) { return x.key; });
ok(famT.indexOf('family') >= 0 && famT.indexOf('u2') >= 0, 'T3b family 可选 家人共享 / 已加入成员', famT);
ok(famT.indexOf('guest_abc') < 0 && famT.indexOf('me1') < 0, 'T3c 虚拟成员与本人不进入可选列表', famT);
ok(link.normalizeRemindTo(meItem, 'family', members) === 'owner', 'T3d only_me 传 family 回退 owner');
ok(link.normalizeRemindTo(meItem, 'u2', members) === 'owner', 'T3e only_me 传成员 id 回退 owner');
ok(link.normalizeRemindTo(famItem, 'u2', members) === 'u2', 'T3f family 传已加入成员保留');
ok(link.normalizeRemindTo(famItem, 'guest_abc', members) === 'owner', 'T3g family 传虚拟成员回退 owner');

// ---------- T4 派生待办载荷 ----------
const pExp = link.expirePayload({ id: 7, title: '驾照', expireAt: '2027-03-01', remindBefore: 30, remindTo: 'owner', visibility: 'only_me' }, 1, { meId: 'me1', meName: '我', members: members });
ok(pExp.title.indexOf('驾照') >= 0, 'T4a 到期待办标题含名称', pExp.title);
ok(pExp.dueAt === at9(2027, 3, 1), 'T4b due = expire_at 当天 09:00', pExp.dueAt);
ok(pExp.kind === 'expire' && pExp.sourceId === '7' && pExp.sourceSeq === 1, 'T4c kind/sourceId/sourceSeq 齐备（INV-7）');
ok(pExp.meta.advanceDays === 30 && pExp.meta.sourceType === 'expire', 'T4d meta 记录提前量');
ok(pExp.remind.rules[0].offsetMinutes === -30 * 1440, 'T4e 提前 30 天进入 remind 规则');
ok(pExp.visibility === 'only_me' && pExp.assigneeId === 'me1', 'T4f 私密条目派生待办不提升可见范围');
const pFam = link.expirePayload({ id: 8, title: '车险', expireAt: '2027-03-01', remindBefore: 0, remindTo: 'family', visibility: 'family' }, 2, { meId: 'u2', meName: '老婆', members: members });
ok(pFam.visibility === 'core_family' && pFam.assignee === '' && pFam.assigneeId === '', 'T4g 家庭提醒对象 → 共享池未指派', pFam.assignee);
const pMem = link.expirePayload({ id: 9, title: '车险', expireAt: '2027-03-01', remindBefore: 3, remindTo: 'u2', visibility: 'family' }, 2, { meId: 'me1', meName: '我', members: members });
ok(pMem.assigneeId === 'u2' && pMem.assignee === '老婆', 'T4h 指定成员 → 待办指派给该成员');
const pDraw = link.drawPayload({ id: 3, title: '2026 小客车指标摇号', drawDate: '2027-06-26', remindBefore: 1, visibility: 'only_me' }, 1, { meId: 'me1', meName: '我' });
ok(pDraw.title.indexOf('摇号') >= 0 && pDraw.kind === 'draw' && pDraw.dueAt === at9(2027, 6, 26), 'T4i 摇号待办 due=摇号日 kind=draw');
const pRet = link.returnPayload({ id: 4, title: '首图借书卡', visibility: 'only_me' }, '小王子', '2027-01-10', { meId: 'me1', meName: '我' });
ok(pRet.title === '《小王子》还书' && pRet.kind === 'return' && pRet.sourceId === '4', 'T4j 借阅还书标题《书名》还书', pRet.title);
ok(pRet.remind.rules[0].offsetMinutes === -1440, 'T4k 还书提前 1 天提醒');

// ---------- T5 编排（内存假 taskStore） ----------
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

const st = makeStore();
const item = { id: 7, type: 'info', title: '驾照', expireAt: '2027-03-01', remindBefore: 30, remindTo: 'owner', remindOff: false, visibility: 'only_me' };
const ctx = { meId: 'me1', meName: '我', members: members };

Promise.resolve()
  .then(function () { return link.syncExpireTask(st, item, ctx); })
  .then(function (r) {
    ok(r.data.action === 'created' && activeOf(st, 'expire').length === 1, 'T5a E-01 开提醒生成 1 条派生待办', r);
    const t = activeOf(st, 'expire')[0];
    ok(t.title.indexOf('驾照') >= 0 && t.meta.advanceDays === 30 && t.sourceSeq === 1, 'T5b 派生待办字段完整');
    return link.syncExpireTask(st, item, ctx);
  })
  .then(function (r) {
    ok(r.data.action === 'noop' && activeOf(st, 'expire').length === 1, 'T5c 重复同步不产生第二条（幂等）', r.data && r.data.action);
    return link.syncExpireTask(st, Object.assign({}, item, { remindBefore: 7 }), ctx);
  })
  .then(function (r) {
    ok(r.data.action === 'updated' && activeOf(st, 'expire').length === 1, 'T5d 只改提前量 → 原地更新同一条', r.data && r.data.action);
    const t = activeOf(st, 'expire')[0];
    ok(t.meta.advanceDays === 7 && t.remind.rules[0].offsetMinutes === -7 * 1440, 'T5e 提前量写入 meta 与 remind');
    return link.syncExpireTask(st, Object.assign({}, item, { remindBefore: 7, expireAt: '2028-03-01' }), ctx);
  })
  .then(function (r) {
    const act = activeOf(st, 'expire');
    ok(r.data.action === 'replaced' && act.length === 1, 'T5f E-04 续期（到期日变）→ 替换，仍只有 1 条活跃', r.data && r.data.action);
    ok(act[0].sourceSeq === 2 && act[0].dueAt === at9(2028, 3, 1), 'T5g 新待办 source_seq+1 且 due 为新日期', act[0] && act[0].sourceSeq);
    ok(st.rows().length === 1, 'T5h 旧待办已作废删除，不留双提醒', st.rows().length);
    return link.syncExpireTask(st, Object.assign({}, item, { remindBefore: 7, remindOff: true }), ctx);
  })
  .then(function (r) {
    ok(r.data.action === 'closed' && activeOf(st, 'expire').length === 0, 'T5i E-03 remind_off → 关闭提醒删活跃待办', r.data && r.data.action);
    ok(st.rows().length === 0, 'T5j 关闭后不留活跃待办');
    return link.syncExpireTask(st, Object.assign({}, item, { remindBefore: 7, expireAt: '2029-03-01' }), ctx);
  })
  .then(function (r) {
    const act = activeOf(st, 'expire');
    // 旧派生待办关闭时已软删（不留活跃行），重新开启从 seq=1 起，不存在两条活跃冲突
    ok(r.data.action === 'created' && act.length === 1 && act[0].dueAt === at9(2029, 3, 1), 'T5k 关闭后再开提醒 / 改期 → 正常新建且仅 1 条活跃', act[0] && act[0].sourceSeq);
    return link.syncExpireTask(st, null, ctx);
  })
  .then(function () {
    return link.syncExpireTask(st, item, Object.assign({ demo: true }, ctx));
  })
  .then(function (r) {
    ok(r.data.action === 'skipped', 'T5l 演示模式不生成派生待办（INV-8）', r.data && r.data.action);
    return link.removeDerivedBySource(st, '7');
  })
  .then(function (r) {
    ok(r.data.removed === 1 && st.rows().length === 0, 'T5m E-07 删条目级联清派生待办', r.data);
    // 借阅：L-02 / L-04 / L-03
    const card = { id: 11, title: '首图借书卡', visibility: 'only_me' };
    return link.createReturnTask(st, { card: card, book: '小王子', dueDate: '2027-01-10', meId: 'me1', meName: '我' });
  })
  .then(function (r) {
    ok(r.data && r.data.kind === 'return' && r.data.title === '《小王子》还书', 'T5n L-02 记一本生成还书待办', r.data && r.data.title);
    const tid = r.data.id;
    return Promise.resolve()
      .then(function () { return link.renewReturnTask(st, tid, '2027-01-24'); })
      .then(function (rr) {
        const rets = st.rows().filter(function (t) { return t.kind === 'return'; });
        ok(rr.data && rr.data.dueAt === at9(2027, 1, 24), 'T5o L-04 续借更新同一待办 due', rr.data && rr.data.dueAt);
        ok(rets.length === 1 && rets.filter(function (t) { return String(t.id) === String(tid); }).length === 1, 'T5p 续借不删旧条、不新增第二条', rets.length);
        return link.completeReturnTask(st, tid);
      })
      .then(function (cr) {
        ok(cr.data && cr.data.state === 'done', 'T5q L-03 已还 = 完成待办');
        ok(activeOf(st, 'return').length === 0, 'T5r 已还后不再计入当前借阅');
        return link.removeDerivedBySource(st, '11');
      })
      .then(function (rm) {
        ok(rm.data.removed >= 1 && st.rows().length === 0, 'T5s L-06 删卡级联清还书待办', rm.data);
      });
  })
  .then(function () {
    // 摇号：D-02 / D-03
    const draw = { id: 21, title: '2026 小客车指标摇号', drawDate: '2027-06-26', remindBefore: 1, remindOff: false, visibility: 'only_me' };
    return link.syncDrawTask(st, draw, ctx).then(function (r) {
      const act = activeOf(st, 'draw');
      ok(r.data.action === 'created' && act.length === 1 && act[0].kind === 'draw' && act[0].dueAt === at9(2027, 6, 26), 'T5t D-02 开提醒生成 1 条摇号日待办', r.data && r.data.action);
      return link.syncDrawTask(st, Object.assign({}, draw, { status: 'won' }), ctx).then(function (r2) {
        ok(r2.data.action === 'noop' && activeOf(st, 'draw').length === 1, 'T5u D-03 改结果不新增待办', r2.data && r2.data.action);
        return link.syncDrawTask(st, Object.assign({}, draw, { drawDate: '2027-07-01' }), ctx);
      }).then(function (r3) {
        const act2 = activeOf(st, 'draw');
        ok(r3.data.action === 'replaced' && act2.length === 1 && act2[0].sourceSeq === 2, 'T5v 摇号日改期 → 替换 seq+1');
        return link.removeDerivedBySource(st, '21', 'draw');
      }).then(function (rm) {
        ok(rm.data.removed === 1 && activeOf(st, 'draw').length === 0, 'T5w D-04 删摇号记录级联删待办');
      });
    });
  })
  .then(function () {
    // 删派生待办 = 关提醒（INV-3）
    const cap = { home: null, lot: null };
    return link.onDerivedTaskRemoved({ kind: 'expire', sourceId: '7' }, { updateHome: function (id, p2) { cap.home = { id: id, patch: p2 }; return Promise.resolve({ data: {}, error: null }); } })
      .then(function (r1) {
        ok(r1.data.handled && cap.home && String(cap.home.id) === '7' && cap.home.patch.remindOff === true, 'T5x E-03 删到期派生待办 → 源条目标记 remindOff');
        return link.onDerivedTaskRemoved({ kind: 'draw', sourceId: '21' }, { updateLottery: function (id, p2) { cap.lot = { id: id, patch: p2 }; return Promise.resolve({ data: {}, error: null }); } });
      })
      .then(function (r2) {
        ok(r2.data.handled && cap.lot && String(cap.lot.id) === '21' && cap.lot.patch.remindOff === true, 'T5y 删摇号派生待办 → 源记录 remindOff');
        return link.onDerivedTaskRemoved({ kind: 'return', sourceId: '11' }, {});
      })
      .then(function (r3) { ok(r3.data.handled === false, 'T5z 还书待办删除不回写卡面（书自然移除）'); });
  })
  .then(function () {
    // ---------- T6 home_items 行映射 ----------
    const it = home._rowToItem({ id: 5, title: '驾照', type: 'info', visibility: 'only_me', expire_at: '2027-03-01', remind_before: 0, remind_to: 'family', remind_off: true, scene: 'borrow' }, 'me1');
    ok(it.remindBefore === 0, 'T6a remind_before=0 读回为 0（当天，不等于未开）', it.remindBefore);
    ok(it.remindTo === 'family' && it.remindOff === true && it.scene === 'borrow', 'T6b 提醒对象/关闭标记/场景读回');
    const itOld = home._rowToItem({ id: 6, title: '旧行', type: 'info', visibility: 'only_me' }, 'me1');
    ok(itOld.remindBefore === null && itOld.remindTo === 'owner' && itOld.remindOff === false && itOld.scene === '', 'T6c 缺列旧行安全默认');
    const rw = home._itemToRow({ type: 'info', title: '驾照', location: '', space: '其他', category: '证件', visibility: 'only_me', expireAt: '2027-03-01', remindBefore: 30, remindTo: 'owner', scene: 'borrow' }, { session: null, family: null });
    ok(rw.row && rw.row.remind_before === 30 && rw.row.remind_to === 'owner' && rw.row.remind_off === false && rw.row.scene === 'borrow', 'T6d itemToRow 写入提醒三件套与 scene', rw.row);
    const rwNull = home._itemToRow({ type: 'info', title: '会员', location: '', space: '其他', category: '卡券', visibility: 'only_me', remindBefore: null }, { session: null, family: null });
    ok(rwNull.row && rwNull.row.remind_before === null, 'T6e remindBefore=null 写为 NULL（未开提醒）');
    const rwItem = home._itemToRow({ type: 'item', title: '钥匙', location: '玄关', space: '玄关', category: '工具', visibility: 'only_me', scene: 'borrow', remindBefore: 7 }, { session: null, family: null });
    ok(rwItem.row && rwItem.row.scene === undefined && rwItem.row.remind_before === undefined, 'T6f 物品类不写 scene / 提醒字段');
    const miss1 = home._missingHomeCol({ message: 'column "remind_before" of relation "home_items" does not exist' }, { remind_before: 7, title: 'x' });
    ok(miss1 === 'remind_before', 'T6g 缺列判定：remind_before', miss1);
    const miss2 = home._missingHomeCol({ message: 'column issuer does not exist' }, { issuer: 'a', title: 'x' });
    ok(miss2 === 'issuer', 'T6h 缺列判定：issuer 兼容原口径', miss2);
    ok(home._missingHomeCol({ message: 'duplicate key' }, { remind_before: 7 }) === '', 'T6i 非缺列错误不误降级');
  })
  .then(function () {
    // ---------- T7 archive_lottery 行映射 ----------
    const lrow = lottery._rowToLottery({ id: 1, title: '小客车摇号', code: 'WZ01', draw_date: '2027-06-26', status: 'won', visibility: 'family', remind_before: 1, remind_off: false, owner_id: 'me1' }, 'me1');
    ok(lrow.status === 'won' && lrow.drawDate === '2027-06-26' && lrow.remindBefore === 1 && lrow.canEdit === true, 'T7a 摇号行读回');
    const lrow2 = lottery._rowToLottery({ id: 2, title: '默认', owner_id: 'u2' }, 'me1');
    ok(lrow2.status === 'pending' && lrow2.remindBefore === null && lrow2.visibility === 'only_me' && lrow2.canEdit === false, 'T7b 摇号默认值 pending / 未开提醒 / only_me');
    const noTitle = lottery._lotteryToRow({ title: '  ' }, { session: {}, family: null });
    ok(!!noTitle.error && noTitle.error.code === 'INVALID_PAYLOAD', 'T7c 摇号缺事项名拒绝保存');
    const noFam = lottery._lotteryToRow({ title: '入园摇号', visibility: 'family' }, { session: { user: { name: '我' } }, family: null });
    ok(!!noFam.error && noFam.error.code === 'NO_FAMILY', 'T7d 共享但无家庭拒绝保存');
    const okFam = lottery._lotteryToRow({ title: '入园摇号', visibility: 'family', drawDate: '2027-06-26', remindBefore: 0 }, { session: { user: { name: '我' } }, family: { familyId: 9 } });
    ok(okFam.row && okFam.row.family_id === 9 && okFam.row.status === 'pending' && okFam.row.remind_before === 0, 'T7e 摇号共享写入 family_id 与提醒提前量', okFam.row);
    ok(lottery.normRemindBefore('') === null && lottery.normRemindBefore(-1) === null && lottery.normRemindBefore('3') === 3, 'T7f 提前量归一化（负数/空→NULL）');
  })
  .then(function () {
    // ---------- T8 页面纯函数 ----------
    require('./pages/archive-expire/archive-expire.js');
    const expirePage = pagesStub._last;
    ok(expirePage._remindTextOf({ remindBefore: 7, remindTo: 'owner', remindOff: false }, []) === '提前 7 天 · 仅自己', 'T8a 到期卡提醒文案：提前 7 天 · 仅自己');
    ok(expirePage._remindTextOf({ remindBefore: 0, remindTo: 'family', remindOff: false }, []) === '当天 · 家人共享', 'T8b 当天 + 家人共享');
    ok(expirePage._remindTextOf({ remindBefore: 7, remindTo: 'owner', remindOff: true }, []) === '已关闭提醒（改期不自动重开）', 'T8c 关闭提醒标记文案');
    ok(expirePage._remindTextOf({ remindBefore: null, remindTo: 'owner', remindOff: false }, []) === '未设提醒 · 点此开启', 'T8d 未设提醒文案');
    ok(/老婆/.test(expirePage._remindTextOf({ remindBefore: 3, remindTo: 'u2', remindOff: false }, members)), 'T8e 指定成员显示成员名');

    require('./pages/archive-lottery/archive-lottery.js');
    const lotMod = require('./pages/archive-lottery/archive-lottery.js');
    const now = new Date(2027, 5, 20, 12, 0, 0).getTime();
    ok(lotMod.countdown({ status: 'pending', drawDate: '2027-06-26' }, now).text === '还有 6 天', 'T8f 摇号倒计时 还有 N 天');
    ok(lotMod.countdown({ status: 'pending', drawDate: '2027-06-19' }, now).text === '已过摇号日 · 待补结果', 'T8g 过摇号日未出结果文案');
    ok(lotMod.countdown({ status: 'won', drawDate: '2027-06-26' }, now).text === '', 'T8h 已中签不再显示倒计时');
    ok(lotMod.dateShow('2027-06-26') === '2027年6月26日', 'T8i 摇号日中文展示');

    const borrowMod = require('./pages/archive-borrow/archive-borrow.js');
    const tn = new Date(2027, 0, 5, 15, 0, 0).getTime();
    ok(borrowMod.bookLeft(at9(2027, 1, 10), tn).text === '还剩 5 天', 'T8j 借阅剩余天数');
    ok(borrowMod.bookLeft(at9(2027, 1, 3), tn).text === '已逾期 2 天' && borrowMod.bookLeft(at9(2027, 1, 3), tn).cls === 'red', 'T8k 借阅逾期标红');
    ok(borrowMod.bookLeft(at9(2027, 1, 5), tn).text === '今天到期', 'T8l 借阅今天到期');

    const arch = require('./pages/archive/archive.js');
    const ready = arch.SCENES.filter(function (s) { return s.status === 'ready'; }).map(function (s) { return s.key; });
    ok(ready.length === 7 && ready.indexOf('borrow') >= 0 && ready.indexOf('lottery') >= 0 && ready.indexOf('expire') >= 0 && ready.indexOf('gift') >= 0 && ready.indexOf('bills') >= 0 && ready.indexOf('schedule') >= 0, 'T8m 档案页 7 个已支持场景可进入（P2-③ 新增课程表）', ready);
    ok(arch.SCENES.every(function (s) { return s.status === 'ready' && s.url; }), 'T8n 档案页不再堆灰态占位卡（G-02）');
  })
  .then(function () {
    // ---------- T9 跟进页来源标与筛选 ----------
    const fu = require('./pages/followup/followup.js');
    const list = [
      { state: 'active', assignee: '我', dueAt: Date.now() + 86400000, kind: 'expire', sourceId: '7' },
      { state: 'active', assignee: '我', dueAt: Date.now() + 86400000, kind: '', sourceId: '' },
    ];
    const facets = fu.deriveFacets(list, Date.now(), 'all');
    ok(facets.srcChips.length === 2 && facets.srcChips[0].count === 2 && facets.srcChips[1].key === 'archive' && facets.srcChips[1].count === 1, 'T9a 跟进页档案来源筛选计数', facets.srcChips);
    const facets0 = fu.deriveFacets([list[1]], Date.now(), 'all');
    ok(facets0.srcChips.length === 0, 'T9b 无档案待办时不显示来源筛选行');
    ok(link.archiveTagOf(list[0]) === '档案' && link.archiveTagOf(list[1]) === '', 'T9c 跟进行来源标 档案');
  })
  .then(function () {
    // ---------- T10 软删前写入 meta.reason（回收站来源提示） ----------
    const rows = [];
    const st2 = {
      list: function () { return Promise.resolve({ data: rows.slice(), error: null }); },
      create: function (p) { const t = Object.assign({}, p, { id: 't' + (rows.length + 1) }); rows.push(t); return Promise.resolve({ data: t, error: null }); },
      update: function (id, patch) {
        const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
        if (i < 0) return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } });
        rows[i] = Object.assign({}, rows[i], patch);
        return Promise.resolve({ data: rows[i], error: null });
      },
      remove: function (id) {
        const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
        if (i >= 0) rows[i] = Object.assign({}, rows[i], { deletedAt: Date.now() }); // 模拟软删：保留行、标记删除时间
        return Promise.resolve({ data: { removed: i >= 0 ? 1 : 0 }, error: null });
      },
    };
    const it2 = { id: 7, type: 'info', title: '驾照', expireAt: '2028-03-01', remindBefore: 7, remindTo: 'owner', remindOff: false, visibility: 'only_me' };
    const c2 = { meId: 'me1', meName: '我', members: members };
    return link.syncExpireTask(st2, it2, c2)
      .then(function () { return link.syncExpireTask(st2, Object.assign({}, it2, { expireAt: '2028-04-01' }), c2); })
      .then(function (r) {
        const old = rows.filter(function (t) { return t.deletedAt && t.meta && t.meta.reason === 'replaced'; });
        ok(r.data.action === 'replaced' && old.length === 1, 'T10a 改期作废的旧待办写入 meta.reason=replaced', old.length);
        return link.syncExpireTask(st2, Object.assign({}, it2, { expireAt: '2028-04-01', remindOff: true }), c2);
      })
      .then(function (r) {
        ok(r.data.action === 'closed' && rows.filter(function (t) { return t.deletedAt && t.meta && t.meta.reason === 'closed'; }).length === 1, 'T10b 关闭提醒写入 meta.reason=closed');
        return link.syncExpireTask(st2, Object.assign({}, it2, { expireAt: '2028-04-01' }), c2);
      })
      .then(function () { return link.removeDerivedBySource(st2, '7'); })
      .then(function (r) {
        ok(rows.filter(function (t) { return t.deletedAt && t.meta && t.meta.reason === 'deleted'; }).length >= 1, 'T10c 删源级联写入 meta.reason=deleted', r && r.data);
        // 回收站展示映射
        // T10e/f 恢复冲突：同来源已有活跃派生待办时拒绝恢复；已完成的旧条不挡恢复
        const rowsAll = [
          { id: 'old', kind: 'expire', sourceId: '7', state: 'active' },
          { id: 'new', kind: 'expire', sourceId: '7', state: 'active' },
          { id: 'old2', kind: 'return', sourceId: '4', state: 'active' },
          { id: 'done1', kind: 'return', sourceId: '4', state: 'done' },
        ];
        const c1 = link.restoreConflict({ kind: 'expire', sourceId: '7' }, rowsAll, 'old');
        ok(c1 && c1.code === 'ARCHIVE_CONFLICT', 'T10e 同来源已有活跃派生待办 → 拒绝恢复旧条', c1);
        const c2 = link.restoreConflict({ kind: 'return', sourceId: '4' }, rowsAll, 'old2');
        ok(c2 === null, 'T10f 同来源仅已完成条 → 不挡恢复', c2);
        const rc = require('./pages/recycle/recycle.js');
        const fn = rc.reasonTextOf || rc._reasonTextOf;
        ok(typeof fn === 'function' && fn({ meta: { reason: 'replaced' } }).indexOf('改期') >= 0 && fn({ meta: {} }) === '', 'T10d 回收站 reason 文案映射', typeof fn);
      });
  })
  .then(function () {
    console.log('\nRESULT pass=' + pass + ' fail=' + fail);
    process.exit(fail ? 1 : 0);
  })
  .catch(function (e) {
    console.log('FAIL  未捕获异常 :: ' + (e && e.stack));
    console.log('\nRESULT pass=' + pass + ' fail=' + (fail + 1));
    process.exit(1);
  });
