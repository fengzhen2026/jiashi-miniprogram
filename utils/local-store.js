// 家序 · 本地数据层（演示 / 正式双模式）
// 模式差异全部收敛在本文件的 keys()：正式模式沿用 jiashi_* key，演示模式写 demo_* key。
// createTaskStore / findSimilar / listMembers / listMemory 对外契约不变，页面层只改显示层。
// 数据上云时（utils/cloud-store.js 已备好骨架）：页面把 require 换成 cloud-store，
// 并把 mode / onboarding / guide 三个状态从本地 storage 升为账号级状态。

const repeatEngine = require('./repeat');

const LIVE_KEYS = {
  TASK: 'jiashi_tasks_v1',
  MEMBER: 'jiashi_members_v1',
  MEMORY: 'jiashi_memory_v1',
  SEEDED: 'jiashi_seeded_v1',
  ALIAS: 'jiashi_member_alias_v1',
};
const DEMO_KEYS = {
  TASK: 'demo_tasks_v1',
  MEMBER: 'demo_members_v1',
  MEMORY: 'demo_memory_v1',
  SEEDED: 'demo_seeded_v1',
  ALIAS: null,
};
const MODE_KEY = 'jiashi_mode_v1';
const ONBOARD_KEY = 'jiashi_onboarding_v1';
const GUIDE_KEY = 'jiashi_guide_v1';
const MIGRATION_KEY = 'jiashi_migration_v2';
// 所在城市：设备本地状态（与 MODE/ONBOARD/GUIDE 同类），不随账号迁移、不写云端。
// 一期不做定位授权，用户手动选择；清空后首页天气位隐藏，只留日期与节气。
const CITY_KEY = 'jiashi_city_v1';

// 历史示例签名：migrationV2 用「title 全等 且 rawText 全等」双条件精确匹配，
// 避免误删用户自建的同名事项（如用户自己录的「交物业费」）。改动需与历史 seed 同步。
const LEGACY_SEED_SIGNATURES = [
  { title: '接朵朵放学', rawText: '周四下午4点半接朵朵，让爸爸接' },
  { title: '预约儿童体检', rawText: '下周带朵朵去体检' },
  { title: '等快递退款到账', rawText: '那件外套退款还没到' },
  { title: '看看王阿姨推荐的钢琴老师', rawText: '王阿姨推荐的钢琴老师，下周问一下' },
  { title: '交物业费', rawText: '物业费交一下' },
];
const LEGACY_MEMBER_NAMES = ['妈妈', '爸爸', '朵朵'];
const LEGACY_MEMORY_NAMES = ['朵朵', '王阿姨', '实验小学', '朵朵忌口'];

const ERR = {
  NOT_FOUND: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '没有保存成功，这条记录可能已被删除或无权修改' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '没有可提交的字段' },
};

function safely(fn) {
  return Promise.resolve().then(fn).catch(function (e) {
    return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (e && e.message) || '' } };
  });
}

function read(key) {
  try { return wx.getStorageSync(key); } catch (e) { return null; }
}
function write(key, value) {
  try { wx.setStorageSync(key, value); } catch (e) {}
}
function remove(key) {
  try { wx.removeStorageSync(key); } catch (e) {}
}

function uid() {
  return String(Date.now()) + '-' + String(Math.floor(Math.random() * 100000));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 同标题校验：忽略首尾空格与连续空白，保留有语义的单空格；英文仍区分大小写。
function normalizeTitle(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

// ---------- 模式与引导状态 ----------
// 未设置 MODE_KEY 一律视为 live：存量用户升级后自动进正式模式，不会被误判为新用户。
function currentMode() {
  return read(MODE_KEY) === 'demo' ? 'demo' : 'live';
}
function isDemoMode() {
  return currentMode() === 'demo';
}
function setMode(mode) {
  write(MODE_KEY, mode === 'demo' ? 'demo' : 'live');
}
function keys() {
  return isDemoMode() ? DEMO_KEYS : LIVE_KEYS;
}

function isOnboarded() {
  return !!read(ONBOARD_KEY);
}
function markOnboarded() {
  write(ONBOARD_KEY, true);
}
function guideState() {
  return read(GUIDE_KEY) === 'done' ? 'done' : 'pending';
}
function markGuideDone() {
  write(GUIDE_KEY, 'done');
}

// ---------- 所在城市（设备本地）----------
// 存 { province, city, district }：picker mode=region 的原始三级名称，展示取 city，查询取 city 去后缀。
function getCity() {
  const v = read(CITY_KEY);
  if (!isPlainObject(v) || !v.city) return null;
  return { province: v.province || '', city: v.city, district: v.district || '' };
}
function setCity(city) {
  if (!city || !city.city) {
    remove(CITY_KEY);
    return null;
  }
  const v = { province: city.province || '', city: city.city, district: city.district || '' };
  write(CITY_KEY, v);
  return v;
}
function resetGuide() {
  write(GUIDE_KEY, 'pending');
}

// ---------- 示例数据（仅演示模式写入） ----------
// 8 条覆盖：todo / wait_other / follow_up / done、pending / active / done、
// 有/无 dueAt、有/无 repeat、显式地点/周期、一句话行程识别，以及 groupByDue 的「今天」桶。
// rawText 与展示字段保持一致：用户照抄示例话术即可复现相同解析结果。
// 每条带 demo:true 供页面加角标。
function seedDemo() {
  const K = DEMO_KEYS;
  if (read(K.SEEDED)) return;
  const now = Date.now();
  const day = 86400000;
  const todayNoon = new Date();
  todayNoon.setHours(12, 0, 0, 0);
  const tasks = [
    {
      id: uid(), title: '接朵朵放学', note: '实验小学门口，周四兴趣班后',
      location: '实验小学', assignee: '爸爸', visibility: 'core_family',
      viewType: 'wait_other', state: 'active', dueAt: now + day * 2 + 6 * 3600000,
      repeat: '每周四', rawText: '每周四下午4点半去实验小学接朵朵，让爸爸接', createdAt: now - day, updatedAt: now - day,
      dueText: '', demo: true, logs: [{ text: '已转交给爸爸', at: now - day + 3600000 }],
    },
    {
      id: uid(), title: '预约儿童体检', note: '社区医院，带上疫苗本',
      location: '社区医院', assignee: '妈妈', visibility: 'core_family',
      viewType: 'todo', state: 'pending', dueAt: now + day * 3,
      repeat: '', rawText: '下周带朵朵去社区医院体检', createdAt: now - 2 * day, updatedAt: now - 2 * day,
      dueText: '', demo: true, logs: [],
    },
    {
      id: uid(), title: '等快递退款到账', note: '订单号尾号 8821，预计 3-5 天',
      location: '', assignee: '妈妈', visibility: 'only_me',
      viewType: 'wait_other', state: 'active', dueAt: now + day * 4,
      repeat: '', rawText: '那件外套退款还没到', createdAt: now - 3 * day, updatedAt: now - 3 * day,
      dueText: '', demo: true, logs: [],
    },
    {
      id: uid(), title: '看看王阿姨推荐的钢琴老师', note: '答应过下周回复人家',
      location: '', assignee: '爸爸', visibility: 'core_family',
      viewType: 'follow_up', state: 'active', dueAt: now + day * 5,
      repeat: '', rawText: '王阿姨推荐的钢琴老师，让爸爸下周问一下', createdAt: now - 4 * day, updatedAt: now - 4 * day,
      dueText: '', demo: true, logs: [],
    },
    {
      id: uid(), title: '交物业费', note: '已在小程序缴清',
      location: '', assignee: '妈妈', visibility: 'family',
      viewType: 'done', state: 'done', dueAt: now - day,
      repeat: '每季度', rawText: '物业费每季度交一下', createdAt: now - 6 * day, updatedAt: now - 2 * day,
      doneAt: now - 2 * day,
      dueText: '', demo: true, logs: [{ text: '已完成，附回执：缴清', at: now - 2 * day }],
    },
    {
      id: uid(), title: '今天取快递', note: '菜鸟驿站，凭取件码',
      location: '菜鸟驿站', assignee: '妈妈', visibility: 'core_family',
      viewType: 'todo', state: 'pending', dueAt: todayNoon.getTime(),
      repeat: '', rawText: '今天去菜鸟驿站取一下快递', createdAt: now, updatedAt: now,
      dueText: '', demo: true, logs: [],
    },
    {
      id: uid(), title: '交下学期校服费', note: '实验小学 · 每学期一次',
      location: '实验小学', assignee: '妈妈', visibility: 'family',
      viewType: 'todo', state: 'pending', dueAt: now + day * 7,
      repeat: '每学期', rawText: '每学期去实验小学交校服费', createdAt: now - day, updatedAt: now - day,
      dueText: '', demo: true, logs: [],
    },
    {
      id: uid(), title: '北京到广州的航班', note: '已识别为行程 · 请核对航班号',
      location: '北京出发', assignee: '我', visibility: 'core_family',
      viewType: 'todo', state: 'active', dueAt: now + day + 15 * 3600000,
      repeat: '', rawText: '明天下午3点从北京回广州的航班', createdAt: now - day, updatedAt: now - day,
      dueText: '', demo: true, logs: [{ text: '已从一句话识别为行程', at: now - day }],
    },
  ];
  const members = [
    { id: 'm1', name: '妈妈', role: '管理员', isMe: true, color: '#3157d5', aliases: [], demo: true },
    { id: 'm2', name: '爸爸', role: '成员', isMe: false, color: '#137a54', aliases: [], demo: true },
    { id: 'm3', name: '朵朵', role: '孩子', isMe: false, color: '#6941c6', aliases: [], demo: true },
  ];
  const memory = [
    { id: 'p1', kind: 'person', name: '朵朵', detail: '女儿 · 周三游泳/周四兴趣班', refs: 6, demo: true },
    { id: 'p2', kind: 'person', name: '王阿姨', detail: '邻居 · 推荐过钢琴老师', refs: 2, demo: true },
    { id: 'l1', kind: 'place', name: '实验小学', detail: '朵朵学校 · 望京', refs: 4, demo: true },
    { id: 'f1', kind: 'prefer', name: '朵朵忌口', detail: '不吃香菜', refs: 3, demo: true },
  ];
  // 内置示例统一打 seed 标记 + 固定 id：
  // ① 区分「内置示例」与「用户自建」，退出演示时只清前者、可保留后者；
  // ② 固定 id 避免重复 seed 产生重复条目。
  tasks.forEach(function (t, i) { t.id = 'seed-task-' + (i + 1); t.seed = true; });
  members.forEach(function (m) { m.seed = true; });
  memory.forEach(function (m) { m.seed = true; });
  write(K.TASK, tasks);
  write(K.MEMBER, members);
  write(K.MEMORY, memory);
  write(K.SEEDED, true);
}

// 退出演示：清全部 demo_* key 并切回 live。正式空间不受影响。
function clearDemo() {
  [DEMO_KEYS.TASK, DEMO_KEYS.MEMBER, DEMO_KEYS.MEMORY, DEMO_KEYS.SEEDED].forEach(remove);
  setMode('live');
}

// ---------- 用户自建 vs 内置示例 ----------
// 判定：seed 标记优先；升级前写入的存量示例没有 seed 字段，用 title+rawText 签名兜底识别，
// 避免把 6 条示例误当成「用户自建」提示导入。存量识别失败一律按自建处理——宁多留，不误删。
const SEED_SIGNATURES = [
  { title: '接朵朵放学', rawText: '周四下午4点半接朵朵，让爸爸接' },
  { title: '预约儿童体检', rawText: '下周带朵朵去体检' },
  { title: '等快递退款到账', rawText: '那件外套退款还没到' },
  { title: '看看王阿姨推荐的钢琴老师', rawText: '王阿姨推荐的钢琴老师，下周问一下' },
  { title: '交物业费', rawText: '物业费交一下' },
  { title: '今天取快递', rawText: '今天取一下快递' },
];
function isSeedTask(t) {
  if (!t) return false;
  if (t.seed === true) return true;
  // 显式用户标记：即使 title/rawText 与示例签名撞文，也不再走签名兜底。
  if (t.seed === false) return false;
  // seed 字段缺失 = 升级前的存量演示数据，只能靠签名识别（签名表存的是各历史版本示例文案）。
  return SEED_SIGNATURES.some(function (s) {
    return t.title === s.title && t.rawText === s.rawText;
  });
}
function isUserTask(t) {
  return !!t && !isSeedTask(t);
}
function countUserTasks() {
  if (isDemoMode()) seedDemo();
  const items = read(keys().TASK) || [];
  return items.filter(isUserTask).length;
}
// 抽取可迁移字段：只带走内容，不带走 demo 身份与本地日志。
function extractUserTasks() {
  if (isDemoMode()) seedDemo();
  const items = read(keys().TASK) || [];
  return items.filter(isUserTask).map(function (t) {
    return {
      title: t.title || '',
      note: t.note || '',
      location: t.location || '',
      assignee: t.assignee || '',
      visibility: t.visibility || 'core_family',
      viewType: t.viewType || 'todo',
      state: t.state || 'pending',
      dueAt: t.dueAt || 0,
      repeat: t.repeat || '',
      rawText: t.rawText || '',
      createdAt: t.createdAt || Date.now(),
    };
  });
}

// ---------- 待导入清单（本机暂存，登录/建家庭后询问导入） ----------
// 只存内容，不含身份；按 title+createdAt 去重，支持多次演示叠加。
const PENDING_KEY = 'jiashi_pending_import_v1';
function getPendingImport() {
  const v = read(PENDING_KEY);
  return Array.isArray(v) ? v : [];
}
function savePendingImport(list) {
  const merged = getPendingImport().slice();
  const seen = {};
  merged.forEach(function (t) { seen[(t.title || '') + '|' + (t.createdAt || 0)] = true; });
  (list || []).forEach(function (t) {
    if (!t || !t.title) return;
    const k = (t.title || '') + '|' + (t.createdAt || 0);
    if (seen[k]) return;
    seen[k] = true;
    merged.push(t);
  });
  write(PENDING_KEY, merged);
  return merged.length;
}
function clearPendingImport() { remove(PENDING_KEY); }

// ---------- 存量用户迁移（一次性、用户勾选、不自动删） ----------
// 返回 pending=false 表示无需迁移；pending=true 时 items 为候选清单，逐条可由用户勾选。
function migrationV2() {
  if (read(MIGRATION_KEY)) return { pending: false, items: [] };
  if (!read(LIVE_KEYS.SEEDED)) {
    write(MIGRATION_KEY, true);
    return { pending: false, items: [] };
  }
  const tasks = read(LIVE_KEYS.TASK) || [];
  const members = read(LIVE_KEYS.MEMBER) || [];
  const memory = read(LIVE_KEYS.MEMORY) || [];
  const hitTasks = tasks.filter(function (t) {
    return LEGACY_SEED_SIGNATURES.some(function (s) {
      return t.title === s.title && t.rawText === s.rawText;
    });
  }).map(function (t) { return { id: t.id, title: t.title, type: 'task' }; });
  const hitMembers = members.filter(function (m) {
    return LEGACY_MEMBER_NAMES.indexOf(m.name) !== -1 && (m.isMe !== undefined || !!m.role);
  }).map(function (m) { return { id: m.id, title: m.name, type: 'member' }; });
  const hitMemory = memory.filter(function (m) {
    return LEGACY_MEMORY_NAMES.indexOf(m.name) !== -1;
  }).map(function (m) { return { id: m.id, title: m.name, type: 'memory' }; });
  return { pending: true, items: hitTasks.concat(hitMembers, hitMemory) };
}

function markMigrationDone() {
  write(MIGRATION_KEY, true);
}

// selected: [{ id, type }]，仅删除用户勾选的项；未勾选项完整保留。
function applyMigration(selected) {
  const idsOf = function (type) {
    return (selected || []).filter(function (x) {
      return x && x.type === type && x.id !== undefined;
    }).map(function (x) { return String(x.id); });
  };
  const taskIds = idsOf('task');
  const memberIds = idsOf('member');
  const memoryIds = idsOf('memory');
  if (taskIds.length) {
    write(LIVE_KEYS.TASK, (read(LIVE_KEYS.TASK) || []).filter(function (t) {
      return taskIds.indexOf(String(t.id)) === -1;
    }));
  }
  if (memberIds.length) {
    write(LIVE_KEYS.MEMBER, (read(LIVE_KEYS.MEMBER) || []).filter(function (m) {
      return memberIds.indexOf(String(m.id)) === -1;
    }));
  }
  if (memoryIds.length) {
    write(LIVE_KEYS.MEMORY, (read(LIVE_KEYS.MEMORY) || []).filter(function (m) {
      return memoryIds.indexOf(String(m.id)) === -1;
    }));
  }
  markMigrationDone();
}

// 相似事务匹配：标题全等或一方包含另一方（短的一边≥2字），排除已完成，
// 且若两边都有时间则限制在 ±2 天窗口内。返回精简摘要供页面层提示与展示。
function findSimilar(title, dueAt, visibility) {
  const target = normalizeTitle(title);
  if (!target) return [];
  if (isDemoMode()) seedDemo();
  const items = read(keys().TASK) || [];
  const windowMs = 2 * 86400000;
  const matches = items.filter(function (t) {
    if (t.deletedAt) return false;
    if (t.state === 'done') return false;
    // 只与同可见范围的事务比对：避免把私密条目当作重复提示暴露给共享录入。
    if (visibility && t.visibility && t.visibility !== visibility) return false;
    const t2 = normalizeTitle(t.title);
    if (!t2) return false;
    const same = t2 === target;
    const contained = target.length >= 2 && t2.length >= 2 &&
      (t2.indexOf(target) !== -1 || target.indexOf(t2) !== -1);
    if (!same && !contained) return false;
    if (t.dueAt && dueAt && Math.abs(t.dueAt - dueAt) > windowMs) return false;
    return true;
  }).map(function (t) {
    return {
      id: t.id, title: t.title, assignee: t.assignee, state: t.state,
      viewType: t.viewType, dueAt: t.dueAt, repeat: t.repeat, location: t.location,
    };
  });
  return matches;
}

// ---------- 事务 store（对外契约不变） ----------
// 回收站：软删除标记 30 天内可恢复，与云端 RECYCLE_DAYS 对齐。
const RECYCLE_DAYS = 30;
function recycleCutoff() { return Date.now() - RECYCLE_DAYS * 86400000; }

function createTaskStore() {
  return {
    list() {
      return safely(function () {
        if (isDemoMode()) seedDemo();
        // 已软删除的事务不进入正常列表。
        const items = (read(keys().TASK) || []).filter(function (t) { return !t.deletedAt; });
        // 与云端 viewerViewType 对齐：已完成恒为 done。
        // 否则用户自建事务完成后仍带「待我处理」标记，出现「待我处理 + 已完成」并列。
        const fixed = items.map(function (t) {
          const trip = t.trip && typeof t.trip === 'object' ? t.trip : null;
          const out = Object.assign({}, t, {
            trip: trip,
            tripDate: t.tripDate || 0,
            // 与云端 rowToTask 同源派生：关闭天气的真相存在 trip.weatherOff。
            tripWeatherOff: !!(trip && trip.weatherOff),
          });
          if (out.state === 'done' && out.viewType !== 'done') out.viewType = 'done';
          // 旧本地数据没有 doneAt：已完成行以 updatedAt 近似兜底，避免周报把旧完成项漏掉
          if (out.state === 'done' && !out.doneAt) out.doneAt = out.updatedAt || 0;
          return out;
        });
        return { data: fixed, error: null };
      });
    },
    create(payload) {
      return safely(function () {
        if (isDemoMode()) seedDemo();
        if (!isPlainObject(payload) || !normalizeTitle(payload.title)) {
          return { data: null, error: ERR.INVALID_PAYLOAD };
        }
        const title = normalizeTitle(payload.title);
        const K = keys();
        const items = read(K.TASK) || [];

        // 默认拦截「相似」的未完成事务；payload.force=true 表示用户已确认仍要创建。
        // 返回 conflict 而不是 error：这不是保存失败，而是需要页面层先征求用户确认。
        if (!payload.force) {
          const matches = findSimilar(title, payload.dueAt, payload.visibility || '');
          if (matches.length) {
            return {
              data: { conflict: true, existing: matches[0], matches: matches },
              error: null,
            };
          }
        }

        // 周期期次幂等（本地快速路径）：同 periodKey 的活跃任务已存在时直接复用，不重复建。
        // force 只绕「同标题判重」，不绕周期期次判重，防止连点/多端生成双份。
        if (payload.periodKey) {
          const dup = items.filter(function (t) {
            return t.periodKey === payload.periodKey && !t.deletedAt;
          })[0];
          if (dup) return { data: { conflict: true, existing: dup, matches: [dup], periodDup: true }, error: null };
        }

        const now = Date.now();
        const item = {
          id: uid(), title: title, note: payload.note || '',
          // 显式标记「用户亲手创建」：退出演示的统计只看本标记。
          // 没有它，与内置示例同文的内容会被签名兜底误判成示例，弹层永远显示 N=0。
          seed: false,
          location: payload.location || '', assignee: payload.assignee || '', assigneeId: payload.assigneeId || '',
          visibility: payload.visibility || 'core_family',
          viewType: payload.viewType || 'todo', state: payload.state || 'pending',
          dueAt: payload.dueAt || 0, dueText: payload.dueText || '',
          repeat: payload.repeat || '', rawText: payload.rawText || '',
          // 结构化周期规则（JSON 字符串，与云端 repeat_rule 列同格式）；seriesId 取首期任务 id，
          // periodKey 为周期幂等键（seriesId:token，建唯一索引用，不含金额）。
          repeatRule: payload.repeatRule || '', seriesId: payload.seriesId || '',
          periodKey: payload.periodKey || '',
          // 生日周期提醒：农历动态投影字段（普通事务为空，行为不变）
          calendarType: payload.calendarType || 'solar',
          lunarMonth: payload.lunarMonth || 0, lunarDay: payload.lunarDay || 0,
          isLeapMonth: !!payload.isLeapMonth,
          relation: payload.relation || '', advanceDays: payload.advanceDays || 0,
          // 家庭档案 P0：与云端 tasks.kind / tasks.meta 同构（生日投影靠 kind 识别）
          kind: payload.kind || '',
          meta: (payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta))
            ? payload.meta
            : ((payload.kind === 'birthday' || payload.calendarType || payload.lunarMonth)
              ? { relation: payload.relation || '', calendarType: payload.calendarType === 'lunar' ? 'lunar' : 'solar', lunarMonth: payload.lunarMonth || 0, lunarDay: payload.lunarDay || 0, isLeapMonth: !!payload.isLeapMonth, advanceDays: payload.advanceDays || 0 }
              : {}),
          sourceId: payload.sourceId || '', sourceSeq: Number(payload.sourceSeq) || 0,
          // 目的地天气：weatherOff 存在 trip 对象内，云端只加 trip / trip_date 两列即可持久化。
          trip: payload.trip && typeof payload.trip === 'object'
            ? Object.assign({}, payload.trip, { weatherOff: !!payload.tripWeatherOff })
            : null,
          tripDate: payload.tripDate || 0,
          tripWeatherOff: !!payload.tripWeatherOff,
          // 完成时间（与云端 tasks.done_at 同口径）：只有已完成才带值
          doneAt: payload.doneAt !== undefined ? (Number(payload.doneAt) || 0) : (payload.state === 'done' ? now : 0),
          createdAt: now, updatedAt: now, logs: [],
        };
        // 周期任务补齐规则 / 系列 / 期次键：所有创建入口统一在此兜底，
        // 避免 birthday 等入口只传 repeat 字符串导致无 periodKey、无法幂等。
        if (!item.repeatRule && item.repeat) {
          const rr = repeatEngine.parseRepeatRule(item.repeat, item.dueAt);
          item.repeatRule = rr ? JSON.stringify(rr) : '';
        }
        if (!item.seriesId) item.seriesId = item.id;
        if (item.repeatRule && !item.periodKey) {
          item.periodKey = repeatEngine.buildPeriodKey(item.seriesId, item.repeatRule, item.dueAt);
        }
        if (isDemoMode()) item.demo = true;
        items.unshift(item);
        write(K.TASK, items);
        return { data: item, error: null };
      });
    },
    update(id, patch) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return safely(function () {
        const K = keys();
        const items = read(K.TASK) || [];
        const idx = findIndex(items, String(id));
        if (idx === -1) return { data: null, error: ERR.NOT_FOUND };
        const next = Object.assign({}, items[idx], patch, { updatedAt: Date.now() });
        // 完成时间与云端同口径：显式 doneAt 优先；标记完成写当前时间；重新打开 / 改回其它状态清 0
        if (patch.doneAt !== undefined) next.doneAt = Number(patch.doneAt) || 0;
        else if (patch.state === 'done') next.doneAt = Date.now();
        else if (patch.state !== undefined) next.doneAt = 0;
        // 顶格 tripWeatherOff 只是页面便捷参数，真相仍写回 trip.weatherOff，
        // 与云端 applyTripPatch 保持同一口径，避免关闭/重新开启不一致。
        if (patch.trip !== undefined || patch.tripWeatherOff !== undefined) {
          const trip = patch.trip !== undefined && patch.trip && typeof patch.trip === 'object'
            ? Object.assign({}, patch.trip)
            : (next.trip && typeof next.trip === 'object' ? Object.assign({}, next.trip) : {});
          if (patch.tripWeatherOff !== undefined) trip.weatherOff = !!patch.tripWeatherOff;
          next.trip = Object.keys(trip).length ? trip : null;
          next.tripWeatherOff = !!(trip && trip.weatherOff);
        }
        items[idx] = next;
        write(K.TASK, items);
        return { data: next, error: null };
      });
    },
    // 软删除：写 deletedAt，30 天内可从回收站恢复。
    remove(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return safely(function () {
        const K = keys();
        const items = read(K.TASK) || [];
        let hit = 0;
        const next = items.map(function (t) {
          if (String(t.id) === String(id) && !t.deletedAt) { hit++; return Object.assign({}, t, { deletedAt: Date.now() }); }
          return t;
        });
        if (!hit) return { data: null, error: ERR.NOT_FOUND };
        write(K.TASK, next);
        return { data: { removed: hit }, error: null };
      });
    },
    // 回收站列表：仅 30 天内软删除记录，按删除时间倒序。
    listDeleted() {
      return safely(function () {
        const items = read(keys().TASK) || [];
        const cutoff = recycleCutoff();
        const deleted = items.filter(function (t) {
          return t.deletedAt && t.deletedAt >= cutoff;
        }).sort(function (a, b) { return b.deletedAt - a.deletedAt; });
        return { data: deleted, error: null };
      });
    },
    // 恢复：清空删除标记，过期记录拒绝恢复；孤儿守卫：来源档案在回收站 / 已不存在时拒绝（回收站二期）。
    restore(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      const preItems = read(keys().TASK) || [];
      const preTarget = preItems.find(function (t) {
        return String(t.id) === String(id) && t.deletedAt && t.deletedAt >= recycleCutoff();
      });
      const arc = require('./archive-link');
      const orphanCheck = (preTarget && preTarget.kind && preTarget.sourceId)
        ? Promise.resolve(arc.sourceState(preTarget.kind, String(preTarget.sourceId))).then(function (st) {
            return arc.orphanError(st && st.state);
          }).catch(function () { return null; })
        : Promise.resolve(null);
      return orphanCheck.then(function (oe) {
        if (oe) return { data: null, error: oe };
        return safely(function () {
          const K = keys();
          const items = read(K.TASK) || [];
          const target = items.find(function (t) {
            return String(t.id) === String(id) && t.deletedAt && t.deletedAt >= recycleCutoff();
          });
          if (!target) return { data: null, error: ERR.NOT_FOUND };
          // 家庭档案派生待办：同来源已有活跃派生待办时拒绝恢复（与云端 restore 同口径）
          const arcConflict = arc.restoreConflict(target, items, id);
          if (arcConflict) return { data: null, error: arcConflict };
          // 同 periodKey 已有活跃任务时拒绝恢复，与云端唯一索引口径一致
          if (target.periodKey && items.some(function (t) {
            return !t.deletedAt && t.periodKey === target.periodKey && String(t.id) !== String(id);
          })) {
            return { data: null, error: { code: 'PERIOD_CONFLICT', message: '同一周期已有一条进行中的事务，无法恢复这条记录' } };
          }
          let hit = 0;
          const next = items.map(function (t) {
            if (String(t.id) === String(id) && t.deletedAt && t.deletedAt >= recycleCutoff()) {
              hit++;
              return Object.assign({}, t, { deletedAt: 0 });
            }
            return t;
          });
          if (!hit) return { data: null, error: ERR.NOT_FOUND };
          write(K.TASK, next);
          return { data: { restored: hit }, error: null };
        });
      });
    },
    // 彻底删除：物理移除，仅用于回收站二次确认。
    purge(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return safely(function () {
        const K = keys();
        const items = read(K.TASK) || [];
        const filtered = items.filter(function (t) { return !(String(t.id) === String(id) && t.deletedAt); });
        if (filtered.length === items.length) return { data: null, error: ERR.NOT_FOUND };
        write(K.TASK, filtered);
        return { data: { purged: items.length - filtered.length }, error: null };
      });
    },
    // 过期清理：demo 数据同样按 30 天回收口径移除
    purgeExpired() {
      return safely(function () {
        const K = keys();
        const items = read(K.TASK) || [];
        const cutoff = recycleCutoff();
        const filtered = items.filter(function (t) {
          return !(t.deletedAt && t.deletedAt > 0 && t.deletedAt < cutoff);
        });
        if (filtered.length !== items.length) write(K.TASK, filtered);
        return { data: { purged: items.length - filtered.length }, error: null };
      });
    },
    // 追加操作日志（幂等 + 同类合并）
    // - 同一文案 3 秒内重复写入视为重复提交，直接忽略
    // - 同一 type 60 秒内连续写入视为同一次操作（如反复调时间），覆盖上一条而非新增
    addLog(id, text, type, actorId) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return safely(function () {
        const K = keys();
        const items = read(K.TASK) || [];
        const idx = findIndex(items, String(id));
        if (idx === -1) return { data: null, error: ERR.NOT_FOUND };
        const logs = Array.isArray(items[idx].logs) ? items[idx].logs : [];
        const now = Date.now();
        const last = logs[logs.length - 1];
        if (last && last.text === text && now - (last.at || 0) < 3000) {
          return { data: items[idx], error: null };
        }
        if (type && last && last.type === type && now - (last.at || 0) < 60000) {
          last.text = text;
          last.at = now;
          last.actorId = actorId || last.actorId || '';
          items[idx].logs = logs;
          items[idx].updatedAt = now;
          write(K.TASK, items);
          return { data: items[idx], error: null };
        }
        logs.push({ id: uid(), text: text, at: now, type: type || '', actorId: actorId || '' });
        items[idx].logs = logs;
        items[idx].updatedAt = now;
        write(K.TASK, items);
        return { data: items[idx], error: null };
      });
    },
  };
}

function findIndex(items, id) {
  for (let i = 0; i < items.length; i++) {
    if (String(items[i].id) === id) return i;
  }
  return -1;
}

// ---------- 成员 / 记忆 ----------
// 别名补丁仅对存量 live 数据生效，且不再注入「冯舒雅」演示大名：
// 产品化后别名由用户配置；存量已有 aliases 原样保留。
function ensureAliasPatch() {
  if (read(LIVE_KEYS.ALIAS)) return;
  const members = read(LIVE_KEYS.MEMBER) || [];
  members.forEach(function (m) {
    if (!Array.isArray(m.aliases)) m.aliases = [];
  });
  write(LIVE_KEYS.MEMBER, members);
  write(LIVE_KEYS.ALIAS, true);
}

function listMembers() {
  if (isDemoMode()) seedDemo();
  else ensureAliasPatch();
  const list = read(keys().MEMBER) || [];
  // 兜底首字由数据层预计算，与 cloud-store.listMembers 对齐（WXML 表达式不支持方法调用）。
  return list.map(function (m) {
    return Object.assign({}, m, { nameFirst: String(m.name || '家人').charAt(0) });
  });
}
function listMemory() {
  if (isDemoMode()) seedDemo();
  return read(keys().MEMORY) || [];
}
function deleteMemory(id) {
  const sid = String(id === undefined || id === null ? '' : id);
  if (!sid) return { data: null, error: { code: 'INVALID_ID', message: '缺少记录 id' } };
  const list = read(keys().MEMORY) || [];
  const next = list.filter(function (m) { return String(m.id) !== sid; });
  if (next.length === list.length) return { data: null, error: { code: 'NOT_FOUND', message: '这条记忆已不存在' } };
  write(keys().MEMORY, next);
  return { data: { id: sid, deleted: true }, error: null };
}

// 清空当前模式的数据且不再自动 seed。
// 演示模式下等价于退出演示（回到 live）；清空后 onboarding 保留，直接落空首页 + 引导卡。
function resetAll() {
  if (isDemoMode()) {
    clearDemo();
    return;
  }
  [LIVE_KEYS.TASK, LIVE_KEYS.MEMBER, LIVE_KEYS.MEMORY, LIVE_KEYS.SEEDED, LIVE_KEYS.ALIAS].forEach(remove);
  write(GUIDE_KEY, 'pending');
}

// ---------- 时间消费工具 ----------
// 历史数据兜底：优先用已存 dueText，否则按 dueAt 生成「X月X日」。
function dueTextOf(t) {
  if (!t) return '';
  if (t.dueText) return t.dueText;
  if (!t.dueAt) return '';
  const d = new Date(t.dueAt);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

// 计算下一次到期时间：支持 每天 / 每周X / 每月 / 每季度。
// 计算下一次到期时间：统一委托 utils/repeat.js 规则引擎（含 每半年 / 每学期 / 每年，
// 且以锚点日递推避免 1/31 → 2/28 → 3/28 的月末粘连）。第三参可传结构化 repeatRule。
function nextDueAt(fromTs, repeatText, repeatRule, lunar) {
  return repeatEngine.computeNextDue(repeatRule || repeatText, fromTs, undefined, lunar);
}

// 按到期时间升序：有时间的在前，无时间的按创建时间倒序排尾。
function sortByDue(tasks) {
  return tasks.slice().sort(function (a, b) {
    const av = a.dueAt || 0;
    const bv = b.dueAt || 0;
    if (av && bv) return av - bv;
    if (av) return -1;
    if (bv) return 1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

// 按到期时间分桶：已过期 / 今天 / 稍后 / 未安排时间（空桶不返回）。
function groupByDue(tasks, nowTs) {
  const now = nowTs || Date.now();
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const start = startToday.getTime();
  const endToday = start + 86400000;
  const buckets = {
    overdue: { key: 'overdue', label: '已过期', items: [] },
    today: { key: 'today', label: '今天', items: [] },
    later: { key: 'later', label: '稍后', items: [] },
    none: { key: 'none', label: '未安排时间', items: [] },
  };
  sortByDue(tasks).forEach(function (t) {
    if (!t.dueAt) buckets.none.items.push(t);
    else if (t.dueAt < start) buckets.overdue.items.push(t);
    else if (t.dueAt < endToday) buckets.today.items.push(t);
    else buckets.later.items.push(t);
  });
  return ['overdue', 'today', 'later', 'none'].map(function (k) { return buckets[k]; })
    .filter(function (g) { return g.items.length > 0; });
}

module.exports = {
  createTaskStore,
  findSimilar,
  listMembers,
  listMemory,
  deleteMemory,
  resetAll,
  seedDemo,
  clearDemo,
  isUserTask,
  isSeedTask,
  countUserTasks,
  extractUserTasks,
  getPendingImport,
  savePendingImport,
  clearPendingImport,
  currentMode,
  isDemoMode,
  setMode,
  keys,
  isOnboarded,
  markOnboarded,
  guideState,
  markGuideDone,
  getCity,
  setCity,
  resetGuide,
  migrationV2,
  markMigrationDone,
  applyMigration,
  dueTextOf,
  nextDueAt,
  sortByDue,
  groupByDue,
};
