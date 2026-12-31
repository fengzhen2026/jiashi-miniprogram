/**
 * utils/lottery-store.js — 家庭档案 · 摇号记录数据层（表 archive_lottery）
 *
 * 与 home-store 同口径：私密仅 owner 可读；共享家庭成员可读、仅 owner 可写（RLS 兜底）。
 * 提醒状态存在行上：remind_before = NULL 未开 / 0 当天 / N 提前N天；remind_off = 用户关提醒标记。
 * 派生待办（tasks kind='draw'）由 utils/archive-link.js 负责，本模块只管档案行。
 */
'use strict';

const { cloud } = require('./cloud');
const fkeys = require('./family-keys');

const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家庭档案' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '共享给家人需要先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写事项名和摇号日' },
  NOT_FOUND: { code: 'NOT_FOUND', message: '没有保存成功，这条记录可能已被删除或无权修改' },
};

const VISIBILITY = ['only_me', 'family'];
const STATUSES = ['pending', 'won', 'lost'];
const STATUS_LABEL = { pending: '待出结果', won: '已中签', lost: '未中签' };
const REDLINE = ['支付密码', '银行卡密码', '交易密码', '取款密码', '查询密码', 'cvv'];

function norm(v) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' '); }
function nowIso() { return new Date().toISOString(); }
function fail(msg) {
  return Promise.resolve({ data: null, error: { code: 'CLIENT_EXCEPTION', message: (msg && msg.message) || String(msg) } });
}
function safe(p) { return p.then(function (r) { return r; }).catch(function (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || String(e) } }; }); }

function getSession() {
  return cloud.auth.getSession().then(function (r) { return r && !r.error && r.data ? r.data : null; });
}
function requireSession() {
  return getSession().then(function (session) {
    return session ? { session: session, error: null } : { session: null, error: ERR.NO_SESSION };
  });
}
function getFamilyContext() { return fkeys.readCtx(); }

function checkRedline(text) {
  const v = norm(text).toLowerCase();
  if (!v) return null;
  for (let i = 0; i < REDLINE.length; i++) {
    if (v.indexOf(REDLINE[i]) >= 0) return { code: 'REDLINE', message: '密码 / 密钥类信息不支持记录' };
  }
  return null;
}

function normRemindBefore(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isFinite(n) || n < 0) return null;
  return Math.min(365, Math.round(n));
}

function rowToLottery(row, me) {
  const status = STATUSES.indexOf(row.status) >= 0 ? row.status : 'pending';
  return {
    id: row.id,
    title: row.title || '',
    code: row.code || '',
    drawDate: row.draw_date || '',
    status: status,
    statusLabel: STATUS_LABEL[status],
    note: row.note || '',
    belongTo: row.belong_to || '',
    visibility: (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me',
    remindBefore: (row.remind_before === null || row.remind_before === undefined) ? null : Number(row.remind_before),
    remindOff: !!row.remind_off,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id === undefined ? null : row.family_id,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}

function lotteryToRow(payload, ctx) {
  const title = norm(payload.title).slice(0, 60);
  if (!title) return { error: ERR.INVALID_PAYLOAD };
  const red = checkRedline(payload.note) || checkRedline(title);
  if (red) return { error: red };
  const visibility = payload.visibility === 'family' ? 'family' : 'only_me';
  const row = {
    title: title,
    code: norm(payload.code).slice(0, 40),
    draw_date: payload.drawDate || null,
    status: STATUSES.indexOf(payload.status) >= 0 ? payload.status : 'pending',
    note: norm(payload.note).slice(0, 200),
    belong_to: norm(payload.belongTo).slice(0, 64),
    visibility: visibility,
    remind_before: normRemindBefore(payload.remindBefore),
    remind_off: !!payload.remindOff,
    updated_at: nowIso(),
  };
  if (visibility !== 'only_me') {
    const fid = payload.familyId || (ctx.family && ctx.family.familyId) || null;
    if (!fid) return { error: ERR.NO_FAMILY };
    row.family_id = Number(fid);
    if (ctx.session && ctx.session.user && ctx.session.user.name) row.owner_name = ctx.session.user.name;
  }
  return { row: row };
}

function createStore() {
  return {
    list() {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('archive_lottery')
          .select('*')
          .order('created_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return { data: (r.data || []).map(function (row) { return rowToLottery(row, me); }), error: null };
          }));
      });
    },

    create(payload) {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        if (!payload || !norm(payload.title)) return { data: null, error: ERR.INVALID_PAYLOAD };
        const built = lotteryToRow(payload, { session: ctx.session, family: getFamilyContext() });
        if (built.error) return { data: null, error: built.error };
        return safe(cloud.database.from('archive_lottery').insert(built.row).select().then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const created = Array.isArray(r.data) ? r.data[0] : null;
          if (!created) return { data: null, error: ERR.NOT_FOUND };
          return { data: rowToLottery(created, ctx.session.user.id), error: null };
        }));
      });
    },

    update(id, patch) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const p = patch || {};
        const row = { updated_at: nowIso() };
        if (p.title !== undefined) {
          const t = norm(p.title).slice(0, 60);
          if (!t) return { data: null, error: ERR.INVALID_PAYLOAD };
          row.title = t;
        }
        if (p.code !== undefined) row.code = norm(p.code).slice(0, 40);
        if (p.drawDate !== undefined) row.draw_date = p.drawDate || null;
        if (p.status !== undefined) row.status = STATUSES.indexOf(p.status) >= 0 ? p.status : 'pending';
        if (p.note !== undefined) {
          const red = checkRedline(p.note);
          if (red) return { data: null, error: red };
          row.note = norm(p.note).slice(0, 200);
        }
        if (p.belongTo !== undefined) row.belong_to = norm(p.belongTo).slice(0, 64);
        if (p.remindBefore !== undefined) row.remind_before = normRemindBefore(p.remindBefore);
        if (p.remindOff !== undefined) row.remind_off = !!p.remindOff;
        if (p.visibility !== undefined) {
          const v = p.visibility === 'family' ? 'family' : 'only_me';
          row.visibility = v;
          if (v !== 'only_me') {
            const fam = getFamilyContext();
            if (!fam || !fam.familyId) return { data: null, error: ERR.NO_FAMILY };
            row.family_id = Number(fam.familyId);
            // 可见范围降到私有后，提醒对象只能是 owner（本表无 remind_to 列，恒为 owner）
          }
        }
        return safe(cloud.database.from('archive_lottery').update(row).eq('id', Number(id)).select().then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const affected = Array.isArray(r.data) ? r.data : [];
          if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
          return { data: rowToLottery(affected[0], ctx.session.user.id), error: null };
        }));
      });
    },

    remove(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('archive_lottery').delete().eq('id', Number(id)).select().then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const removed = Array.isArray(r.data) ? r.data : [];
          if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
          return { data: { removed: removed.length }, error: null };
        }));
      });
    },
  };
}

module.exports = {
  createStore: createStore,
  VISIBILITY: VISIBILITY.slice(),
  STATUSES: STATUSES.slice(),
  STATUS_LABEL: STATUS_LABEL,
  normRemindBefore: normRemindBefore,
  _rowToLottery: rowToLottery,
  _lotteryToRow: lotteryToRow,
};
