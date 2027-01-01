/**
 * utils/gift-store.js — 家庭档案 P2-① · 压岁钱礼薄数据层（表 archive_gift + 本机金额）
 *
 * 红线：金额只落本机 storage（正式 jiashi_archive_amount_v1 / 演示 demo_archive_amount_v1），
 * 云端表没有 amount 列，任何写入路径都不带金额。
 * 时序：新增 = 云端 insert 成功 → 写本机金额（云端失败不写本机，避免孤儿键）；
 *       删除 = 软删（写 deleted_at，保留本机金额；彻底删除 / 过期清理时才清本机键）；
 *       编辑 = 云行更新成功 → 更新本机金额。
 * 回收站二期：deleted_at > 0 为软删；list 过滤已删；listDeleted / restoreGift / purgeGift / purgeExpiredGifts。
 * 权限：仅记录人（owner_id === meId）可编辑/删除；家人记录的条目只读，金额显示「— · 仅记录人可见」。
 */
'use strict';

const { cloud } = require('./cloud');
const fkeys = require('./family-keys');
const rc = require('./recycle-util');
const amountHistory = require('./amount-history');

const KEY_LIVE = 'jiashi_archive_amount_v1';
const KEY_DEMO = 'demo_archive_amount_v1';
const MODE_KEY = 'jiashi_mode_v1';
const AMOUNT_MAX = 9999999;

const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家庭档案' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写谁给的、金额和日期' },
  NOT_FOUND: { code: 'NOT_FOUND', message: '没有保存成功，这条记录可能已被删除或无权修改' },
  EXPIRED: rc.EXPIRED_ERR,
  FORBIDDEN: { code: 'FORBIDDEN', message: '仅记录人可处理这条记录' },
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
  // 金额键销毁路径（硬删降级 / 彻底删除 / 过期清理）：修改记录随金额键一并清（软删路径不进来）
  amountHistory.clear('g', id);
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

// 方向：in=收到（缺省，兼容存量无 direction 行）/ out=给出
function directionOf(g) { return g && g.direction === 'out' ? 'out' : 'in'; }

function rowToGift(row, me) {
  return {
    id: row.id,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id === undefined ? null : row.family_id,
    visibility: (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me',
    belongTo: row.belong_to || '',
    belongName: row.belong_name || '',
    direction: directionOf(row),
    giver: row.giver || '',
    giftDate: dateOf(row.gift_date),
    note: row.note || '',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    deletedAt: Number(row.deleted_at) || 0,
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}

function giftToRow(payload, ctx) {
  const p = payload || {};
  const direction = p.direction === 'out' ? 'out' : 'in';
  const giver = norm(p.giver).slice(0, 20);
  if (!giver) return { error: ERR.INVALID_PAYLOAD };
  const giftDate = dateOf(p.giftDate);
  if (!giftDate) return { error: ERR.INVALID_PAYLOAD };
  const red = checkRedline(giver) || checkRedline(p.note);
  if (red) return { error: red };
  // 给出记录不归属自家孩子：一律清空孩子字段，只留对方名字（giver）+ 备注
  const belongTo = direction === 'out' ? '' : norm(p.belongTo).slice(0, 64);
  const belongName = direction === 'out' ? '' : norm(p.belongName).slice(0, 30);
  // 默认家人可见；没有家庭上下文时自动降为仅自己（单机也能用，不报错）
  const session = ctx && ctx.session;
  const fam = ctx && ctx.family;
  const familyId = p.familyId || (fam && fam.familyId) || null;
  let visibility = p.visibility === 'only_me' ? 'only_me' : 'family';
  if (visibility !== 'only_me' && !familyId) visibility = 'only_me';
  const row = {
    direction: direction,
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
      let rows = (r.data || []).filter(function (row) { return !rc.isDeleted(row); }).map(function (row) { return rowToGift(row, me); });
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
    // 编辑金额：旧值在云端更新前取（record 内部自判 from>0 且 from!==to，演示模式不记）
    const oldAmount = hasAmount ? getAmount(id) : 0;
    const row = { updated_at: nowIso() };
    if (p.direction !== undefined) row.direction = p.direction === 'out' ? 'out' : 'in';
    const dirOut = row.direction === 'out';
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
    if (dirOut) {
      row.belong_to = '';
      row.belong_name = '';
    } else if (p.belongTo !== undefined || p.belongName !== undefined) {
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
      if (hasAmount) {
        // 云端成功后才记变更+写本机金额：失败时两者都不产生（record 内部自判有效性）
        amountHistory.record('g', id, oldAmount, amountVal);
        setAmount(id, amountVal);
      }
      return { data: rowToGift(affected[0], me), error: null };
    }));
  });
}

function removeGift(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const ts = Date.now();
    return safe(api().update(id, { deleted_at: ts, updated_at: nowIso() }).then(function (r) {
      if (r.error) {
        // 软删列缺失降级：回旧硬删，保持删除可用
        if (rc.isMissingColError(r.error)) {
          return api().remove(id).then(function (r2) {
            if (r2.error) return { data: null, error: r2.error };
            const rm = Array.isArray(r2.data) ? r2.data : [];
            if (!rm.length) return { data: null, error: ERR.NOT_FOUND };
            removeAmount(id);
            return { data: { removed: rm.length, soft: false }, error: null };
          });
        }
        return { data: null, error: r.error };
      }
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      // 软删期间保留本机金额（Q3）：彻底删除 / 过期清理时才清
      return { data: { removed: affected.length, soft: true, deletedAt: ts }, error: null };
    }));
  });
}

/** 按 id 取原始行（不过滤软删）：回收站恢复 / 彻底删除校验用 */
function fetchGiftRow(id) {
  return safe(api().list().then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const row = (r.data || []).filter(function (x) { return String(x.id) === String(id); })[0];
    return row ? { data: row, error: null } : { data: null, error: ERR.NOT_FOUND };
  }));
}

/** 回收站列表：30 天内软删记录，按 deleted_at 倒序 */
function listDeletedGifts(opts) {
  const o = opts || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const cutoff = rc.recycleCutoff();
      let rows = (r.data || []).filter(function (row) {
        const d = rc.deletedAtOf(row);
        return d > 0 && d >= cutoff;
      });
      rows = rows.filter(function (row) {
        const owner = row.owner_id || '';
        const vis = (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me';
        if (owner !== String(me) && vis === 'only_me') return false;
        return true;
      });
      const fid = (o.familyId === undefined || o.familyId === null || o.familyId === '') ? '' : String(o.familyId);
      if (fid) {
        rows = rows.filter(function (row) {
          return String(row.family_id || '') === fid || (row.owner_id === String(me) && !row.family_id);
        });
      }
      rows.sort(function (a, b) { return rc.deletedAtOf(b) - rc.deletedAtOf(a); });
      return { data: rows.map(function (row) { return rowToGift(row, me); }), error: null };
    }));
  });
}

/** 恢复：校验过期 → 清 deleted_at；本机金额一直保留，恢复后照常显示 */
function restoreGift(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchGiftRow(id).then(function (r0) {
      if (r0.error) return { data: null, error: r0.error };
      const row = r0.data;
      if (me && String(row.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
      const d = rc.deletedAtOf(row);
      if (!d) return { data: null, error: ERR.NOT_FOUND };
      if (d < rc.recycleCutoff()) return { data: null, error: ERR.EXPIRED };
      return safe(api().update(id, { deleted_at: 0, updated_at: nowIso() }).then(function (r) {
        if (r.error) return { data: null, error: r.error };
        const affected = Array.isArray(r.data) ? r.data : [];
        if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
        return { data: { restored: affected.length }, error: null };
      }));
    });
  });
}

/** 彻底删除：仅软删行可彻底删；物理删云行 → 清本机金额键 */
function purgeGift(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchGiftRow(id).then(function (r0) {
      if (r0.error) return { data: null, error: r0.error };
      if (me && String(r0.data.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
      if (!rc.isDeleted(r0.data)) return { data: null, error: ERR.NOT_FOUND };
      return safe(api().remove(id).then(function (r) {
        if (r.error) return { data: null, error: r.error };
        const removed = Array.isArray(r.data) ? r.data : [];
        if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
        removeAmount(id);
        return { data: { purged: removed.length }, error: null };
      }));
    });
  });
}

/** 过期清理：物理删 deleted_at < 30 天截止线的软删行，并清本机金额键 */
function purgeExpiredGifts() {
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const cutoff = rc.recycleCutoff();
      const expired = (r.data || []).filter(function (row) {
        const d = rc.deletedAtOf(row);
        if (me && String(row.owner_id || '') !== String(me)) return false;
        return d > 0 && d < cutoff;
      });
      let purged = 0;
      return expired.reduce(function (p, row) {
        return p.then(function () {
          return safe(api().remove(row.id).then(function (rr) {
            if (!rr.error && Array.isArray(rr.data) && rr.data.length) {
              purged += rr.data.length;
              removeAmount(row.id);
            }
          }));
        });
      }, Promise.resolve()).then(function () {
        return { data: { purged: purged }, error: null };
      });
    }));
  });
}

function createStore() {
  return {
    list: listGifts,
    create: createGift,
    update: updateGift,
    remove: removeGift,
    listDeleted: listDeletedGifts,
    restore: restoreGift,
    purge: purgeGift,
    purgeExpired: purgeExpiredGifts,
  };
}

module.exports = {
  createStore: createStore,
  listGifts: listGifts,
  createGift: createGift,
  updateGift: updateGift,
  removeGift: removeGift,
  listDeletedGifts: listDeletedGifts,
  restoreGift: restoreGift,
  purgeGift: purgeGift,
  purgeExpiredGifts: purgeExpiredGifts,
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
  directionOf: directionOf,
  _rowToGift: rowToGift,
  _giftToRow: giftToRow,
  _useBackend: _useBackend,
  _useSession: _useSession,
  AMOUNT_MAX: AMOUNT_MAX,
  KEY_LIVE: KEY_LIVE,
  KEY_DEMO: KEY_DEMO,
};
