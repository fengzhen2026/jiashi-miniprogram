/**
 * utils/archive-link.js — 家庭档案 P1 派生待办联动（纯规则 + 轻量编排，零 wx 依赖）
 *
 * 负责把三种档案事实派生为「跟进」里的待办，并维护不变量（见《字段规则总表》）：
 *   - 到期提醒：home_items(type=info, expire_at, remind_before/remind_to/remind_off) → tasks(kind='expire')
 *   - 借阅还书：home_items(scene='borrow') 名下每本书 → tasks(kind='return', 标题《书名》还书)
 *   - 摇号日  ：archive_lottery(draw_date, remind_before) → tasks(kind='draw')
 *
 * 不变量：
 *   INV-2 改期 = 旧派生待办删掉（replaced 语义）+ 新建 source_seq + 1；禁止原地改期造成双提醒
 *   INV-3 删派生待办 = 关提醒（由 detail 页调用 onDerivedTaskRemoved 回写 remind_off）
 *   INV-4 提醒对象不得超出条目可见范围（only_me → 仅 owner）
 *   INV-7 派生待办必带 kind + source_id + source_seq
 *   INV-8 演示模式不生成派生待办（页面传 demo:true 或 deriveEnabled(false) 跳过）
 *
 * 数据操作一律通过传入的 taskStore（契约同 utils/store.createTaskStore()）完成，便于 Node 单测。
 */
'use strict';

const remind = require('./remind');

const DERIVED_KINDS = ['expire', 'return', 'draw', 'birthday', 'bill'];
const SOURCE_KINDS = ['expire', 'return', 'draw', 'bill']; // 带 sourceId 的派生待办
const KIND_LABEL = { expire: '到期', return: '还书', draw: '摇号', birthday: '生日', bill: '扣费' };
const LEAD_OPTIONS = [0, 1, 3, 7, 15, 30, 90]; // 提前天数可选项（当天 / 提前1/3/7/15/30/90天）

function isDemoGuard(demo) { return !!demo; }
function deriveEnabled(isDemo) { return !isDemo; }

// ---------- 日期工具（YYYY-MM-DD ↔ 本地时间戳） ----------
function dateToTs(dateStr, hour) {
  if (!dateStr) return 0;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(dateStr));
  if (!m) return 0;
  const h = (hour === undefined || hour === null) ? 9 : hour;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, 0, 0).getTime();
}

function tsToDate(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '';
  const p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/** 距某日期还有几天（今天=0，昨天=-1）；非法日期返回 null */
function daysUntil(dateStr, now) {
  const t0 = dateToTs(dateStr, 0);
  if (!t0) return null;
  const base = now ? new Date(now) : new Date();
  const today = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
  return Math.round((t0 - today) / 86400000);
}

// ---------- 派生任务判定 ----------
function isClosedTask(t) {
  if (!t) return true;
  const s = t.state || '';
  if (s === 'done' || s === 'declined' || s === 'replaced' || s === 'deleted') return true;
  if (t.viewType === 'done') return true;
  if (t.deletedAt || t.deleted_at) return true;
  return false;
}

function sourceIdOf(t) { return String((t && (t.sourceId || t.source_id)) || ''); }
function sourceSeqOf(t) { return Number((t && (t.sourceSeq || t.source_seq)) || 0); }

/** 某来源条目的派生待办（全部，含已完成） */
function derivedBySource(tasks, sourceId, kind) {
  const sid = String(sourceId);
  return (tasks || []).filter(function (t) {
    if (!t) return false;
    if (kind && t.kind !== kind) return false;
    return sourceIdOf(t) === sid;
  });
}

/** 是否「档案」派生待办（跟进页来源标 / 筛选） */
function isArchiveTask(t) {
  if (!t) return false;
  if (t.kind === 'birthday') return true;
  if (SOURCE_KINDS.indexOf(t.kind) >= 0 && sourceIdOf(t)) return true;
  return false;
}
function archiveTagOf(t) { return isArchiveTask(t) ? '档案' : ''; }

// ---------- 提醒对象边界（INV-4） ----------
/** 允许的提醒对象：仅自己（owner）；条目共享时才可以选 家人共享 或 已加入且非虚拟成员 */
function allowedRemindTargets(item, members) {
  const out = [{ key: 'owner', label: '仅自己' }];
  if (!item || item.visibility === 'only_me') return out;
  out.push({ key: 'family', label: '家人共享' });
  (members || []).forEach(function (m) {
    if (!m || !m.id) return;
    if (m.isVirtual || m.isGuest) return; // 虚拟/游客成员不可被指定
    if (m.isMe) return; // 自己已由 owner 覆盖
    out.push({ key: String(m.id), label: m.name || '家人' });
  });
  return out;
}

/** 归一化 remindTo：不合法或超出可见范围 → 回退 owner */
function normalizeRemindTo(item, remindTo, members) {
  const allowed = allowedRemindTargets(item, members).map(function (x) { return x.key; });
  const v = String(remindTo || 'owner');
  return allowed.indexOf(v) >= 0 ? v : 'owner';
}

function resolveAssignee(remindTo, opts) {
  const o = opts || {};
  if (remindTo === 'family') return { assignee: '', assigneeId: '' };
  if (remindTo && remindTo !== 'owner') {
    const m = (o.members || []).filter(function (x) { return String(x.id) === String(remindTo); })[0];
    if (m && !m.isVirtual && !m.isGuest) return { assignee: m.name || '', assigneeId: String(remindTo) };
  }
  return { assignee: o.meName || '我', assigneeId: o.meId || '' };
}

// ---------- 派生任务载荷构造 ----------
function baseTask(p) {
  return {
    title: p.title,
    note: '来自家庭档案 · ' + p.sourceLabel,
    location: '',
    assignee: p.assignee,
    assigneeId: p.assigneeId,
    visibility: p.visibility,
    viewType: 'todo',
    state: p.state,
    dueAt: p.dueAt,
    repeat: '',
    rawText: '',
    kind: p.kind,
    meta: p.meta,
    sourceId: String(p.sourceId),
    sourceSeq: p.sourceSeq,
    remind: p.remind,
    force: true, // 绕过同标题判重：派生待办由 sourceId 保证唯一，不能被同名普通待办拦下
  };
}

function expirePayload(item, seq, opts) {
  const o = opts || {};
  const days = Math.max(0, Number(item.remindBefore) || 0);
  const to = normalizeRemindTo(item, item.remindTo, o.members);
  const who = resolveAssignee(to, o);
  const vis = item.visibility === 'only_me' ? 'only_me' : 'core_family';
  return baseTask({
    title: item.title + '到期',
    sourceLabel: '到期提醒',
    assignee: who.assignee,
    assigneeId: who.assigneeId,
    state: who.assigneeId && who.assigneeId === (o.meId || '') ? 'active' : (who.assigneeId ? 'pending' : 'pending'),
    visibility: vis,
    dueAt: dateToTs(item.expireAt),
    kind: 'expire',
    meta: { advanceDays: days, sourceType: 'expire' },
    sourceId: String(item.id),
    sourceSeq: seq || 1,
    remind: remind.buildLeadRemind(days),
  });
}

function drawPayload(item, seq, opts) {
  const o = opts || {};
  const days = Math.max(0, Number(item.remindBefore) || 0);
  const vis = item.visibility === 'only_me' ? 'only_me' : 'core_family';
  return baseTask({
    title: item.title + ' · 摇号日',
    sourceLabel: '摇号记录',
    assignee: o.meName || '我',
    assigneeId: o.meId || '',
    state: o.meId ? 'active' : 'pending',
    visibility: vis,
    dueAt: dateToTs(item.drawDate),
    kind: 'draw',
    meta: { advanceDays: days, sourceType: 'draw' },
    sourceId: String(item.id),
    sourceSeq: seq || 1,
    remind: remind.buildLeadRemind(days),
  });
}

function returnPayload(card, book, dueDate, opts) {
  const o = opts || {};
  const b = String(book == null ? '' : book).trim();
  const vis = card.visibility === 'only_me' ? 'only_me' : 'core_family';
  return baseTask({
    title: '《' + b + '》还书',
    sourceLabel: '借阅卡',
    assignee: o.meName || '我',
    assigneeId: o.meId || '',
    state: o.meId ? 'active' : 'pending',
    visibility: vis,
    dueAt: dateToTs(dueDate),
    kind: 'return',
    meta: { book: b, cardId: String(card.id), sourceType: 'borrow' },
    sourceId: String(card.id),
    sourceSeq: 0, // 借阅按「一本书一条待办」，不参与改期 seq 代次
    remind: remind.buildLeadRemind(1), // 还书：提前 1 天
  });
}

// ---------- 账单与订阅（P2-②）：到期扣费 / 缴费、试用转正 ----------
/** 到期口径：试用期内（trial_end ≥ 今天）→ due=trial_end、提前 1 天；否则 due=next_date、提前 remind_before 天 */
function billDueOf(bill, now) {
  if (!bill) return null;
  const trial = bill.trialEnd || '';
  const dn = trial ? daysUntil(trial, now) : null;
  if (trial && dn !== null && dn >= 0) return { due: trial, lead: 1, trial: true };
  return { due: bill.nextDate || '', lead: Math.max(0, Number(bill.remindBefore) || 0), trial: false };
}

function billTitleOf(bill, trial) {
  const suffix = trial ? ' 试用到期' : (bill.billType === 'utility' ? ' 缴费' : ' 扣费');
  return String(bill.title || '').trim() + suffix;
}

function billPayload(bill, seq, opts) {
  const o = opts || {};
  const d = billDueOf(bill, o.now);
  const vis = bill.visibility === 'only_me' ? 'only_me' : 'core_family';
  return baseTask({
    title: billTitleOf(bill, d.trial),
    sourceLabel: '账单与订阅',
    assignee: o.meName || '我',
    assigneeId: o.meId || '',
    state: o.meId ? 'active' : 'pending',
    visibility: vis,
    dueAt: dateToTs(d.due),
    kind: 'bill',
    meta: {
      advanceDays: d.lead,
      sourceType: 'bill',
      billType: bill.billType || 'subscription',
      period: bill.period || 'monthly',
    },
    sourceId: String(bill.id),
    sourceSeq: seq || 1,
    remind: remind.buildLeadRemind(d.lead),
  });
}

/** 派生条件：在用 + 有下次日期 + 未签代扣 + 未关提醒 */
function billDesired(bill) {
  if (!bill || !bill.id || !bill.nextDate) return false;
  if (bill.status === 'stopped') return false;
  if (bill.autoDebit) return false;
  if (bill.remindOff) return false;
  return true;
}

// ---------- 编排实现 ----------
// reason: 'replaced'（存档改期作废旧条）/ 'closed'（源关闭提醒）/ 'deleted'（源记录被删）。
// 软删前写入 meta.reason，回收站据此展示来源提示；update 失败不阻断删除。
function removeAll(taskStore, list, reason) {
  return (list || []).reduce(function (p, t) {
    return p.then(function () {
      const tag = (reason && taskStore && typeof taskStore.update === 'function')
        ? Promise.resolve(taskStore.update(t.id, {
            meta: Object.assign({}, t.meta || {}, { reason: reason }),
          })).then(function () { return null; }, function () { return null; })
        : Promise.resolve(null);
      return tag.then(function () {
        return Promise.resolve(taskStore.remove(t.id)).then(function () { return null; }, function () { return null; });
      });
    });
  }, Promise.resolve()).then(function () { return null; });
}

function diffPatch(cur, payload) {
  const patch = {};
  if (cur.title !== payload.title) patch.title = payload.title;
  if ((cur.assignee || '') !== (payload.assignee || '')) patch.assignee = payload.assignee;
  if ((cur.assigneeId || '') !== (payload.assigneeId || '')) patch.assigneeId = payload.assigneeId;
  if ((cur.visibility || '') !== (payload.visibility || '')) patch.visibility = payload.visibility;
  if (cur.state !== payload.state) patch.state = payload.state;
  if (JSON.stringify(cur.meta || {}) !== JSON.stringify(payload.meta || {})) patch.meta = payload.meta;
  if (JSON.stringify(cur.remind || null) !== JSON.stringify(payload.remind || null)) patch.remind = payload.remind;
  return Object.keys(patch).length ? patch : null;
}

/**
 * 通用同步：按 sourceId + kind 保持「同一时刻只有 1 条活跃派生待办」。
 * desired=false → 关闭（删活跃）；desired=true → 无则建、同 dueAt 则原地更新、不同 dueAt 则替换（seq+1）。
 */
function syncDerived(taskStore, opts) {
  const o = opts || {};
  if (!taskStore || !o.sourceId || !o.kind) return Promise.resolve({ data: { action: 'noop' }, error: null });
  return Promise.resolve(taskStore.list()).then(function (res) {
    if (res && res.error) return { data: null, error: res.error };
    const tasks = (res && res.data) || [];
    const mine = derivedBySource(tasks, o.sourceId, o.kind);
    const active = mine.filter(function (t) { return !isClosedTask(t); });
    let maxSeq = 0;
    mine.forEach(function (t) { const n = sourceSeqOf(t); if (n > maxSeq) maxSeq = n; });

    if (!o.desired) {
      if (!active.length) return { data: { action: 'noop', task: null }, error: null };
      return removeAll(taskStore, active, 'closed').then(function () { return { data: { action: 'closed', task: null }, error: null }; });
    }

    const cur = active.slice().sort(function (a, b) { return sourceSeqOf(b) - sourceSeqOf(a); })[0];
    if (!cur) {
      const payload = o.buildPayload(maxSeq + 1);
      return Promise.resolve(taskStore.create(payload)).then(function (r) {
        if (r && r.error) return { data: null, error: r.error };
        if (r && r.data && r.data.conflict) return { data: { action: 'conflict', task: r.data.existing || null }, error: null };
        return { data: { action: 'created', task: r.data }, error: null };
      });
    }

    const probe = o.buildPayload(maxSeq + 1);
    if ((Number(cur.dueAt) || 0) !== (Number(probe.dueAt) || 0)) {
      // INV-2 改期：旧派生待办作废（删）+ 新建 seq+1
      const payload = o.buildPayload(maxSeq + 1);
      return removeAll(taskStore, active, 'replaced').then(function () {
        return Promise.resolve(taskStore.create(payload));
      }).then(function (r) {
        if (r && r.error) return { data: null, error: r.error };
        if (r && r.data && r.data.conflict) return { data: { action: 'conflict', task: r.data.existing || null }, error: null };
        return { data: { action: 'replaced', task: r.data }, error: null };
      });
    }
    const patch = diffPatch(cur, probe);
    if (!patch) return { data: { action: 'noop', task: cur }, error: null };
    return Promise.resolve(taskStore.update(cur.id, patch)).then(function (r) {
      if (r && r.error) return { data: null, error: r.error };
      return { data: { action: 'updated', task: (r && r.data) || cur }, error: null };
    });
  }).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } };
  });
}

// ---------- 到期提醒 ----------
function expireDesired(item) {
  return !!(item && item.type === 'info' && item.expireAt && !item.remindOff
    && item.remindBefore !== null && item.remindBefore !== undefined);
}

function syncExpireTask(taskStore, item, opts) {
  const o = opts || {};
  if (!item || !item.id || isDemoGuard(o.demo)) return Promise.resolve({ data: { action: 'skipped' }, error: null });
  return syncDerived(taskStore, {
    kind: 'expire',
    sourceId: String(item.id),
    desired: expireDesired(item),
    buildPayload: function (seq) { return expirePayload(item, seq, o); },
  });
}

// ---------- 摇号日提醒 ----------
function drawDesired(item) {
  return !!(item && item.drawDate && !item.remindOff
    && item.remindBefore !== null && item.remindBefore !== undefined);
}

function syncDrawTask(taskStore, item, opts) {
  const o = opts || {};
  if (!item || !item.id || isDemoGuard(o.demo)) return Promise.resolve({ data: { action: 'skipped' }, error: null });
  return syncDerived(taskStore, {
    kind: 'draw',
    sourceId: String(item.id),
    desired: drawDesired(item),
    buildPayload: function (seq) { return drawPayload(item, seq, o); },
  });
}

// ---------- 账单与订阅：派生与完成推进 ----------
function syncBillTask(taskStore, bill, opts) {
  const o = opts || {};
  if (!bill || !bill.id || isDemoGuard(o.demo)) return Promise.resolve({ data: { action: 'skipped' }, error: null });
  return syncDerived(taskStore, {
    kind: 'bill',
    sourceId: String(bill.id),
    desired: billDesired(bill),
    buildPayload: function (seq) { return billPayload(bill, seq, o); },
  });
}

/**
 * 完成派生待办后的周期推进：
 *   next_date 推进一个周期（锚点日固定、月末钳制）；若仍 ≤ 今天则继续推进（guard ≤ 120 防死循环）；
 *   回写账单后若传了 taskStore，再按新日期派生「下一期」待办（新 source_seq）。
 */
function onBillTaskDone(task, adapters) {
  if (!task || task.kind !== 'bill' || !sourceIdOf(task)) return Promise.resolve({ data: { handled: false }, error: null });
  const a = adapters || {};
  const billStore = require('./bill-store');
  const getBill = a.getBill || function (id) { return billStore.getBill(String(id)); };
  const updateBill = a.updateBill || function (id, patch) { return billStore.updateBill(String(id), patch); };
  const now = a.now || Date.now();
  return Promise.resolve(getBill(String(sourceIdOf(task)))).then(function (r) {
    if (!r || r.error || !r.data) return { data: { handled: false }, error: null };
    const bill = r.data;
    if (!bill.nextDate) return { data: { handled: false }, error: null };
    let next = billStore.nextPeriodDate(bill.nextDate, bill.period, bill.anchorDay);
    let guard = 0;
    while (next && daysUntil(next, now) <= 0 && guard < 120) {
      next = billStore.nextPeriodDate(next, bill.period, bill.anchorDay);
      guard++;
    }
    if (!next) return { data: { handled: false }, error: null };
    // 带 anchorDay：推进后保留原锚点日（1/31 → 2/28 → 3/31 不漂移）
    return Promise.resolve(updateBill(bill.id, { nextDate: next, anchorDay: bill.anchorDay || 0 })).then(function (u) {
      if (u && u.error) return { data: null, error: u.error };
      const updated = (u && u.data) || bill;
      if (!a.taskStore) return { data: { handled: true, nextDate: next, task: null }, error: null };
      return syncBillTask(a.taskStore, updated, {
        meId: a.meId || '', meName: a.meName || '我', demo: a.demo, now: now,
      }).then(function (sr) {
        if (sr && sr.error) return { data: { handled: true, nextDate: next, task: null }, error: sr.error };
        return { data: { handled: true, nextDate: next, task: (sr && sr.data && sr.data.task) || null }, error: null };
      });
    });
  }).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } };
  });
}

// ---------- 借阅卡 ----------
function createReturnTask(taskStore, opts) {
  const o = opts || {};
  if (!o.card || !o.card.id || !String(o.book || '').trim() || !o.dueDate || isDemoGuard(o.demo)) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_PAYLOAD', message: '请填写书名和应还日' } });
  }
  const payload = returnPayload(o.card, o.book, o.dueDate, o);
  return Promise.resolve(taskStore.create(payload)).then(function (r) {
    if (r && r.error) return { data: null, error: r.error };
    if (r && r.data && r.data.conflict) return { data: r.data.existing || null, error: null };
    return { data: r.data, error: null };
  });
}

/** L-04 续借：更新同一待办 due，不新增第二条 */
function renewReturnTask(taskStore, taskId, newDueDate, opts) {
  const o = opts || {};
  if (!taskId || !newDueDate) return Promise.resolve({ data: null, error: { code: 'INVALID_PAYLOAD', message: '请选择新的应还日' } });
  return Promise.resolve(taskStore.update(taskId, {
    dueAt: dateToTs(newDueDate),
    remind: remind.buildLeadRemind(1),
    // 续借即重新在借：若该条曾被标为已还（state=done），续借后回到活跃，否则不会再提醒
    state: 'active',
  })).then(function (r) {
    if (r && r.error) return { data: null, error: r.error };
    return { data: r.data, error: null };
  });
}

function completeReturnTask(taskStore, taskId) {
  if (!taskId) return Promise.resolve({ data: null, error: { code: 'INVALID_ID', message: '缺少记录 id' } });
  return Promise.resolve(taskStore.update(taskId, { state: 'done' })).then(function (r) {
    if (r && r.error) return { data: null, error: r.error };
    return { data: r.data, error: null };
  });
}

/**
 * 回收站恢复前校验：同 kind + sourceId 已有活跃派生待办时拒绝恢复。
 * 否则改期作废的旧条被恢复后会与新条并存，等于同一份档案重复提醒（违反 INV-2「同一时刻仅 1 条活跃」）。
 */
function restoreConflict(row, rows, selfId) {
  if (!row) return null;
  const kind = row.kind || '';
  const sid = row.source_id || row.sourceId || '';
  if (!kind || !sid) return null;
  const dup = (rows || []).filter(function (t) {
    if (!t || String(t.id) === String(selfId)) return false;
    if (t.deletedAt || t.deleted_at) return false;
    if (t.state === 'done' || t.state === 'declined') return false;
    return (t.kind || '') === kind && String(t.source_id || t.sourceId || '') === String(sid);
  });
  return dup.length
    ? { code: 'ARCHIVE_CONFLICT', message: '这份档案已有新的提醒待办，恢复会重复提醒；如确需恢复，请先处理掉当前待办' }
    : null;
}

/** 删除某来源名下全部派生待办（含已完成），用于删卡/删条目/删摇号记录级联 */
function removeDerivedBySource(taskStore, sourceId, kind) {
  if (!taskStore || !sourceId) return Promise.resolve({ data: { removed: 0 }, error: null });
  return Promise.resolve(taskStore.list()).then(function (res) {
    if (res && res.error) return { data: null, error: res.error };
    const mine = derivedBySource((res && res.data) || [], sourceId, kind);
    return removeAll(taskStore, mine, 'deleted').then(function () {
      return { data: { removed: mine.length }, error: null };
    });
  }).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } };
  });
}

// ---------- 删派生待办 = 关提醒（INV-3，detail 页删除成功后调用） ----------
function onDerivedTaskRemoved(task, adapters) {
  if (!task || !task.sourceId) return Promise.resolve({ data: { handled: false }, error: null });
  const a = adapters || {};
  const kind = task.kind || '';
  if (kind === 'expire') {
    const up = a.updateHome || function (id, patch) {
      return require('./home-store').createStore().update(Number(id), patch);
    };
    return Promise.resolve(up(String(task.sourceId), { remindOff: true }))
      .then(function () { return { data: { handled: true }, error: null }; })
      .catch(function () { return { data: { handled: false }, error: null }; });
  }
  if (kind === 'draw') {
    const up = a.updateLottery || function (id, patch) {
      return require('./lottery-store').createStore().update(id, patch);
    };
    return Promise.resolve(up(String(task.sourceId), { remindOff: true }))
      .then(function () { return { data: { handled: true }, error: null }; })
      .catch(function () { return { data: { handled: false }, error: null }; });
  }
  if (kind === 'bill') {
    const up = a.updateBill || function (id, patch) {
      return require('./bill-store').updateBill(String(id), patch);
    };
    return Promise.resolve(up(String(task.sourceId), { remindOff: true }))
      .then(function () { return { data: { handled: true }, error: null }; })
      .catch(function () { return { data: { handled: false }, error: null }; });
  }
  return Promise.resolve({ data: { handled: false }, error: null });
}

module.exports = {
  DERIVED_KINDS: DERIVED_KINDS.slice(),
  SOURCE_KINDS: SOURCE_KINDS.slice(),
  KIND_LABEL: KIND_LABEL,
  LEAD_OPTIONS: LEAD_OPTIONS.slice(),
  deriveEnabled: deriveEnabled,
  dateToTs: dateToTs,
  tsToDate: tsToDate,
  daysUntil: daysUntil,
  isClosedTask: isClosedTask,
  derivedBySource: derivedBySource,
  isArchiveTask: isArchiveTask,
  archiveTagOf: archiveTagOf,
  allowedRemindTargets: allowedRemindTargets,
  normalizeRemindTo: normalizeRemindTo,
  expireDesired: expireDesired,
  drawDesired: drawDesired,
  expirePayload: expirePayload,
  drawPayload: drawPayload,
  returnPayload: returnPayload,
  syncExpireTask: syncExpireTask,
  syncDrawTask: syncDrawTask,
  syncBillTask: syncBillTask,
  billDesired: billDesired,
  billDueOf: billDueOf,
  billTitleOf: billTitleOf,
  billPayload: billPayload,
  onBillTaskDone: onBillTaskDone,
  createReturnTask: createReturnTask,
  renewReturnTask: renewReturnTask,
  completeReturnTask: completeReturnTask,
  removeDerivedBySource: removeDerivedBySource,
  restoreConflict: restoreConflict,
  onDerivedTaskRemoved: onDerivedTaskRemoved,
};
