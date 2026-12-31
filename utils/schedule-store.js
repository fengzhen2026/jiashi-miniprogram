/**
 * utils/schedule-store.js — 家庭档案 P2-③ · 课程表数据层（表 archive_schedule）
 *
 * 口径：
 *   1) 一行 = 一个孩子的某一节课（孩子 / 学期 / 星期 / 节次 / 课程 / 教室 / 老师 / 上课时间）；
 *   2) 本表不存金额、尾号、密码类信息；文案含密码 / 密钥词整条拒收（红线校验）；
 *   3) 默认家人可见（课表全家看），无家庭上下文时降为 only_me；仅记录人可编辑 / 删除；
 *   4) 回收站与其它档案表同口径：deleted_at > 0 为软删；remove 写 deleted_at（缺列降级硬删）；
 *      list 过滤已删行；listDeleted / restore / purge / purgeExpired 供回收站聚合层调用；
 *   5) 派生待办（tasks kind='course'，课前提醒）由 utils/archive-link.js 负责，本模块只管课表行。
 * 权限：仅记录人（owner_id === meId）可编辑 / 删除；家人记录只读（canEdit=false）。
 */
'use strict';

const { cloud } = require('./cloud');
const fkeys = require('./family-keys');
const rc = require('./recycle-util');

const MODE_KEY = 'jiashi_mode_v1';
const WEEKDAY_LABEL = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7].map(function (v) { return { v: v, label: WEEKDAY_LABEL[v] }; });
const PERIOD_MIN = 1;
const PERIOD_MAX = 12;
const REMIND_MAX = 30;

const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家庭档案' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '共享给家人需要先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写孩子和课程名称' },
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

function pad2(n) { return (n < 10 ? '0' : '') + n; }

/** 上课时间：留空允许；HH:MM（00:00~23:59） */
function parseClock(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return { ok: true, value: '', h: 8, m: 0, message: '' };
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return { ok: false, value: '', h: 8, m: 0, message: '上课时间格式为 HH:MM' };
  const h = Number(m[1]), mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return { ok: false, value: '', h: 8, m: 0, message: '上课时间格式为 HH:MM' };
  return { ok: true, value: pad2(h) + ':' + pad2(mi), h: h, m: mi, message: '' };
}
function normalizeClock(input) {
  const p = parseClock(input);
  return p.ok ? p.value : '';
}

/** 星期：1=周一 … 7=周日；非法返回 0 */
function normWeekday(v) {
  const n = Number(v);
  return (n >= 1 && n <= 7) ? Math.round(n) : 0;
}
function weekdayLabel(n) { return WEEKDAY_LABEL[normWeekday(n)] || ''; }
function normPeriod(v) {
  const n = Number(v);
  if (!isFinite(n) || n < 1) return 0;
  return Math.min(PERIOD_MAX, Math.round(n));
}
function periodLabel(n) { const p = normPeriod(n); return p ? ('第' + p + '节') : ''; }

/** 提醒提前量：null=不提醒；合法 0~30 天，非法回落 1 天 */
function normRemindBefore(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isFinite(n) || n < 0) return 1;
  return Math.min(REMIND_MAX, Math.round(n));
}

/**
 * 下一节该课的时间戳（毫秒）：按星期 + 上课时间，取严格大于 now 的最近一次；
 * 时间留空按 08:00；星期非法返回 0。用于初始派生与完成后的下一周滚动。
 */
function nextClassTs(weekday, startTime, now) {
  const wd = normWeekday(weekday);
  if (!wd) return 0;
  const c = parseClock(startTime);
  const h = c.ok ? c.h : 8;
  const mi = c.ok ? c.m : 0;
  const base = new Date(now || Date.now());
  const y = base.getFullYear(), mo = base.getMonth(), d = base.getDate();
  for (let add = 0; add <= 7; add++) {
    const cand = new Date(y, mo, d + add, h, mi, 0, 0);
    const jwd = cand.getDay() === 0 ? 7 : cand.getDay();
    if (jwd !== wd) continue;
    if (cand.getTime() > base.getTime()) return cand.getTime();
  }
  return 0;
}

// ============ 行映射 ============

function rowToCourse(row, me) {
  const wd = normWeekday(row.weekday) || 1;
  const per = normPeriod(row.period) || 1;
  const rb = (row.remind_before === null || row.remind_before === undefined) ? null : Number(row.remind_before);
  return {
    id: row.id,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id === undefined ? null : row.family_id,
    visibility: (row.visibility && row.visibility !== 'only_me') ? 'family' : 'only_me',
    childId: row.child_id || '',
    childName: row.child_name || '',
    term: row.term || '',
    weekday: wd,
    weekdayLabel: weekdayLabel(wd),
    period: per,
    periodLabel: periodLabel(per),
    subject: row.subject || '',
    room: row.room || '',
    teacher: row.teacher || '',
    startTime: normalizeClock(row.start_time),
    remindBefore: rb,
    remindOff: !!row.remind_off || rb === null,
    note: row.note || '',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    deletedAt: Number(row.deleted_at) || 0,
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}

function courseToRow(payload, ctx) {
  const p = payload || {};
  const childName = norm(p.childName).slice(0, 20);
  const childId = norm(p.childId).slice(0, 64);
  const subject = norm(p.subject).slice(0, 20);
  if (!childName || !subject) return { error: ERR.INVALID_PAYLOAD };
  const wd = normWeekday(p.weekday);
  if (!wd) return { error: { code: 'INVALID_PAYLOAD', message: '请选择星期几' } };
  const per = normPeriod(p.period);
  if (!per) return { error: { code: 'INVALID_PAYLOAD', message: '请选择第几节' } };
  const clock = parseClock(p.startTime);
  if (!clock.ok) return { error: { code: 'INVALID_PAYLOAD', message: clock.message } };
  const term = norm(p.term).slice(0, 24);
  const room = norm(p.room).slice(0, 20);
  const teacher = norm(p.teacher).slice(0, 20);
  const note = norm(p.note).slice(0, 80);
  const fields = [childName, subject, term, room, teacher, note];
  for (let i = 0; i < fields.length; i++) {
    const red = checkRedline(fields[i]);
    if (red) return { error: red };
  }

  const session = ctx && ctx.session;
  const fam = ctx && ctx.family;
  const familyId = p.familyId || (fam && fam.familyId) || null;
  let visibility = 'only_me';
  if (p.visibility !== 'only_me' && familyId) visibility = 'family';

  const rb = p.remindOff ? null : normRemindBefore(p.remindBefore);
  const row = {
    child_id: childId,
    child_name: childName,
    term: term,
    weekday: wd,
    period: per,
    subject: subject,
    room: room,
    teacher: teacher,
    start_time: clock.value,
    remind_before: rb,
    remind_off: !!p.remindOff || rb === null,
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
  insert: function (row) { return cloud.database.from('archive_schedule').insert(row).select(); },
  update: function (id, row) { return cloud.database.from('archive_schedule').update(row).eq('id', Number(id)).select(); },
  remove: function (id) { return cloud.database.from('archive_schedule').delete().eq('id', Number(id)).select(); },
  list: function () { return cloud.database.from('archive_schedule').select('*').order('created_at', { ascending: false }); },
};
let backend = null;
function api() { return backend || API; }

// 云库尚未执行迁移脚本时（列不存在）降级：缺哪列去哪个字段重试，不阻断保存。
// child_id（migrate_schedule_child_id.sql）。与 home-store 的 HOME_OPTIONAL_COLS 同一套模式。
const SCHEDULE_OPTIONAL_COLS = ['child_id'];
function missingScheduleCol(err, row) {
  if (!err || !row) return '';
  const msg = String(err.message || err.msg || err.details || err.hint || err || '');
  if (!/column|字段|列|schema|does not exist|不存在|PGRST204/i.test(msg)) return '';
  for (let i = 0; i < SCHEDULE_OPTIONAL_COLS.length; i++) {
    const c = SCHEDULE_OPTIONAL_COLS[i];
    if (Object.prototype.hasOwnProperty.call(row, c) && new RegExp(c.replace('_', '[_ ]?'), 'i').test(msg)) return c;
  }
  return '';
}
function insertCourseRow(row, guard) {
  const g = guard === undefined ? 5 : guard;
  return api().insert(row).then(function (r) {
    if (r && r.error && g > 0) {
      const col = missingScheduleCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return insertCourseRow(row2, g - 1);
      }
    }
    return r;
  });
}
function updateCourseRow(id, row, guard) {
  const g = guard === undefined ? 5 : guard;
  return api().update(id, row).then(function (r) {
    if (r && r.error && g > 0) {
      const col = missingScheduleCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return updateCourseRow(id, row2, g - 1);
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

function listCourses(opts) {
  const o = opts || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      let rows = (r.data || []).filter(function (row) { return !rc.isDeleted(row); }).map(function (row) { return rowToCourse(row, me); });
      const fid = (o.familyId === undefined || o.familyId === null || o.familyId === '') ? '' : String(o.familyId);
      rows = rows.filter(function (c) {
        if (c.ownerId !== String(me) && c.visibility === 'only_me') return false;
        if (fid) return String(c.familyId || '') === fid || (c.visibility === 'only_me' && !c.familyId);
        return c.ownerId === String(me) && !c.familyId;
      });
      if (o.childName) rows = rows.filter(function (c) { return c.childName === o.childName; });
      if (o.term) rows = rows.filter(function (c) { return c.term === o.term; });
      rows.sort(function (a, b) {
        if (a.weekday !== b.weekday) return a.weekday - b.weekday;
        if (a.period !== b.period) return a.period - b.period;
        return String(a.id).localeCompare(String(b.id));
      });
      return { data: rows, error: null };
    }));
  });
}

/** 按 id 取单条（不做家庭列表过滤：派生联动 / 完成回调需要能取到共享行；已删行不返回） */
function getCourse(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return safe(api().list().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const row = (r.data || []).filter(function (x) { return String(x.id) === String(id); })[0];
      if (!row || rc.isDeleted(row)) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToCourse(row, me), error: null };
    }));
  });
}

function createCourse(payload) {
  const p = payload || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const built = courseToRow(p, { session: ctx.session, family: getFamilyContext() });
    if (built.error) return { data: null, error: built.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    return safe(insertCourseRow(built.row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const created = Array.isArray(r.data) ? r.data[0] : null;
      if (!created) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToCourse(created, me), error: null };
    }));
  });
}

function updateCourse(id, patch) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  const p = patch || {};
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session.user ? ctx.session.user.id : '';
    const row = { updated_at: nowIso() };
    if (p.childId !== undefined) {
      row.child_id = norm(p.childId).slice(0, 64);
    }
    if (p.childName !== undefined) {
      const v = norm(p.childName).slice(0, 20);
      if (!v) return { data: null, error: ERR.INVALID_PAYLOAD };
      const red = checkRedline(v);
      if (red) return { data: null, error: red };
      row.child_name = v;
    }
    if (p.subject !== undefined) {
      const v = norm(p.subject).slice(0, 20);
      if (!v) return { data: null, error: ERR.INVALID_PAYLOAD };
      const red = checkRedline(v);
      if (red) return { data: null, error: red };
      row.subject = v;
    }
    if (p.term !== undefined) {
      const v = norm(p.term).slice(0, 24);
      const red = checkRedline(v);
      if (red) return { data: null, error: red };
      row.term = v;
    }
    if (p.weekday !== undefined) {
      const wd = normWeekday(p.weekday);
      if (!wd) return { data: null, error: { code: 'INVALID_PAYLOAD', message: '请选择星期几' } };
      row.weekday = wd;
    }
    if (p.period !== undefined) {
      const per = normPeriod(p.period);
      if (!per) return { data: null, error: { code: 'INVALID_PAYLOAD', message: '请选择第几节' } };
      row.period = per;
    }
    if (p.room !== undefined) {
      const v = norm(p.room).slice(0, 20);
      const red = checkRedline(v);
      if (red) return { data: null, error: red };
      row.room = v;
    }
    if (p.teacher !== undefined) {
      const v = norm(p.teacher).slice(0, 20);
      const red = checkRedline(v);
      if (red) return { data: null, error: red };
      row.teacher = v;
    }
    if (p.startTime !== undefined) {
      const c = parseClock(p.startTime);
      if (!c.ok) return { data: null, error: { code: 'INVALID_PAYLOAD', message: c.message } };
      row.start_time = c.value;
    }
    if (p.remindBefore !== undefined || p.remindOff !== undefined) {
      const rb = p.remindOff ? null : normRemindBefore(p.remindBefore);
      row.remind_before = rb;
      row.remind_off = !!p.remindOff || rb === null;
    }
    if (p.note !== undefined) {
      const v = norm(p.note).slice(0, 80);
      const red = checkRedline(v);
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
      row.visibility = v;
    }
    return safe(updateCourseRow(id, row).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      return { data: rowToCourse(affected[0], me), error: null };
    }));
  });
}

function removeCourse(id) {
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
            return { data: { removed: rm.length, soft: false }, error: null };
          });
        }
        return { data: null, error: r.error };
      }
      const affected = Array.isArray(r.data) ? r.data : [];
      if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
      return { data: { removed: affected.length, soft: true, deletedAt: ts }, error: null };
    }));
  });
}

/** 按 id 取原始行（不过滤软删）：回收站恢复 / 彻底删除校验用 */
function fetchCourseRow(id) {
  return safe(api().list().then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const row = (r.data || []).filter(function (x) { return String(x.id) === String(id); })[0];
    return row ? { data: row, error: null } : { data: null, error: ERR.NOT_FOUND };
  }));
}

/** 回收站列表：30 天内软删记录，按 deleted_at 倒序 */
function listDeletedCourses(opts) {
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
      return { data: rows.map(function (row) { return rowToCourse(row, me); }), error: null };
    }));
  });
}

/** 恢复：校验过期 → 清 deleted_at；记录人校验（非 owner → FORBIDDEN） */
function restoreCourse(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchCourseRow(id).then(function (r0) {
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

/** 彻底删除：仅软删行可彻底删；物理删云行 */
function purgeCourse(id) {
  if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireSession().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
    return fetchCourseRow(id).then(function (r0) {
      if (r0.error) return { data: null, error: r0.error };
      if (me && String(r0.data.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
      if (!rc.isDeleted(r0.data)) return { data: null, error: ERR.NOT_FOUND };
      return safe(api().remove(id).then(function (r) {
        if (r.error) return { data: null, error: r.error };
        const removed = Array.isArray(r.data) ? r.data : [];
        if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
        return { data: { purged: removed.length }, error: null };
      }));
    });
  });
}

/** 过期清理：物理删 deleted_at < 30 天截止线的本人软删行 */
function purgeExpiredCourses() {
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
            if (!rr.error && Array.isArray(rr.data)) purged += rr.data.length;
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
    list() { return listCourses.apply(null, arguments); },
    create(payload) { return createCourse(payload); },
    update(id, patch) { return updateCourse(id, patch); },
    remove(id) { return removeCourse(id); },
    get(id) { return getCourse(id); },
    listDeleted() { return listDeletedCourses.apply(null, arguments); },
    restore(id) { return restoreCourse(id); },
    purge(id) { return purgeCourse(id); },
    purgeExpired() { return purgeExpiredCourses(); },
  };
}

module.exports = {
  createStore: createStore,
  listCourses: listCourses,
  createCourse: createCourse,
  updateCourse: updateCourse,
  removeCourse: removeCourse,
  getCourse: getCourse,
  listDeletedCourses: listDeletedCourses,
  restoreCourse: restoreCourse,
  purgeCourse: purgeCourse,
  purgeExpiredCourses: purgeExpiredCourses,
  // 枚举与文案
  WEEKDAYS: WEEKDAYS,
  WEEKDAY_LABEL: WEEKDAY_LABEL,
  PERIOD_MIN: PERIOD_MIN,
  PERIOD_MAX: PERIOD_MAX,
  // 纯函数
  parseClock: parseClock,
  normalizeClock: normalizeClock,
  normWeekday: normWeekday,
  weekdayLabel: weekdayLabel,
  normPeriod: normPeriod,
  periodLabel: periodLabel,
  normRemindBefore: normRemindBefore,
  nextClassTs: nextClassTs,
  checkRedline: checkRedline,
  _rowToCourse: rowToCourse,
  _courseToRow: courseToRow,
  _useBackend: _useBackend,
  _useSession: _useSession,
};
