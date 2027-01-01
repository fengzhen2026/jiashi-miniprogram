/**
 * utils/recycle-store.js — 回收站二期聚合层（6 类实体：待办 / 家藏 / 摇号 / 压岁钱 / 账单 / 课表）
 *
 * 职责：把 6 个数据源的 listDeleted 归一化成同一份列表结构；恢复 / 彻底删除 / 过期清理按 type 分发；
 * 恢复家藏 / 摇号 / 账单 / 课程表来源档案时级联恢复被一起删掉的派生待办（meta.reason='deleted'，INV-2 守卫）。
 * 数据真实读写仍在各 store（RLS 与权限边界不变）；本层不直接访问云库。
 */
'use strict';

const fkeys = require('./family-keys');
const rc = require('./recycle-util');
const taskMod = require('./store');
const homeStore = require('./home-store');
const lotteryStore = require('./lottery-store');
const giftStore = require('./gift-store');
const billStore = require('./bill-store');
const scheduleStore = require('./schedule-store');
const archiveLink = require('./archive-link');

const TYPES = [
  { key: 'all', label: '全部' },
  { key: 'task', label: '待办' },
  { key: 'item', label: '家藏' },
  { key: 'lottery', label: '摇号' },
  { key: 'gift', label: '压岁钱' },
  { key: 'bill', label: '账单' },
  { key: 'schedule', label: '课表' },
];

const TYPE_LABEL = {
  task: '待办', item: '家藏', lottery: '摇号', gift: '压岁钱', bill: '账单', schedule: '课表',
};

// 恢复来源档案时允许级联恢复的派生待办 kind（与 archive-link.SOURCE_TABLES 对齐，防不同表 id 相同串恢复）
const CASCADE_KINDS = {
  item: ['return', 'expire'],
  lottery: ['draw'],
  bill: ['bill'],
  schedule: ['course'],
  gift: [],
  task: [],
};

const ARCHIVE_REASON = {
  replaced: '来源档案改期，旧提醒已作废',
  closed: '来源档案已关闭提醒',
  deleted: '来源档案已删除',
};

function reasonTextOf(t) {
  const r = t && t.meta && t.meta.reason;
  return (r && ARCHIVE_REASON[r]) ? ARCHIVE_REASON[r] : '';
}

function formatTime(ts) {
  const d = new Date(Number(ts) || 0);
  if (isNaN(d.getTime())) return '';
  const p = function (v) { return v < 10 ? '0' + v : String(v); };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function storeOf(type) {
  if (type === 'task') return taskMod.createTaskStore();
  if (type === 'item') return homeStore.createStore();
  if (type === 'lottery') return lotteryStore.createStore();
  if (type === 'gift') return giftStore.createStore();
  if (type === 'bill') return billStore.createStore();
  if (type === 'schedule') return scheduleStore.createStore();
  return null;
}

function joinParts(parts) {
  return (parts || []).filter(function (x) { return !!x; }).join(' · ');
}

function baseItem(type, id, title, subtitle, deletedAt, meId, ownerId, extra) {
  const owned = !ownerId || !meId ? true : String(ownerId) === String(meId);
  return Object.assign({
    type: type,
    typeLabel: TYPE_LABEL[type] || '',
    id: id,
    title: title || '（无标题）',
    subtitle: subtitle || '',
    deletedAt: deletedAt,
    deletedText: formatTime(deletedAt),
    remainDays: rc.remainDays(deletedAt),
    reasonText: '',
    canRestore: owned,
    canPurge: owned,
    lockedText: owned ? '' : '仅记录人可处理',
  }, extra || {});
}

/** 各类型归一化：统一字段，页面不关心来源表结构 */
function normalizeTask(t, meId) {
  return baseItem('task', t.id, t.title, t.assignee || '', Number(t.deletedAt) || 0, meId, '', {
    reasonText: reasonTextOf(t),
    // 待办保持家庭协作口径：家庭成员可恢复；彻底删除仅创建者
    canRestore: true,
    canPurge: t.isCreator !== false,
    lockedText: t.isCreator === false ? '仅创建者可彻底删除' : '',
  });
}
function normalizeItem(it, meId) {
  const sub = it.type === 'info'
    ? joinParts([it.category, it.space])
    : joinParts([it.space, it.location]);
  return baseItem('item', it.id, it.title, sub, Number(it.deletedAt) || 0, meId, it.ownerId || '');
}
function normalizeLottery(l, meId) {
  return baseItem('lottery', l.id, l.title, joinParts([l.drawDate ? '摇号日 ' + l.drawDate : '', l.statusLabel || '']), Number(l.deletedAt) || 0, meId, l.ownerId || '');
}
function normalizeGift(g, meId) {
  const isOut = g.direction === 'out';
  const title = g.giver
    ? (g.giver + (!isOut && g.belongName ? ' · ' + g.belongName : ''))
    : (isOut ? '压岁钱（给出）' : '压岁钱');
  const sub = joinParts([isOut ? '给出' : '', g.giftDate, !isOut && g.belongName ? ('给 ' + g.belongName) : '']);
  return baseItem('gift', g.id, title, sub, Number(g.deletedAt) || 0, meId, g.ownerId || '');
}
function normalizeBill(b, meId) {
  const sub = joinParts([b.billTypeLabel || '', b.nextDate ? '下次 ' + b.nextDate : '']);
  return baseItem('bill', b.id, b.title, sub, Number(b.deletedAt) || 0, meId, b.ownerId || '');
}
function normalizeSchedule(c, meId) {
  const sub = joinParts([c.childName, joinParts([c.weekdayLabel, c.periodLabel])]);
  return baseItem('schedule', c.id, c.subject, sub, Number(c.deletedAt) || 0, meId, c.ownerId || '');
}

/** 聚合 6 源回收站列表：按删除时间倒序，附各类型计数；单源失败不拖垮整页 */
function listAll() {
  const ctx = fkeys.readCtx() || {};
  const meId = String(ctx.meId || '');
  const taskStore = taskMod.createTaskStore();
  const sources = [
    { key: 'task', run: function () { return taskStore.listDeleted(); } },
    { key: 'item', run: function () { return homeStore.createStore().listDeleted(); } },
    { key: 'lottery', run: function () { return lotteryStore.createStore().listDeleted(); } },
    { key: 'gift', run: function () { return giftStore.createStore().listDeleted(); } },
    { key: 'bill', run: function () { return billStore.createStore().listDeleted(); } },
    { key: 'schedule', run: function () { return scheduleStore.createStore().listDeleted(); } },
  ];
  const normOf = {
    task: normalizeTask, item: normalizeItem, lottery: normalizeLottery, gift: normalizeGift, bill: normalizeBill, schedule: normalizeSchedule,
  };
  return Promise.all(sources.map(function (s) {
    return Promise.resolve().then(s.run).then(function (r) {
      return { key: s.key, r: r };
    }).catch(function (e) {
      return { key: s.key, r: { data: null, error: { message: (e && e.message) || String(e) } } };
    });
  })).then(function (rs) {
    const items = [];
    const failed = [];
    const counts = { all: 0, task: 0, item: 0, lottery: 0, gift: 0, bill: 0, schedule: 0 };
    rs.forEach(function (x) {
      if (!x.r || x.r.error) { failed.push(x.key); return; }
      const list = x.r.data || [];
      counts[x.key] = list.length;
      list.forEach(function (row) {
        items.push(normOf[x.key](row, meId));
      });
    });
    items.sort(function (a, b) { return (b.deletedAt || 0) - (a.deletedAt || 0); });
    counts.all = items.length;
    return { data: { items: items, counts: counts, failedTypes: failed }, error: null };
  });
}

/** 恢复：按 type 分发；来源恢复成功后再级联恢复被一起删掉的派生待办 */
function restore(type, id) {
  const s = storeOf(type);
  if (!s || typeof s.restore !== 'function' || !id) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_TYPE', message: '不支持的条目类型' } });
  }
  return Promise.resolve(s.restore(id)).then(function (r) {
    if (r && r.error) return r;
    const kinds = CASCADE_KINDS[type] || [];
    if (!kinds.length) return { data: { restored: 1, cascaded: 0, skipped: 0 }, error: null };
    const taskStore = taskMod.createTaskStore();
    return archiveLink.restoreDerivedBySource(taskStore, String(id), kinds).then(function (cr) {
      const c = (cr && cr.data) || {};
      const out = { data: { restored: 1, cascaded: c.restored || 0, skipped: c.skipped || 0 }, error: null };
      if (cr && cr.error) out.warning = '来源已恢复，但相关提醒待办未恢复，请稍后重试';
      return out;
    });
  }).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } };
  });
}

/** 彻底删除：按 type 分发；待办同步清本机金额 */
function purge(type, id) {
  const s = storeOf(type);
  if (!s || typeof s.purge !== 'function' || !id) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_TYPE', message: '不支持的条目类型' } });
  }
  return Promise.resolve(s.purge(id)).then(function (r) {
    if (r && r.error) return r;
    if (type === 'task') {
      try { require('./task-amount').removeAmount(id); } catch (e) {}
    }
    return r;
  }).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } };
  });
}

/** 过期清理：6 源 best-effort（单源失败不影响其他源） */
function purgeExpired() {
  const keys = ['task', 'item', 'lottery', 'gift', 'bill', 'schedule'];
  return Promise.all(keys.map(function (k) {
    const s = storeOf(k);
    if (!s || typeof s.purgeExpired !== 'function') return Promise.resolve(0);
    return Promise.resolve().then(function () { return s.purgeExpired(); }).then(function (r) {
      return (r && !r.error && r.data && Number(r.data.purged)) || 0;
    }).catch(function () { return 0; });
  })).then(function (ns) {
    return { data: { purged: ns.reduce(function (a, b) { return a + b; }, 0) }, error: null };
  });
}

module.exports = {
  TYPES: TYPES,
  TYPE_LABEL: TYPE_LABEL,
  CASCADE_KINDS: CASCADE_KINDS,
  ARCHIVE_REASON: ARCHIVE_REASON,
  reasonTextOf: reasonTextOf,
  formatTime: formatTime,
  listAll: listAll,
  restore: restore,
  purge: purge,
  purgeExpired: purgeExpired,
};
