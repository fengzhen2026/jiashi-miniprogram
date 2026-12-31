// 家序 · 家庭档案 P2-③ 课程表 定向测试（纯本地，不触网）
// 覆盖：T1 纯函数（时间/星期/节次/提醒量） T2 校验（红线/可见性/提醒） T3 云端 CRUD + 软删/回收站
//      T4 派生待办 kind=course（课前提醒/改期替换/完成滚动下一周/删待办关提醒） T5 回收站聚合接入点
//      T6 页面纯函数与接入（档案卡 7 张 / app.json / detail 回调 / 文案） T7 迁移 SQL 口径
// 运行：node _test_archive_schedule.js

const mem = { jiashi_family_ctx_v1: { familyId: 42, meId: 'me1', meName: '爸爸' } };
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

const fs = require('fs');
const path = require('path');
const schedule = require('./utils/schedule-store');
const link = require('./utils/archive-link');

const NOW = new Date(2026, 11, 31, 12, 0, 0).getTime(); // 2026-12-31 周四 12:00

function makeBackend(opts) {
  const rows = [];
  let seq = 1;
  const o = opts || {};
  return {
    _rows: rows,
    insert(row) {
      if (o.missingDeletedCol) return Promise.resolve({ data: null, error: { message: 'column "deleted_at" of relation "archive_schedule" does not exist' } });
      const r = Object.assign({}, row, { id: seq++, owner_id: row.owner_id || o.ownerId || 'me1', created_at: new Date().toISOString() });
      rows.push(r);
      return Promise.resolve({ data: [r], error: null });
    },
    update(id, row) {
      if (o.missingDeletedCol) return Promise.resolve({ data: null, error: { message: 'column "deleted_at" does not exist' } });
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      rows[i] = Object.assign({}, rows[i], row);
      return Promise.resolve({ data: [rows[i]], error: null });
    },
    remove(id) {
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      const out = rows.splice(i, 1);
      return Promise.resolve({ data: out, error: null });
    },
    list() { return Promise.resolve({ data: rows.slice(), error: null }); },
  };
}

function makeStore() {
  let seq = 100;
  let rows = [];
  let deletedRows = [];
  return {
    rows: function () { return rows; },
    deleted: function () { return deletedRows; },
    list: function () { return Promise.resolve({ data: rows.filter(function (x) { return !x.deletedAt; }).slice(), error: null }); },
    listDeleted: function () { return Promise.resolve({ data: deletedRows.slice(), error: null }); },
    create: function (p) { const t = Object.assign({}, p, { id: String(++seq) }); rows.push(t); return Promise.resolve({ data: t, error: null }); },
    update: function (id, patch) {
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i >= 0) {
        rows[i] = Object.assign({}, rows[i], patch);
        return Promise.resolve({ data: rows[i], error: null });
      }
      const j = deletedRows.findIndex(function (x) { return String(x.id) === String(id); });
      if (j >= 0) {
        deletedRows[j] = Object.assign({}, deletedRows[j], patch);
        return Promise.resolve({ data: deletedRows[j], error: null });
      }
      return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } });
    },
    remove: function (id) {
      let hit = null;
      rows = rows.filter(function (x) {
        if (String(x.id) !== String(id)) return true;
        hit = Object.assign({}, x, { deletedAt: Date.now() });
        deletedRows.push(hit);
        return false;
      });
      return Promise.resolve({ data: { removed: hit ? 1 : 0, task: hit }, error: null });
    },
    restore: function (id) {
      const i = deletedRows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } });
      const t = deletedRows.splice(i, 1)[0];
      t.deletedAt = 0;
      rows.push(t);
      return Promise.resolve({ data: { restored: 1 }, error: null });
    },
  };
}
function activeOf(store, kind) {
  return store.rows().filter(function (t) { return t.kind === kind && !link.isClosedTask(t); });
}

(async function main() {
  // ---------- T1 纯函数 ----------
  ok(schedule.parseClock('8:05').ok && schedule.parseClock('8:05').value === '08:05', 'T1a 时间 8:05 规范成 08:05');
  ok(schedule.parseClock('').ok && schedule.parseClock('').value === '', 'T1b 上课时间留空允许');
  ok(!schedule.parseClock('24:00').ok && !schedule.parseClock('9:5').ok && !schedule.parseClock('abc').ok, 'T1c 时间非法 → 拒绝');
  ok(schedule.normWeekday(1) === 1 && schedule.normWeekday(7) === 7 && schedule.normWeekday(0) === 0 && schedule.normWeekday(8) === 0, 'T1d 星期范围 1~7');
  ok(schedule.weekdayLabel(1) === '周一' && schedule.weekdayLabel(7) === '周日', 'T1e 星期文案');
  ok(schedule.normPeriod(1) === 1 && schedule.normPeriod(12) === 12 && schedule.normPeriod(0) === 0 && schedule.normPeriod(20) === 12, 'T1f 节次范围 1~12');
  ok(schedule.periodLabel(3) === '第3节', 'T1g 节次文案');
  ok(schedule.normRemindBefore(null) === null && schedule.normRemindBefore('') === null && schedule.normRemindBefore(2) === 2 && schedule.normRemindBefore(99) === 30 && schedule.normRemindBefore(-1) === 1, 'T1h 提醒提前量：null=不提醒，范围 0~30');

  // nextClassTs：NOW=2026-12-31 周四 12:00
  const tSameDay = schedule.nextClassTs(4, '18:00', NOW);
  ok(tSameDay === new Date(2026, 11, 31, 18, 0, 0).getTime(), 'T1i 周四 18:00 未到 → 今天');
  const tNextWeek = schedule.nextClassTs(4, '08:00', NOW);
  ok(tNextWeek === new Date(2027, 0, 7, 8, 0, 0).getTime(), 'T1j 周四 08:00 已过 → 下周四');
  const tFri = schedule.nextClassTs(5, '', NOW);
  ok(tFri === new Date(2027, 0, 1, 8, 0, 0).getTime(), 'T1k 周五无时间按 08:00 → 明天');
  ok(schedule.nextClassTs(0, '08:00', NOW) === 0, 'T1l 星期非法 → 0');

  // ---------- T2 校验 ----------
  const ctx = { session: { user: { id: 'me1', name: '爸爸' } }, family: { familyId: 42 } };
  ok(schedule._courseToRow({ weekday: 1, period: 1, subject: '语文' }, ctx).error.code === 'INVALID_PAYLOAD', 'T2a 缺孩子 → 拒收');
  ok(schedule._courseToRow({ childName: '女儿', weekday: 1, period: 1 }, ctx).error.code === 'INVALID_PAYLOAD', 'T2b 缺课程 → 拒收');
  ok(schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 9, period: 1 }, ctx).error.code === 'INVALID_PAYLOAD', 'T2c 星期非法 → 拒收');
  ok(schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 1, period: 0 }, ctx).error.code === 'INVALID_PAYLOAD', 'T2d 节次 0 → 拒收');
  ok(schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 1, period: 1, startTime: '25:00' }, ctx).error.code === 'INVALID_PAYLOAD', 'T2e 时间非法 → 拒收');
  ok(schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 1, period: 1, note: '支付密码123' }, ctx).error.code === 'REDLINE', 'T2f 红线词 → 拒收');
  const b1 = schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 1, period: 1, startTime: '8:05', remindBefore: 1 }, ctx);
  ok(!b1.error && b1.row.visibility === 'family' && b1.row.family_id === 42 && b1.row.start_time === '08:05'
    && b1.row.remind_before === 1 && b1.row.remind_off === false, 'T2g 默认家人可见 + 时间规范化 + 提醒量落库', b1.row);
  const b2 = schedule._courseToRow({ childName: '女儿', subject: '语文', weekday: 1, period: 1, visibility: 'only_me', remindOff: true }, { session: { user: { id: 'me1' } }, family: null });
  ok(!b2.error && b2.row.visibility === 'only_me' && !b2.row.family_id && b2.row.remind_before === null && b2.row.remind_off === true, 'T2h 仅自己 + 无家庭上下文降级 + 关提醒', b2.row);

  // ---------- T3 云端 CRUD / 软删 / 回收站 ----------
  const be = makeBackend();
  schedule._useBackend(be);
  schedule._useSession({ user: { id: 'me1', name: '爸爸' } });

  const c1 = await schedule.createCourse({ childName: '女儿', term: '2026 秋季学期', weekday: 1, period: 1, subject: '语文', room: '101', startTime: '08:00', remindBefore: 1, visibility: 'family' });
  ok(!c1.error && c1.data.id && c1.data.weekdayLabel === '周一' && c1.data.periodLabel === '第1节' && c1.data.canEdit === true, 'T3a 新增课程', c1);
  const c2 = await schedule.createCourse({ childName: '儿子', weekday: 2, period: 3, subject: '数学', room: '203', remindOff: true, visibility: 'only_me' });
  ok(!c2.error && c2.data.remindBefore === null && c2.data.remindOff === true, 'T3b 新增第二节课（关提醒）', c2.data);

  const l1 = await schedule.listCourses({ familyId: 42 });
  ok(!l1.error && l1.data.length === 2 && l1.data[0].subject === '语文', 'T3c 列表按星期+节次排序', l1.data && l1.data.map(function (x) { return x.subject; }));

  const u1 = await schedule.updateCourse(c1.data.id, { subject: '语文阅读', period: 2, remindBefore: 0 });
  ok(!u1.error && u1.data.subject === '语文阅读' && u1.data.period === 2 && u1.data.remindBefore === 0, 'T3d 更新课程', u1.data);
  const uBad = await schedule.updateCourse(c1.data.id, { subject: '   ' });
  ok(!!uBad.error && uBad.error.code === 'INVALID_PAYLOAD', 'T3e 更新空课程名 → 拒收');

  const g1 = await schedule.getCourse(c1.data.id);
  ok(!g1.error && g1.data.id === c1.data.id, 'T3f getCourse 取单条');
  ok((await schedule.getCourse(999)).error.code === 'NOT_FOUND', 'T3g 不存在 → NOT_FOUND');

  const r1 = await schedule.removeCourse(c1.data.id);
  ok(!r1.error && r1.data.soft === true && Number(be._rows.find(function (x) { return x.id === c1.data.id; }).deleted_at) > 0, 'T3h 软删：写 deleted_at 保留行', r1.data);
  const l2 = await schedule.listCourses({ familyId: 42 });
  ok(l2.data.length === 1 && !l2.data.some(function (x) { return x.id === c1.data.id; }), 'T3i list 过滤已删行');
  ok((await schedule.getCourse(c1.data.id)).error.code === 'NOT_FOUND', 'T3j 已删课程 getCourse 不返回（完成回调不处理）');
  const ld = await schedule.listDeletedCourses({ familyId: 42 });
  ok(ld.data.length === 1 && ld.data[0].subject === '语文阅读' && ld.data[0].deletedAt > 0, 'T3k 回收站列表含软删课程', ld.data);

  // 恢复：非记录人 → FORBIDDEN；超 30 天 → EXPIRED；正常 → deleted_at=0
  const other = await schedule.createCourse({ childName: '女儿', weekday: 3, period: 1, subject: '英语', visibility: 'only_me' });
  be._rows.find(function (x) { return x.id === other.data.id; }).owner_id = 'u2';
  be._rows.find(function (x) { return x.id === other.data.id; }).deleted_at = Date.now() - 1000;
  const rOther = await schedule.restoreCourse(other.data.id);
  ok(!!rOther.error && rOther.error.code === 'FORBIDDEN', 'T3l 非记录人恢复 → FORBIDDEN', rOther.error);
  be._rows.find(function (x) { return x.id === c1.data.id; }).deleted_at = Date.now() - 31 * 86400000;
  const rExp = await schedule.restoreCourse(c1.data.id);
  ok(!!rExp.error && rExp.error.code === 'RECYCLE_EXPIRED', 'T3m 超 30 天恢复 → RECYCLE_EXPIRED', rExp.error);
  be._rows.find(function (x) { return x.id === c1.data.id; }).deleted_at = Date.now() - 1000;
  const rOk = await schedule.restoreCourse(c1.data.id);
  ok(!rOk.error && Number(be._rows.find(function (x) { return x.id === c1.data.id; }).deleted_at) === 0, 'T3n 恢复课程：清 deleted_at', rOk);

  // 彻底删除：未软删不可删；软删后物理删
  ok((await schedule.purgeCourse(c1.data.id)).error.code === 'NOT_FOUND', 'T3o 未软删课程不可彻底删除');
  await schedule.removeCourse(c1.data.id);
  const pg = await schedule.purgeCourse(c1.data.id);
  ok(!pg.error && pg.data.purged === 1 && !be._rows.some(function (x) { return x.id === c1.data.id; }), 'T3p 彻底删除课程：物理删行', pg);

  // 过期清理只清本人软删行
  be._rows.push({ id: 901, owner_id: 'me1', family_id: 42, visibility: 'family', child_name: '女儿', weekday: 1, period: 1, subject: '过期', deleted_at: Date.now() - 31 * 86400000 });
  be._rows.push({ id: 902, owner_id: 'u2', family_id: 42, visibility: 'family', child_name: '女儿', weekday: 1, period: 1, subject: '他人过期', deleted_at: Date.now() - 31 * 86400000 });
  const pe = await schedule.purgeExpiredCourses();
  ok(!pe.error && pe.data.purged === 1 && !be._rows.some(function (x) { return x.id === 901; }) && be._rows.some(function (x) { return x.id === 902; }), 'T3q purgeExpired 只清本人过期软删行', pe.data);

  // 软删列缺失降级旧硬删
  const beOld = makeBackend({ missingDeletedCol: true });
  beOld._rows.push({ id: 903, owner_id: 'me1', family_id: 42, visibility: 'family', child_name: '女儿', weekday: 1, period: 1, subject: '旧库', deleted_at: 0 });
  schedule._useBackend(beOld);
  const rOld = await schedule.removeCourse(903);
  ok(!rOld.error && rOld.data.soft === false && !beOld._rows.some(function (x) { return x.id === 903; }), 'T3r 软删列缺失降级旧硬删', rOld.data);

  // ---------- T4 派生待办 kind=course ----------
  const course = { id: 7, childName: '女儿', subject: '语文', weekday: 4, period: 1, startTime: '08:00', room: '101', visibility: 'family', remindBefore: 1, remindOff: false };
  ok(link.courseDesired(course) === true, 'T4a 开提醒 → 派生');
  ok(link.courseDesired(Object.assign({}, course, { remindBefore: null })) === false && link.courseDesired(Object.assign({}, course, { remindOff: true })) === false, 'T4b 未开提醒 / 已关提醒 → 不派生');
  ok(link.courseDesired(Object.assign({}, course, { weekday: 0 })) === false, 'T4c 星期非法 → 不派生');
  ok(link.courseTitleOf(course) === '女儿 语文 上课' && link.KIND_LABEL.course === '上课', 'T4d 待办标题与 kind 文案');
  ok(link.SOURCE_TABLES.course === 'archive_schedule' && link.SOURCE_KINDS.indexOf('course') >= 0, 'T4e 来源表与 SOURCE_KINDS 注册');
  ok(link.isArchiveTask({ kind: 'course', sourceId: '7' }) === true && link.archiveTagOf({ kind: 'course', sourceId: '7' }) === '档案', 'T4f 跟进页显示档案来源标');

  const st = makeStore();
  let sr = await link.syncCourseTask(st, course, { meId: 'me1', meName: '爸爸', now: NOW });
  ok(!sr.error && sr.data.action === 'created' && activeOf(st, 'course').length === 1, 'T4g 开提醒 → 创建 1 条待办', sr.data);
  const t1 = activeOf(st, 'course')[0];
  ok(t1.kind === 'course' && t1.sourceId === '7' && t1.sourceSeq === 1 && t1.dueAt === new Date(2027, 0, 7, 8, 0, 0).getTime()
    && t1.meta.sourceType === 'course' && t1.meta.weekday === 4 && t1.meta.period === 1 && t1.meta.room === '101'
    && t1.note === '来自家庭档案 · 课程表' && t1.remind && t1.remind.rules && t1.remind.rules.length === 1 && t1.remind.rules[0].offsetMinutes === -1440,
    'T4h 待办载荷：时间/来源/meta/提前 1 天', t1);
  sr = await link.syncCourseTask(st, course, { meId: 'me1', meName: '爸爸', now: NOW });
  ok(sr.data.action === 'noop' && activeOf(st, 'course').length === 1, 'T4i 重复同步幂等（INV-2 仅 1 条活跃）');

  // 改到周五 → 旧条 replaced 移除 + 新条 seq+1
  const moved = Object.assign({}, course, { weekday: 5 });
  sr = await link.syncCourseTask(st, moved, { meId: 'me1', meName: '爸爸', now: NOW });
  const act2 = activeOf(st, 'course');
  ok(sr.data.action === 'replaced' && act2.length === 1 && act2[0].sourceSeq === 2 && act2[0].dueAt === new Date(2027, 0, 1, 8, 0, 0).getTime(), 'T4j 改期 → 旧条作废 + 新条 seq+1', sr.data);
  const closedOld = st.deleted().filter(function (x) { return x.kind === 'course' && x.sourceId === '7'; })[0];
  ok(closedOld && closedOld.meta && closedOld.meta.reason === 'replaced', 'T4k 改期旧条写 reason=replaced', closedOld && closedOld.meta);

  // 关提醒 → 关闭活跃条（reason=closed）
  sr = await link.syncCourseTask(st, Object.assign({}, moved, { remindOff: true }), { meId: 'me1', now: NOW });
  ok(sr.data.action === 'closed' && activeOf(st, 'course').length === 0, 'T4l 关提醒 → 删除活跃待办', sr.data);
  const closedByOff = st.deleted().slice(-1)[0];
  ok(closedByOff && closedByOff.meta && closedByOff.meta.reason === 'closed', 'T4m 关提醒旧条写 reason=closed');

  // 完成待办 → 滚动到下一周同一节课
  const st2 = makeStore();
  await link.syncCourseTask(st2, course, { meId: 'me1', meName: '爸爸', now: NOW });
  const first = activeOf(st2, 'course')[0];
  await st2.update(first.id, { state: 'done' });
  const doneRes = await link.onCourseTaskDone(Object.assign({}, first, { state: 'done' }),
    { taskStore: st2, meId: 'me1', meName: '爸爸', now: new Date(2027, 0, 6, 9, 0, 0).getTime(), getCourse: function () { return Promise.resolve({ data: course, error: null }); } });
  const act3 = activeOf(st2, 'course');
  ok(!doneRes.error && doneRes.data.handled === true && act3.length === 1 && act3[0].sourceSeq === 2
    && act3[0].dueAt === new Date(2027, 0, 14, 8, 0, 0).getTime(), 'T4n 完成待办 → 生成下一周同一节课（提前完成按原定日滚动）', { res: doneRes.data, act: act3 });
  // 无 taskStore 只算下一周时间
  const dry = await link.onCourseTaskDone({ kind: 'course', sourceId: '7', dueAt: first.dueAt }, { now: new Date(2027, 0, 7, 8, 0, 0).getTime(), getCourse: function () { return Promise.resolve({ data: course, error: null }); } });
  ok(dry.data.handled === true && dry.data.nextDueAt === new Date(2027, 0, 14, 8, 0, 0).getTime(), 'T4o 无 taskStore 时返回下一周时间戳', dry.data);
  // 课程已删 → handled false
  const gone = await link.onCourseTaskDone({ kind: 'course', sourceId: '7', dueAt: first.dueAt }, { taskStore: st2, getCourse: function () { return Promise.resolve({ data: null, error: { code: 'NOT_FOUND' } }); } });
  ok(!gone.error && gone.data.handled === false, 'T4p 课程已删 → 完成回调不处理');

  // 删派生待办 = 关提醒（INV-3）
  let patched = null;
  const rm = await link.onDerivedTaskRemoved({ kind: 'course', sourceId: '7' }, { updateCourse: function (id, patch) { patched = { id: id, patch: patch }; return Promise.resolve({ data: {} }); } });
  ok(rm.data.handled === true && patched && patched.id === '7' && patched.patch.remindOff === true && patched.patch.remindBefore === null, 'T4q 删课前提醒待办 → 回写课程关提醒（INV-3）', patched);

  // 来源状态 / 孤儿守卫 / 级联恢复（kind 限定 course）
  const ssA = await link.sourceState('course', '1', { fetch: function (t, id) { return Promise.resolve({ rows: [{ id: id, deleted_at: 0 }] }); } });
  const ssD = await link.sourceState('course', '1', { fetch: function () { return Promise.resolve({ rows: [{ id: 1, deleted_at: 100 }] }); } });
  const ssM = await link.sourceState('course', '1', { fetch: function () { return Promise.resolve({ rows: [] }); } });
  ok(ssA.state === 'active' && ssD.state === 'deleted' && ssM.state === 'missing', 'T4r sourceState course：active/deleted/missing');
  ok(link.orphanError('deleted').code === 'ARCHIVE_ORPHAN' && link.orphanError('missing').code === 'ARCHIVE_ORPHAN' && link.orphanError('active') === null, 'T4s 孤儿守卫');

  const st3 = makeStore();
  const d1 = await st3.create({ title: '女儿 语文 上课', kind: 'course', sourceId: '7', sourceSeq: 1, state: 'active' });
  await st3.update(d1.data.id, { meta: { reason: 'deleted' } });
  await st3.remove(d1.data.id); // 模拟级联删除（deletedAt + reason=deleted）
  const d2 = await st3.create({ title: '旧提醒（改期作废）', kind: 'course', sourceId: '7', sourceSeq: 0, state: 'active' });
  await st3.update(d2.data.id, { meta: { reason: 'replaced' } });
  await st3.remove(d2.data.id); // 改期作废不复活
  // 放回一条 reason=deleted 的软删条
  const keepDel = st3.deleted().filter(function (x) { return x.meta && x.meta.reason === 'deleted'; })[0];
  ok(!!keepDel, 'T4t 级联删除条写 reason=deleted');
  const rs = await link.restoreDerivedBySource(st3, '7', ['course']);
  ok(!rs.error && rs.data.restored === 1 && rs.data.skipped === 0 && activeOf(st3, 'course').length === 1, 'T4u 恢复课程 → 级联恢复 reason=deleted 的课前提醒', rs.data);
  ok(activeOf(st3, 'course')[0].meta && !activeOf(st3, 'course')[0].meta.reason, 'T4v 级联恢复后清掉 reason 标记');
  // INV-2：同源已有活跃条 → 跳过
  const st4 = makeStore();
  const e1 = await st4.create({ title: '女儿 语文 上课', kind: 'course', sourceId: '7', sourceSeq: 1, state: 'active' });
  await st4.update(e1.data.id, { meta: { reason: 'deleted' } });
  await st4.remove(e1.data.id);
  await st4.create({ title: '女儿 语文 上课（新）', kind: 'course', sourceId: '7', sourceSeq: 2, state: 'active' });
  const rs2 = await link.restoreDerivedBySource(st4, '7', ['course']);
  ok(!rs2.error && rs2.data.restored === 0 && rs2.data.skipped === 1, 'T4w 同源已有活跃待办 → 级联恢复跳过（INV-2）', rs2.data);

  // ---------- T5 回收站聚合接入点 ----------
  const recycle = require('./utils/recycle-store');
  ok(recycle.CASCADE_KINDS.schedule && recycle.CASCADE_KINDS.schedule.length === 1 && recycle.CASCADE_KINDS.schedule[0] === 'course', 'T5a 回收站级联 kind 限定 course');
  ok(recycle.TYPES.some(function (t) { return t.key === 'schedule' && t.label === '课表'; }) && recycle.TYPE_LABEL.schedule === '课表', 'T5b 回收站类型 chips 含课表');
  ok(recycle.CASCADE_KINDS.item.indexOf('course') < 0 && recycle.CASCADE_KINDS.bill.indexOf('course') < 0, 'T5c 其它类型不误级联 course（跨表防串）');

  // ---------- T6 页面纯函数 / 接入 ----------
  const page = require('./pages/archive-schedule/archive-schedule.js');
  ok(pagesStub._last && typeof pagesStub._last.save === 'function' && typeof pagesStub._last.remove === 'function' && typeof pagesStub._last.onCellTap === 'function', 'T6a 页面模块可加载');
  const grid = page.buildGrid([
    { id: 1, weekday: 1, period: 1, subject: '语文', room: '101', canEdit: true },
    { id: 2, weekday: 5, period: 3, subject: '体育', room: '操场', canEdit: false },
  ], 0);
  ok(grid.length === 4 && grid[0].cells.length === 7, 'T6b 网格最少 4 节 × 7 天', { rows: grid.length });
  ok(grid[0].cells[0].has && grid[0].cells[0].subject === '语文' && grid[0].cells[0].id === 1 && grid[2].cells[4].has && grid[2].cells[4].subject === '体育' && grid[2].cells[4].mine === false, 'T6c 网格落位与只读标记', grid[0].cells[0]);
  ok(grid[1].cells[2].has === false && grid[1].cells[2].weekday === 3 && grid[1].cells[2].period === 2, 'T6d 空格子带星期/节次便于点按新增');
  const grid5 = page.buildGrid([{ id: 3, weekday: 2, period: 9, subject: '晚托', room: '' }], 0);
  ok(grid5.length === 9, 'T6e 网格按最大节次展开');
  const kids = page.childList([{ childName: '女儿' }, { childName: '儿子' }, { childName: '女儿' }]);
  ok(kids.length === 2 && kids[0].key === '女儿' && kids[1].key === '儿子', 'T6f 孩子筛选项去重');
  ok(page.termTextOf([{ term: '2026 秋季学期' }, { term: '2026 秋季学期' }]) === '2026 秋季学期' && page.termTextOf([]) === '按周查看', 'T6g 学期文案');
  ok(page.remindTextOf({ remindOff: false, remindBefore: 1 }) === '提前 1 天提醒' && page.remindTextOf({ remindOff: false, remindBefore: 0 }) === '当天提醒' && page.remindTextOf({ remindOff: true }) === '不提醒', 'T6h 提醒副行文案');

  const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
  ok(appJson.pages.indexOf('pages/archive-schedule/archive-schedule') >= 0, 'T6i app.json 已注册课程表页');
  const arch = require('./pages/archive/archive.js');
  const scCard = (arch.SCENES || []).filter(function (s) { return s.key === 'schedule'; })[0];
  ok(arch.SCENES.length === 7 && scCard && scCard.url === '/pages/archive-schedule/archive-schedule' && scCard.status === 'ready', 'T6j 档案页第 7 张场景卡已接入');
  const detailSrc = fs.readFileSync(path.join(__dirname, 'pages/detail/detail.js'), 'utf8');
  ok(detailSrc.indexOf('onCourseTaskDone') >= 0, 'T6k 详情页完成回调已接 onCourseTaskDone');
  const pageJs = fs.readFileSync(path.join(__dirname, 'pages/archive-schedule/archive-schedule.js'), 'utf8');
  ok(pageJs.indexOf('移入回收站，30 天内可恢复') >= 0 && pageJs.indexOf("removeDerivedBySource(taskStore, String(f.id), 'course')") >= 0, 'T6l 删课确认文案 + 级联删除派生待办');
  ok(pageJs.indexOf('syncCourseTask') >= 0, 'T6m 保存后同步课前提醒');

  const BANNED = ['账本', '记账', '支出', '余额', '预算', '分类', '理财', '收益'];
  const scanFiles = [
    'pages/archive-schedule/archive-schedule.js', 'pages/archive-schedule/archive-schedule.wxml',
    'utils/schedule-store.js',
  ];
  let hit = null;
  scanFiles.forEach(function (f) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    BANNED.forEach(function (w) { if (src.indexOf(w) >= 0) hit = f + ':' + w; });
  });
  ok(!hit, 'T6n 课程表页 / 数据层禁用词扫描零命中', hit);

  // ---------- T7 迁移 SQL 口径 ----------
  const sql = fs.readFileSync(path.join(__dirname, 'scripts/migrate_archive_schedule.sql'), 'utf8');
  ok(/CREATE TABLE IF NOT EXISTS public\.archive_schedule/.test(sql) && /deleted_at BIGINT NOT NULL DEFAULT 0/.test(sql), 'T7a 迁移建表含软删列');
  ok(/ENABLE ROW LEVEL SECURITY/.test(sql) && /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.archive_schedule TO authenticated/.test(sql), 'T7b 开启 RLS 且只授 authenticated');
  const policyCount = (sql.match(/CREATE POLICY archive_schedule_/g) || []).length;
  ok(policyCount === 4, 'T7c 4 条 RLS 策略（read/insert/update/delete）', policyCount);
  ok(!/TO anon/i.test(sql), 'T7d 不向 anon 授权');
  ok(!/\bamount\b|channel_tail|account_no|secret/i.test(sql), 'T7e 课表表不存金额 / 尾号 / 户号 / 密文');
  ok(/idx_archive_schedule_deleted/.test(sql) && /WHERE deleted_at > 0/.test(sql), 'T7f 软删部分索引');

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  if (fail > 0) process.exitCode = 1;
})().catch(function (e) { console.error('CRASH', e && e.stack || e); process.exitCode = 1; });
