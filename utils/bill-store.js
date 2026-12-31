/**
 * utils/bill-store.js — 家庭档案 P2-② · 账单与订阅数据层（表 archive_bills + 本机金额 / 尾号）
 *
 * 红线：
 *   1) 金额落本机金额 map（与压岁钱共用 jiashi_archive_amount_v1，键 b:<id>，与 g:<id> 前缀隔离，见 gift-store.localKey）；
 *   2) 渠道尾号落本机独立键 jiashi_archive_channel_tail_v1（演示 demo_archive_channel_tail_v1），仅 4 位数字；
 *   3) 云端 archive_bills 没有 amount / channel_tail / account_no 列，任何写入路径都不带金额与尾号；
 *   4) 户号不存账单表，走家记·信息·账号。
 * 时序：新增 = 云 insert 成功 → 写本机；删除 = 软删（写 deleted_at，保留本机金额/尾号，彻底删除/过期清理时才清）；编辑 = 云 update 成功 → 更新本机。
 * 可见性：订阅（subscription）固定 only_me（保存时强制）；生活缴费（utility）默认 family，无家庭上下文时降 only_me。
 * 派生待办（tasks kind='bill'）由 utils/archive-link.js 负责，本模块只管账单行与本机数据。
 */
'use strict';

const { cloud } = require('./cloud');
const fkeys = require('./family-keys');
const gift = require('./gift-store');
const amountHistory = require('./amount-history');
const rc = require('./recycle-util');

const KEY_TAIL_LIVE = 'jiashi_archive_channel_tail_v1';
const KEY_TAIL_DEMO = 'demo_archive_channel_tail_v1';
const MODE_KEY = 'jiashi_mode_v1';

const BILL_TYPES = ['subscription', 'utility'];
const BILL_TYPE_LABEL = { subscription: '订阅', utility: '生活缴费' };
const PERIODS = ['monthly', 'quarterly', 'yearly'];
const PERIOD_LABEL = { monthly: '每月', quarterly: '每季', yearly: '每年' };
const CHANNELS = ['wechat', 'alipay', 'bank', 'phone'];
const CHANNEL_LABEL = { wechat: '微信', alipay: '支付宝', bank: '银行', phone: '话费' };
const STATUSES = ['active', 'stopped'];

const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家庭档案' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '共享给家人需要先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写名称和下次日期' },
  NOT_FOUND: { code: 'NOT_FOUND', message: '没有保存成功，这条记录可能已被删除或无权修改' },
  EXPIRED: rc.EXPIRED_ERR,
  FORBIDDEN: { code: 'FORBIDDEN', message: '仅记录人可处理这条记录' },
};

const REDLINE = ['支付密码', '银行卡密码', '交易密码', '取款密码', '查询密码', 'cvv', '私钥', '助记词'];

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

/** 红线：完整银行卡号（13~19 位连续数字，去掉空格与连字符后判断） */
function checkCardNo(text) {
  const v = norm(text).replace(/[\s-]/g, '');
  if (!v) return null;
  if (/\d{13,19}/.test(v)) return { code: 'REDLINE', message: '完整卡号不支持记录，只留尾号 4 位就好' };
  return null;
}

/** 日期合法性：必须是 YYYY-MM-DD 且真实存在 */
function isDateStr(v) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(v || '').trim());
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
function dateOf(v) {
  const s = String(v || '');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (!m) return '';
  return m[1] + '-' + ('0' + Number(m[2])).slice(-2) + '-' + ('0' + Number(m[3])).slice(-2);
}

// ============ 本机：金额（共用金额 map 的 b:<id>）与尾号（独立键，b:<id> 前缀） ============

function localAmountOf(id, demo) {
  if (id === null || id === undefined || id === '') return 0;
  return gift.lookupAmount(gift.readAmounts(demo), 'b', id);
}
function setLocalAmount(id, amount, demo) {
  if (id === null || id === undefined || id === '') return false;
  const m = gift.readAmounts(demo);
  const k = gift.localKey('b', id);
  const n = Math.round(Number(amount) * 100) / 100;
  if (!isFinite(n) || n <= 0) delete m[k];
  else m[k] = n;
  return gift.writeAmounts(m, demo);
}

function tailKey(demo) { return (demo === undefined ? isDemoMode() : !!demo) ? KEY_TAIL_DEMO : KEY_TAIL_LIVE; }
function readTails(demo) {
  try {
    const raw = wx.getStorageSync(tailKey(demo));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    return {};
  } catch (e) { return {}; }
}
function writeTails(map, demo) {
  try { wx.setStorageSync(tailKey(demo), map || {}); return true; } catch (e) { return false; }
}
function localTailOf(id, demo) {
  if (id === null || id === undefined || id === '') return '';
  const m = readTails(demo);
  const t = String(m[gift.localKey('b', id)] || '');
  return /^\d{4}$/.test(t) ? t : '';
}
function setLocalTail(id, tail, demo) {
  if (id === null || id === undefined || id === '') return false;
  const m = readTails(demo);
  const k = gift.localKey('b', id);
  const t = String(tail == null ? '' : tail).trim();
  if (!/^\d{4}$/.test(t)) delete m[k];
  else m[k] = t;
  return writeTails(m, demo);
}

/** 尾号校验：留空允许；非 4 位数字拒绝 */
function parseTail(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return { ok: true, value: '', message: '' };
  if (!/^\d{4}$/.test(s)) return { ok: false, value: '', message: '尾号只填 4 位数字' };
  return { ok: true, value: s, message: '' };
}

/** 删除账单时一并清掉本机金额与尾号；修改记录随金额键一并清（软删路径不进来） */
function clearLocal(id, demo) {
  let changed = false;
  amountHistory.clear('b', id);
  const m = gift.readAmounts(demo);
  const k = id === null || id === undefined || id === '' ? '' : gift.localKey('b', id);
  if (k && Object.prototype.hasOwnProperty.call(m, k)) { delete m[k]; changed = gift.writeAmounts(m, demo); }
  const tails = readTails(demo);
  if (k && Object.prototype.hasOwnProperty.call(tails, k)) { delete tails[k]; changed = writeTails(tails, demo) || changed; }
  return changed;
}

/** 展示：记录人本人且有值 → ¥ 数值；非记录人 → — · 仅记录人可见；本人无值（换设备）→ — */
function amountTextOf(item, meId, map) {
  if (!item) return '—';
  if (String(item.ownerId || '') !== String(meId || '')) return '— · 仅记录人可见';
  const m = map || gift.readAmounts();
  const n = gift.lookupAmount(m, 'b', item.id);
  return n > 0 ? gift.fmtYuan(n) : '—';
}

/** 周期推进：锚点日固定（anchorDay），月末钳制；monthly +1 / quarterly +3 / yearly +12 月 */
function nextPeriodDate(dateStr, period, anchorDay) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  const add = period === 'yearly' ? 12 : (period === 'quarterly' ? 3 : 1);
  const ad = Number(anchorDay);
  const anchor = (ad >= 1 && ad <= 31) ? ad : Number(m[3]);
  let y = Number(m[1]);
  let mo = Number(m[2]) - 1 + add;
  y += Math.floor(mo / 12);
  mo = ((mo % 12) + 12) % 12;
  const last = new Date(y, mo + 1, 0).getDate();
  const d = Math.min(anchor, last);
  const p2 = function (n) { return (n < 10 ? '0' : '') + n; };
  return y + '-' + p2(mo + 1) + '-' + p2(d);
}

function normRemindBefore(v) {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !isFinite(n) || n < 0) return 3;
  return Math.min(365, Math.round(n));
}

// ============ 行映射（白名单，无 amount / tail / account_no） ============

function rowToBill(row, me) {
  const bt = BILL_TYPES.indexOf(row.bill_type) >= 0 ? row.bill_type : 'subscription';
  const st = row.status === 'stopped' ? 'stopped' : 'active';
  return {
    id: row.id,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id === undefined ? null : row.family_id,
    visibility: (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me',
    belongTo: row.belong_to || '',
    belongName: row.belong_name || '',
    billType: bt,
    billTypeLabel: BILL_TYPE_LABEL[bt],
    title: row.title || '',
    issuer: row.issuer || '',
    period: PERIODS.indexOf(row.period) >= 0 ? row.period : 'monthly',
    nextDate: dateOf(row.next_date),
    trialEnd: row.trial_end ? dateOf(row.trial_end) : '',
    autoDebit: !!row.auto_debit,
    remindBefore: (row.remind_before === null || row.remind_before === undefined) ? 3 : Number(row.remind_before),
    remindOff: !!row.remind_off,
    anchorDay: Number(row.anchor_day) >= 1 ? Number(row.anchor_day) : 0,
    channel: CHANNELS.indexOf(row.channel) >= 0 ? row.channel : '',
    status: st,
    statusLabel: st === 'stopped' ? '已停用' : '在用',
    note: row.note || '',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    deletedAt: Number(row.deleted_at) || 0,
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}

function billToRow(payload, ctx) {
  const p = payload || {};
  const title = norm(p.title).slice(0, 40);
  if (!title) return { error: ERR.INVALID_PAYLOAD };
  const nextDate = dateOf(p.nextDate);
  if (!isDateStr(nextDate)) return { error: { code: 'INVALID_PAYLOAD', message: '请选择下次扣费 / 缴费日期' } };
  const trialEnd = p.trialEnd ? dateOf(p.trialEnd) : '';
  if (trialEnd) {
    if (!isDateStr(trialEnd)) return { error: { code: 'INVALID_PAYLOAD', message: '试用截止日格式不对' } };
    if (trialEnd > nextDate) return { error: { code: 'INVALID_PAYLOAD', message: '试用截止日要早于下次日期' } };
  }
  const issuer = norm(p.issuer).slice(0, 20);
  const note = norm(p.note).slice(0, 80);
  const red = checkRedline(title) || checkRedline(issuer) || checkRedline(note)
    || checkCardNo(title) || checkCardNo(issuer) || checkCardNo(note);
  if (red) return { error: red };

  const billType = BILL_TYPES.indexOf(p.billType) >= 0 ? p.billType : 'subscription';
  const session = ctx && ctx.session;
  const fam = ctx && ctx.family;
  const familyId = p.familyId || (fam && fam.familyId) || null;
  // 订阅 / 会员固定 only_me；生活缴费可共享，无家庭上下文时降 only_me
  let visibility = 'only_me';
  if (billType === 'utility' && p.visibility !== 'only_me' && familyId) visibility = 'family';

  // 归属成员（可选）：空 = 全家共有；名字快照对齐 archive_gift 口径
  const belongTo = norm(p.belongTo).slice(0, 64);
  const belongName = norm(p.belongName).slice(0, 30);

  const row = {
    bill_type: billType,
    belong_to: belongTo,
    belong_name: belongName,
    title: title,
    issuer: issuer,
    period: PERIODS.indexOf(p.period) >= 0 ? p.period : 'monthly',
    next_date: nextDate,
    trial_end: trialEnd || null,
    auto_debit: !!p.autoDebit,
    remind_before: normRemindBefore(p.remindBefore),
    remind_off: !!p.remindOff,
    anchor_day: Number(nextDate.slice(8, 10)) || 1,
    channel: CHANNELS.indexOf(p.channel) >= 0 ? p.channel : '',
    status: p.status === 'stopped' ? 'stopped' : 'active',
    note: note,
    visibility: visibility,
    updated_at: nowIso(),
  };
  if (visibility !== 'only_me') {
    row.family_id = Number(familyId);
    if (session && session.user && session.user.name) row.owner_name = session.user.name;
  }
  return { row: row };
}

// ============ 云端访问（可替换后端，供单测注入） ============

const API = {
  insert: function (row) { return cloud.database.from('archive_bills').insert(row).select(); },
  update: function (id, row) { return cloud.database.from('archive_bills').update(row).eq('id', Number(id)).select(); },
  remove: function (id) { return cloud.database.from('archive_bills').delete().eq('id', Number(id)).select(); },
  list: function () { return cloud.database.from('archive_bills').select('*').order('created_at', { ascending: false }); },
};
let backend = null;
function api() { return backend || API; }

// 云库尚未执行迁移脚本时（列不存在）降级：缺哪列去哪个字段重试，不阻断保存。
// belong_to / belong_name（migrate_bills_belong_to.sql）。与 home-store 的 HOME_OPTIONAL_COLS 同一套模式。
const BILL_OPTIONAL_COLS = ['belong_to', 'belong_name'];
function missingBillCol(err, row) {
  if (!err || !row) return '';
  const msg = String(err.message || err.msg || err.details || err.hint || err || '');
  if (!/column|字段|列|schema|does not exist|不存在|PGRST204/i.test(msg)) return '';
  for (let i = 0; i < BILL_OPTIONAL_COLS.length; i++) {
    const c = BILL_OPTIONAL_COLS[i];
    if (Object.prototype.hasOwnProperty.call(row, c) && new RegExp(c.replace('_', '[_ ]?'), 'i').test(msg)) return c;
  }
  return '';
}
function insertBillRow(row, guard) {
  const g = guard === undefined ? 5 : guard;
  return api().insert(row).then(function (r) {
    if (r && r.error && g > 0) {
      const col = missingBillCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return insertBillRow(row2, g - 1);
      }
    }
    return r;
  });
}
function updateBillRow(id, row, guard) {
  const g = guard === undefined ? 5 : guard;
  return api().update(id, row).then(function (r) {
    if (r && r.error && g > 0) {
      const col = missingBillCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return updateBillRow(id, row2, g - 1);
      }
    }
    return r;
  });
}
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

function listBills(opts) {
  const o = opts || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      let rows = (r.data || []).filter(function (row) { return !rc.isDeleted(row); }).map(function (row) { return rowToBill(row, me); });
      const fid = (o.familyId === undefined || o.familyId === null || o.familyId === '') ? '' : String(o.familyId);
      rows = rows.filter(function (b) {
        // 他人私密条目：RLS 已挡，客户端再兜一层
        if (b.ownerId !== String(me) && b.visibility === 'only_me') return false;
        if (fid) return String(b.familyId || '') === fid || (b.visibility === 'only_me' && !b.familyId);
        return b.ownerId === String(me) && !b.familyId;
      });
      if (o.status) rows = rows.filter(function (b) { return b.status === o.status; });
      return { data: rows, error: null };
    }));
  });
}

/** 按 id 取单条（不做家庭列表过滤：派生联动 / 详情回调需要能取到共享行） */
function getBill(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const row = (r.data || []).filter(function (x) { return String(x.id) === String(id); })[0];
      if (!row || rc.isDeleted(row)) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToBill(row, me), error: null };
    }));
  });
}

function createBill(payload) {
  const p = payload || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const built = billToRow(p, { session: ctx.session, family: getFamilyContext() });
    if (built.error) return { data: null, error: built.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    return safe(insertBillRow(built.row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const created = Array.isArray(r.data) ? r.data[0] : null;
      if (!created) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToBill(created, me), error: null };
    }));
  });
}

function updateBill(id, patch) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  const p = patch || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    const row = { updated_at: nowIso() };
    if (p.belongTo !== undefined || p.belongName !== undefined) {
      row.belong_to = norm(p.belongTo).slice(0, 64);
      row.belong_name = norm(p.belongName).slice(0, 30);
    }
    if (p.billType !== undefined) {
      const bt = BILL_TYPES.indexOf(p.billType) >= 0 ? p.billType : 'subscription';
      row.bill_type = bt;
      // 订阅固定 only_me；改成订阅时可见性一并收口
      if (bt === 'subscription') row.visibility = 'only_me';
    }
    if (p.title !== undefined) {
      const t = norm(p.title).slice(0, 40);
      if (!t) return { data: null, error: ERR.INVALID_PAYLOAD };
      const red = checkRedline(t) || checkCardNo(t);
      if (red) return { data: null, error: red };
      row.title = t;
    }
    if (p.issuer !== undefined) {
      const v = norm(p.issuer).slice(0, 20);
      const red = checkRedline(v) || checkCardNo(v);
      if (red) return { data: null, error: red };
      row.issuer = v;
    }
    if (p.period !== undefined) row.period = PERIODS.indexOf(p.period) >= 0 ? p.period : 'monthly';
    if (p.nextDate !== undefined) {
      const d = dateOf(p.nextDate);
      if (!isDateStr(d)) return { data: null, error: { code: 'INVALID_PAYLOAD', message: '请选择下次扣费 / 缴费日期' } };
      row.next_date = d;
      // 锚点日：显式传入则保留（周期推进不漂移）；否则跟随新日期的日号
      const ad = Number(p.anchorDay);
      row.anchor_day = (ad >= 1 && ad <= 31) ? ad : (Number(d.slice(8, 10)) || 1);
    }
    if (p.trialEnd !== undefined) {
      if (!p.trialEnd) row.trial_end = null;
      else {
        const d = dateOf(p.trialEnd);
        if (!isDateStr(d)) return { data: null, error: { code: 'INVALID_PAYLOAD', message: '试用截止日格式不对' } };
        row.trial_end = d;
      }
    }
    if (p.autoDebit !== undefined) row.auto_debit = !!p.autoDebit;
    if (p.remindBefore !== undefined) row.remind_before = normRemindBefore(p.remindBefore);
    if (p.remindOff !== undefined) row.remind_off = !!p.remindOff;
    if (p.channel !== undefined) row.channel = CHANNELS.indexOf(p.channel) >= 0 ? p.channel : '';
    if (p.status !== undefined) row.status = p.status === 'stopped' ? 'stopped' : 'active';
    if (p.note !== undefined) {
      const v = norm(p.note).slice(0, 80);
      const red = checkRedline(v) || checkCardNo(v);
      if (red) return { data: null, error: red };
      row.note = v;
    }
    if (p.visibility !== undefined) {
      const v = p.visibility === 'family' ? 'family' : 'only_me';
      if (v !== 'only_me') {
        const fam = getFamilyContext();
        if (!fam || !fam.familyId) return { data: null, error: ERR.NO_FAMILY };
        row.family_id = Number(fam.familyId);
      }
      // 订阅不允许共享：即使传了 family 也收口
      if (row.bill_type === 'subscription') row.visibility = 'only_me';
      else row.visibility = v;
    }
    return safe(updateBillRow(id, row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToBill(affected[0], me), error: null };
    }));
  });
}

function removeBill(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const ts = Date.now();
    return safe(api().update(id, { deleted_at: ts, updated_at: nowIso() }).then(function (r) {
      if (r.error) {
        // 软删列缺失降级：回旧硬删（并清本机），保持删除可用
        if (rc.isMissingColError(r.error)) {
          return api().remove(id).then(function (r2) {
            if (r2.error) return { data: null, error: r2.error };
            const rm = Array.isArray(r2.data) ? r2.data : [];
            if (!rm.length) return { data: null, error: ERR.NOT_FOUND };
            clearLocal(id);
            return { data: { removed: rm.length, soft: false }, error: null };
          });
        }
        return { data: null, error: r.error };
      }
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      // 软删期间保留本机金额与尾号（Q3）：彻底删除 / 过期清理时才清
      return { data: { removed: affected.length, soft: true, deletedAt: ts }, error: null };
    }));
  });
}

/** 按 id 取原始行（不过滤软删）：回收站恢复 / 彻底删除校验用 */
function fetchBillRow(id) {
  return safe(api().list().then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const row = (r.data || []).filter(function (x) { return String(x.id) === String(id); })[0];
    return row ? { data: row, error: null } : { data: null, error: ERR.NOT_FOUND };
  }));
}

/** 回收站列表：30 天内软删记录，按 deleted_at 倒序 */
function listDeletedBills(opts) {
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
      return { data: rows.map(function (row) { return rowToBill(row, me); }), error: null };
    }));
  });
}

/** 恢复：校验过期 → 清 deleted_at；本机金额与尾号一直保留 */
function restoreBill(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchBillRow(id).then(function (r0) {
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

/** 彻底删除：仅软删行可彻底删；物理删云行 → 清本机金额 b:<id> 与尾号 */
function purgeBill(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchBillRow(id).then(function (r0) {
      if (r0.error) return { data: null, error: r0.error };
      if (me && String(r0.data.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
      if (!rc.isDeleted(r0.data)) return { data: null, error: ERR.NOT_FOUND };
      return safe(api().remove(id).then(function (r) {
        if (r.error) return { data: null, error: r.error };
        const removed = Array.isArray(r.data) ? r.data : [];
        if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
        clearLocal(id);
        return { data: { purged: removed.length }, error: null };
      }));
    });
  });
}

/** 过期清理：物理删 deleted_at < 30 天截止线的软删行，并清本机金额与尾号 */
function purgeExpiredBills() {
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
              clearLocal(row.id);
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
    list() { return listBills.apply(null, arguments); },
    create(payload) { return createBill(payload); },
    update(id, patch) { return updateBill(id, patch); },
    remove(id) { return removeBill(id); },
    get(id) { return getBill(id); },
    listDeleted() { return listDeletedBills.apply(null, arguments); },
    restore(id) { return restoreBill(id); },
    purge(id) { return purgeBill(id); },
    purgeExpired() { return purgeExpiredBills(); },
  };
}

module.exports = {
  createStore: createStore,
  listBills: listBills,
  createBill: createBill,
  updateBill: updateBill,
  removeBill: removeBill,
  getBill: getBill,
  listDeletedBills: listDeletedBills,
  restoreBill: restoreBill,
  purgeBill: purgeBill,
  purgeExpiredBills: purgeExpiredBills,
  // 枚举与文案
  BILL_TYPES: BILL_TYPES.slice(),
  BILL_TYPE_LABEL: BILL_TYPE_LABEL,
  PERIODS: PERIODS.slice(),
  PERIOD_LABEL: PERIOD_LABEL,
  CHANNELS: CHANNELS.slice(),
  CHANNEL_LABEL: CHANNEL_LABEL,
  STATUSES: STATUSES.slice(),
  // 本机
  localAmountOf: localAmountOf,
  setLocalAmount: setLocalAmount,
  localTailOf: localTailOf,
  setLocalTail: setLocalTail,
  clearLocal: clearLocal,
  tailKey: tailKey,
  readTails: readTails,
  writeTails: writeTails,
  amountTextOf: amountTextOf,
  // 纯函数
  parseTail: parseTail,
  isDateStr: isDateStr,
  dateOf: dateOf,
  nextPeriodDate: nextPeriodDate,
  normRemindBefore: normRemindBefore,
  checkRedline: checkRedline,
  checkCardNo: checkCardNo,
  _rowToBill: rowToBill,
  _billToRow: billToRow,
  _useBackend: _useBackend,
  _useSession: _useSession,
  KEY_TAIL_LIVE: KEY_TAIL_LIVE,
  KEY_TAIL_DEMO: KEY_TAIL_DEMO,
};
