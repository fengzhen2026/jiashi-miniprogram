/**
 * utils/gift-store.js — 家庭档案 P2-① · 压岁钱礼薄数据层（表 archive_gift + 本机金额）
 *
 * 红线：金额只落本机 storage（正式 jiashi_archive_amount_v1 / 演示 demo_archive_amount_v1），
 * 云端表没有 amount 列，任何写入路径都不带金额。
 * 时序：新增 = 云端 insert 成功 → 写本机金额（云端失败不写本机，避免孤儿键）；
 *       删除 = 删云行成功 → 删本机金额键（删云失败保留本机键）；
 *       编辑 = 云行更新成功 → 更新本机金额。
 * 权限：仅记录人（owner_id === meId）可编辑/删除；家人记录的条目只读，金额显示「— · 仅记录人可见」。
 */
'use strict';

const { cloud } = require('./cloud');
const fkeys = require('./family-keys');

const KEY_LIVE = 'jiashi_archive_amount_v1';
const KEY_DEMO = 'demo_archive_amount_v1';
const MODE_KEY = 'jiashi_mode_v1';
const AMOUNT_MAX = 9999999;

const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家庭档案' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写谁给的、金额和日期' },
  NOT_FOUND: { code: 'NOT_FOUND', message: '没有保存成功，这条记录可能已被删除或无权修改' },
};
const REDLINE = ['支付密码', '银行卡密码', '交易密码', '取款密码', '查询密码', 'cvv'];

function norm(v) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' '); }
function nowIso() { return new Date().toISOString(); }
function safe(p) { return p.then(function (r) { return r; }).catch(function (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } }; }); }
function isDemoMode() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return false;
    return wx.getStorageSync(MODE_KEY) === 'demo';
  } catch (e) { return false; }
}
function checkRedline(text) {
  const v = norm(text).toLowerCase();
  if (!v) return null;
  for (let i = 0; i < REDLINE.length; i++) {
    if (v.indexOf(REDLINE[i]) >= 0) return { code: 'REDLINE', message: '密码 / 密钥类信息不支持记录' };
  }
  return null;
}

// ============ 本机金额（只写 storage，严禁上云） ============

function amountKey(demo) { return (demo === undefined ? isDemoMode() : !!demo) ? KEY_DEMO : KEY_LIVE; }

function readAmounts(demo) {
  try {
    const raw = wx.getStorageSync(amountKey(demo));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    return {};
  } catch (e) { return {}; }
}
function writeAmounts(map, demo) {
  try { wx.setStorageSync(amountKey(demo), map || {}); return true; } catch (e) { return false; }
}
/**
 * P2-② 起金额键加前缀（g: 压岁钱 / b: 账单），同一 map 内互不撞键。
 * 历史数据（P2-① 第一版）是纯数字键 = 压岁钱；读取时「前缀键优先 → 纯数字兜底」，写/删时顺手清旧键。
 * 账单必须只认 b:<id>，绝不回退读纯数字键（否则会被旧压岁钱同 id 的金额污染）。
 */
function localKey(kind, id) {
  const k = String(id == null ? '' : id).trim();
  return k ? (kind || 'g') + ':' + k : '';
}

function lookupAmount(map, kind, id) {
  const m = map || {};
  const p = localKey(kind, id);
  if (p && Number(m[p]) > 0) return Math.round(Number(m[p]) * 100) / 100;
  if ((kind || 'g') === 'g') {
    const legacy = Number(m[String(id)]);
    if (legacy > 0) return Math.round(legacy * 100) / 100;
  }
  return 0;
}

/** 一次性迁移：把旧纯数字键搬成 g:<id> 并删旧键（只在 listGifts 开头调用，幂等） */
function migrateLegacyAmounts(demo) {
  const m = readAmounts(demo);
  let changed = false;
  Object.keys(m).forEach(function (k) {
    if (/^\d+$/.test(k)) {
      const v = Number(m[k]);
      if (v > 0 && !m['g:' + k]) m['g:' + k] = Math.round(v * 100) / 100;
      delete m[k];
      changed = true;
    }
  });
  if (changed) writeAmounts(m, demo);
  return changed;
}

function setAmount(id, amount, demo) {
  if (id === null || id === undefined || id === '') return false;
  const n = Math.round(Number(amount) * 100) / 100;
  if (!isFinite(n) || n <= 0) return false;
  const m = readAmounts(demo);
  m[localKey('g', id)] = n;
  delete m[String(id)]; // 迁移：旧纯数字键一并清掉，防同一记录出现双份
  return writeAmounts(m, demo);
}
function getAmount(id, demo) {
  if (id === null || id === undefined || id === '') return 0;
  return lookupAmount(readAmounts(demo), 'g', id);
}
function removeAmount(id, demo) {
  if (id === null || id === undefined || id === '') return false;
  const m = readAmounts(demo);
  const p = localKey('g', id);
  const legacy = String(id);
  const has = Object.prototype.hasOwnProperty.call(m, p) || Object.prototype.hasOwnProperty.call(m, legacy);
  if (!has) return true;
  delete m[p];
  delete m[legacy];
  return writeAmounts(m, demo);
}

/** 金额输入校验：> 0、最多 2 位小数、上限 9,999,999 */
function parseAmount(input) {
  const s = String(input == null ? '' : input).trim().replace(/[¥,，\s]/g, '');
  if (!s) return { ok: false, value: 0, message: '请填写金额' };
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { ok: false, value: 0, message: '金额只填数字，最多 2 位小数' };
  const n = Number(s);
  if (!isFinite(n) || n <= 0) return { ok: false, value: 0, message: '金额要大于 0' };
  if (n > AMOUNT_MAX) return { ok: false, value: 0, message: '金额超过上限（最多 9999999）' };
  return { ok: true, value: Math.round(n * 100) / 100, message: '' };
}

/** 千分位展示：200 → ¥200；1200.5 → ¥1,200.5 */
function fmtYuan(n) {
  const num = Math.round((Number(n) || 0) * 100) / 100;
  if (!isFinite(num) || num <= 0) return '—';
  const parts = String(num).split('.');
  const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '¥' + intPart + (parts[1] ? '.' + parts[1] : '');
}

/** 单条金额展示：记录人本人且本机有值 → ¥ 数值；非记录人 → — · 仅记录人可见；本人无值（换设备）→ — */
function amountOf(item, meId, map) {
  if (!item) return '—';
  if (String(item.ownerId || '') !== String(meId || '')) return '— · 仅记录人可见';
  const m = map || readAmounts();
  const n = lookupAmount(m, 'g', item.id);
  if (!(n > 0)) return '—';
  return fmtYuan(n);
}

/**
 * 合计口径 ①：
 *   0 条 → —；
 *   混入任一非本人记录 → totalVisible=false、mixed=true、totalText='—'（不给部分和）；
 *   全部本人但存在本机缺金额条目 → totalVisible=false、missing=true、totalText='—'；
 *   全部本人且金额齐全 → ¥ 数值。
 */
function sumOf(items, meId, map) {
  const arr = Array.isArray(items) ? items : [];
  const count = arr.length;
  if (!count) return { count: 0, totalVisible: false, totalText: '—', mixed: false, missing: false };
  const mine = arr.filter(function (it) { return String(it.ownerId || '') === String(meId || ''); });
  if (mine.length !== count) {
    return { count: count, totalVisible: false, totalText: '—', mixed: true, missing: false };
  }
  const m = map || readAmounts();
  let total = 0;
  let missing = false;
  mine.forEach(function (it) {
    const n = lookupAmount(m, 'g', it.id);
    if (!(n > 0)) missing = true;
    else total += Math.round(n * 100) / 100;
  });
  if (missing) return { count: count, totalVisible: false, totalText: '—', mixed: false, missing: true };
  return { count: count, totalVisible: true, totalText: fmtYuan(Math.round(total * 100) / 100), mixed: false, missing: false };
}

/** 孩子筛选 chips：全部 + 按 belong_to 聚合（名字取 belong_name 快照）；不指定放最后 */
function groupByChild(items) {
  const arr = Array.isArray(items) ? items : [];
  const map = {};
  const order = [];
  arr.forEach(function (it) {
    const key = String(it.belongTo || '');
    if (!map[key]) {
      map[key] = { key: key, label: key ? (it.belongName || '家人') : '不指定', count: 0 };
      order.push(key);
    }
    map[key].count++;
  });
  const list = [];
  order.forEach(function (k) { if (k !== '') list.push(map[k]); });
  if (map['']) list.push(map['']);
  return [{ key: 'all', label: '全部', count: arr.length }].concat(list);
}

// ============ 行映射（白名单，无 amount） ============

function dateOf(v) {
  const s = String(v || '');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (!m) return '';
  return m[1] + '-' + ('0' + Number(m[2])).slice(-2) + '-' + ('0' + Number(m[3])).slice(-2);
}

function rowToGift(row, me) {
  return {
    id: row.id,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id === undefined ? null : row.family_id,
    visibility: (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me',
    belongTo: row.belong_to || '',
    belongName: row.belong_name || '',
    giver: row.giver || '',
    giftDate: dateOf(row.gift_date),
    note: row.note || '',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}

function giftToRow(payload, ctx) {
  const p = payload || {};
  const giver = norm(p.giver).slice(0, 20);
  if (!giver) return { error: ERR.INVALID_PAYLOAD };
  const giftDate = dateOf(p.giftDate);
  if (!giftDate) return { error: ERR.INVALID_PAYLOAD };
  const red = checkRedline(giver) || checkRedline(p.note);
  if (red) return { error: red };
  const belongTo = norm(p.belongTo).slice(0, 64);
  const belongName = norm(p.belongName).slice(0, 30);
  // 默认家人可见；没有家庭上下文时自动降为仅自己（单机也能用，不报错）
  const session = ctx && ctx.session;
  const fam = ctx && ctx.family;
  const familyId = p.familyId || (fam && fam.familyId) || null;
  let visibility = p.visibility === 'only_me' ? 'only_me' : 'family';
  if (visibility !== 'only_me' && !familyId) visibility = 'only_me';
  const row = {
    belong_to: belongTo,
    belong_name: belongName,
    giver: giver,
    gift_date: giftDate,
    note: norm(p.note).slice(0, 80),
    visibility: visibility,
    updated_at: nowIso(),
  };
  if (visibility !== 'only_me') {
    row.family_id = Number(familyId);
    if (session && session.user && session.user.name) row.owner_name = session.user.name;
  } else {
    row.family_id = familyId ? Number(familyId) : null;
    if (session && session.user && session.user.name) row.owner_name = session.user.name;
  }
  return { row: row };
}

// ============ 云端访问（可替换后端，供单测注入） ============

const API = {
  insert: function (row) { return cloud.database.from('archive_gift').insert(row).select(); },
  update: function (id, row) { return cloud.database.from('archive_gift').update(row).eq('id', Number(id)).select(); },
  remove: function (id) { return cloud.database.from('archive_gift').delete().eq('id', Number(id)).select(); },
  list: function () { return cloud.database.from('archive_gift').select('*').order('created_at', { ascending: false }); },
};
let backend = null;
function api() { return backend || API; }
function _useBackend(b) { backend = b || null; }

let sessionOverride;
function getSession() {
  if (sessionOverride !== undefined) return Promise.resolve(sessionOverride);
  return cloud.auth.getSession().then(function (r) { return r && !r.error && r.data ? r.data : null; });
}
function _useSession(s) { sessionOverride = s === undefined ? undefined : s; }
function requireSession() {
  return getSession().then(function (session) {
    return session ? { session: session, error: null } : { session: null, error: ERR.NO_SESSION };
  });
}
function getFamilyContext() { return fkeys.readCtx(); }

// ============ 对外：数据层 ============

function listGifts(opts) {
  const o = opts || {};
  migrateLegacyAmounts(); // 旧纯数字金额键 → g:<id>（幂等，仅首次真正写盘）
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      let rows = (r.data || []).map(function (row) { return rowToGift(row, me); });
      // 按当前家庭隔离：共享条目只留当前家庭；无家庭归属的个人私密条目跟随本人显示
      const fid = (o.familyId === undefined || o.familyId === null || o.familyId === '') ? '' : String(o.familyId);
      rows = rows.filter(function (g) {
        // 他人私密条目：RLS 已挡，客户端再兜一层（多家庭 / 异常返回时也不外泄）
        if (g.ownerId !== String(me) && g.visibility === 'only_me') return false;
        if (fid) return String(g.familyId || '') === fid || (g.visibility === 'only_me' && !g.familyId);
        return g.ownerId === String(me) && !g.familyId;
      });
      if (o.year) rows = rows.filter(function (g) { return String(g.giftDate || '').slice(0, 4) === String(o.year); });
      return { data: rows, error: null };
    }));
  });
}

function createGift(payload) {
  const p = payload || {};
  const pa = parseAmount(p.amount);
  if (!pa.ok) return Promise.resolve({ data: null, error: { code: 'INVALID_AMOUNT', message: pa.message } });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const built = giftToRow(p, { session: ctx.session, family: getFamilyContext() });
    if (built.error) return { data: null, error: built.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    return safe(api().insert(built.row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const created = Array.isArray(r.data) ? r.data[0] : null;
      if (!created) return { data: null, error: ERR.NOT_FOUND };
      // 云端成功后才写本机金额：失败时本机不产生孤儿键
      setAmount(created.id, pa.value);
      return { data: rowToGift(created, me), error: null };
    }));
  });
}

function updateGift(id, patch) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  const p = patch || {};
  let hasAmount = false;
  let amountVal = 0;
  if (p.amount !== undefined) {
    const pa = parseAmount(p.amount);
    if (!pa.ok) return Promise.resolve({ data: null, error: { code: 'INVALID_AMOUNT', message: pa.message } });
    hasAmount = true;
    amountVal = pa.value;
  }
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    const row = { updated_at: nowIso() };
    if (p.giver !== undefined) {
      const g = norm(p.giver).slice(0, 20);
      if (!g) return { data: null, error: ERR.INVALID_PAYLOAD };
      const red = checkRedline(g);
      if (red) return { data: null, error: red };
      row.giver = g;
    }
    if (p.giftDate !== undefined) {
      const d = dateOf(p.giftDate);
      if (!d) return { data: null, error: ERR.INVALID_PAYLOAD };
      row.gift_date = d;
    }
    if (p.belongTo !== undefined || p.belongName !== undefined) {
      row.belong_to = norm(p.belongTo).slice(0, 64);
      row.belong_name = norm(p.belongName).slice(0, 30);
    }
    if (p.note !== undefined) {
      const red = checkRedline(p.note);
      if (red) return { data: null, error: red };
      row.note = norm(p.note).slice(0, 80);
    }
    if (p.visibility !== undefined) row.visibility = p.visibility === 'only_me' ? 'only_me' : 'family';
    return safe(api().update(id, row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      if (hasAmount) setAmount(id, amountVal);
      return { data: rowToGift(affected[0], me), error: null };
    }));
  });
}

function removeGift(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(api().remove(id).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const removed = Array.isArray(r.data) ? r.data : [];
      if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
      // 云行删成功后才删本机金额键：云删失败保留本机键（避免云行还在、金额没了）
      removeAmount(id);
      return { data: { removed: removed.length }, error: null };
    }));
  });
}

function createStore() {
  return {
    list: listGifts,
    create: createGift,
    update: updateGift,
    remove: removeGift,
  };
}

module.exports = {
  createStore: createStore,
  listGifts: listGifts,
  createGift: createGift,
  updateGift: updateGift,
  removeGift: removeGift,
  // 本机金额
  readAmounts: readAmounts,
  writeAmounts: writeAmounts,
  setAmount: setAmount,
  getAmount: getAmount,
  removeAmount: removeAmount,
  amountKey: amountKey,
  localKey: localKey,
  lookupAmount: lookupAmount,
  migrateLegacyAmounts: migrateLegacyAmounts,
  // 纯函数
  parseAmount: parseAmount,
  fmtYuan: fmtYuan,
  amountOf: amountOf,
  sumOf: sumOf,
  groupByChild: groupByChild,
  dateOf: dateOf,
  _rowToGift: rowToGift,
  _giftToRow: giftToRow,
  _useBackend: _useBackend,
  _useSession: _useSession,
  AMOUNT_MAX: AMOUNT_MAX,
  KEY_LIVE: KEY_LIVE,
  KEY_DEMO: KEY_DEMO,
};
