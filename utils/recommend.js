// 家序 · 个性化推荐话术（纯函数，无副作用，不依赖 store）
// 供首页收集卡/空态、创建页 examples 共用，保证两页话术一致。
//
// 设计约束（对应已排查的漏洞）：
//   1) 演示模式禁用具体人名，只用角色泛化 + 中性兜底，避免示例身份泄漏回潮。
//   2) B 维度过滤 seed/demo 任务，避免把演示内容当用户习惯。
//   3) C 维度只用真实成员 name（排除自己），正式模式 names 缺失时降级。
//   4) 防御式：任一入参为空/异常都回落到中性池，永不抛错、永不返回空数组。
//   5) 去重：A/B/C/D 聚合后按文本去重，不足 count 用中性池补齐。
//   6) 话术门禁：所有入池句必须过真实 ai.parseText 且产出 ≥2 结构化能力位。
//      家人维度只用「让{name}+时间+动作」交接句式（解析器不识别「提醒{name}」）。
//   7) pickHint 按维度分层轮转（C 家人 > D 中性 > A 角色 > B 历史），
//      保证每次进入换一句且场景多样，不连续落在同一维度。

// A · 角色维度话术（每档 4 条，均过 ai.parseText ≥2 能力位门禁，按游标轮取）
const ROLE_SCRIPTS = {
  '管理员': [
    '周六上午去物业交物业费',
    '周五下午三点在社区医院体检',
    '下周六上午去超市做家庭采购',
    '月底去银行整理保单',
  ],
  '成员': [
    '周五下午三点在会议室开会，带上手提电脑',
    '下周一去物业交房租',
    '明天下午两点去医院牙科复诊',
    '周四晚上七点在公司开视频会议',
  ],
  '孩子': [
    '明天放学前在学校交作业',
    '周六上午带水杯去少年宫上兴趣班',
    '周五下午去文具店买练习本',
    '下周三带材料去学校交手工',
  ],
};

// 孩子通用角色（演示模式 role='孩子' 时用，不含具体人名）
const CHILD_GENERIC = ROLE_SCRIPTS['孩子'];

// D · 中性兜底池（12 条，覆盖行程/会议/快递/缴费/采购/就医/接送/周期，均过解析门禁）
const NEUTRAL_POOL = [
  '明天下午三点从北京回广州的航班',
  '周五下午三点在会议室开会',
  '周六去菜鸟驿站取快递',
  '下周一去物业交房租',
  '明天去超市买点水果和牛奶',
  '周四晚上七点在公司开视频会议',
  '周末带孩子去公园走走',
  '月底去物业交水电费',
  '明天下午去机场接人',
  '周六上午带孩子去医院体检',
  '每周五晚上在家倒垃圾',
  '后天下午三点去4S店做汽车保养',
];

// C · 家人维度模板（{name} 替换真实成员名，排除自己；均为「让+人名+时间+动作」交接句式）
const FAMILY_TEMPLATES = [
  '让{name}周六去体检',
  '让{name}周六上午去菜鸟驿站取快递',
  '让{name}下周一交房租',
  '让{name}月底交水电费',
  '让{name}明天下午三点去机场接我',
  '让{name}周五晚上七点参加视频会议',
];

function firstValid(list) {
  return Array.isArray(list) ? (list.filter(function (x) { return typeof x === 'string' && x.trim(); })[0] || '') : '';
}

// A 维度池：按 role 取角色话术。演示模式孩子角色也允许（无人名）。
function buildRolePool(members, isDemo) {
  if (!Array.isArray(members) || !members.length) return [];
  let me = null;
  for (let i = 0; i < members.length; i++) {
    if (members[i] && members[i].isMe) { me = members[i]; break; }
  }
  if (!me) me = members[0];
  const role = me && me.role;
  if (role === '孩子') return CHILD_GENERIC.slice();
  // 演示模式：管理员/成员都用中性，避免把演示身份带进推荐。
  if (isDemo) return [];
  return (ROLE_SCRIPTS[role] || []).slice();
}

// 按历史任务标题推断地点，保证 B 维度生成句也带「时间 + 地点」两个能力位
function placeForTitle(title) {
  if (/物业|水电|房租|缴费/.test(title)) return '物业';
  if (/快递|驿站/.test(title)) return '菜鸟驿站';
  if (/作业|手工|学校/.test(title)) return '学校';
  if (/体检|看医生|牙科|复诊/.test(title)) return '医院';
  if (/采购|买菜|超市/.test(title)) return '超市';
  return '';
}

// B 维度池：从真实历史任务提取高频信号。过滤 seed/demo、过滤已完成。
function buildHistoryPool(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 3) return [];
  const valid = tasks.filter(function (t) {
    return t && !t.seed && !t.demo && t.state !== 'done' && t.title;
  });
  if (valid.length < 3) return [];
  const out = [];
  // 重复事项优先（repeat 非空且内容短），补地点锚点使其可被解析出 ≥2 能力位
  const repeated = valid.filter(function (t) { return typeof t.repeat === 'string' && t.repeat.trim() && t.repeat.length <= 8; });
  if (repeated.length) {
    const title = (repeated[0].title || '').replace(/^(每周|每月|每天|每季度)/, '');
    const place = placeForTitle(title);
    if (title && place) out.push('又到' + title + '的时间了，周六去' + place);
  }
  // 高频地点
  const locCount = {};
  valid.forEach(function (t) { if (t.location) locCount[t.location] = (locCount[t.location] || 0) + 1; });
  const topLoc = Object.keys(locCount).sort(function (a, b) { return locCount[b] - locCount[a]; })[0];
  if (topLoc && locCount[topLoc] >= 2) out.push('周六再去一趟' + topLoc);
  // 待跟进事项
  const follow = valid.filter(function (t) { return t.viewType === 'follow_up'; })[0];
  if (follow && follow.title) out.push('周五跟进一下' + follow.title);
  return out;
}

// C 维度池：用真实家庭成员名（排除自己），演示模式禁用；cursor 用于轮换家人与模板
function buildFamilyPool(members, isDemo, cursor) {
  if (isDemo || !Array.isArray(members) || members.length < 2) return [];
  const others = members.filter(function (m) { return m && !m.isMe && m.name; });
  if (!others.length) return [];
  const who = others[Math.max(0, parseInt(cursor, 10) || 0) % others.length].name;
  return FAMILY_TEMPLATES.map(function (t) { return t.replace('{name}', who); });
}

function dedup(list) {
  const seen = {};
  const out = [];
  (list || []).forEach(function (x) {
    if (typeof x !== 'string') return;
    const k = x.trim();
    if (!k || seen[k]) return;
    seen[k] = true;
    out.push(k);
  });
  return out;
}

/**
 * 生成个性化推荐话术列表（空态 starters / 创建页 examples 共用）
 * @param {Object} opts
 * @param {Array}  opts.members 成员数组（含 name/role/isMe）
 * @param {Array}  opts.tasks   历史任务数组（含 title/repeat/location/viewType/state/seed/demo）
 * @param {Boolean} opts.isDemo 是否演示模式
 * @param {Number}  opts.count  需要条数，默认 4
 * @param {Number}  opts.cursor 轮换游标，默认 0
 * @returns {Array<String>} 去重后恰好 count 条（不足用中性池补齐）
 */
function buildRecommendations(opts) {
  const o = opts || {};
  const count = Math.max(1, parseInt(o.count, 10) || 4);
  const isDemo = !!o.isDemo;
  const cursor = Math.max(0, parseInt(o.cursor, 10) || 0);
  let members = o.members, tasks = o.tasks;
  if (!Array.isArray(members)) members = [];
  if (!Array.isArray(tasks)) tasks = [];

  try {
    const candidates = dedup(
      buildFamilyPool(members, isDemo, cursor)
        .concat(buildRolePool(members, isDemo))
        .concat(buildHistoryPool(tasks))
        .concat(NEUTRAL_POOL)
    );
    if (!candidates.length) return NEUTRAL_POOL.slice(0, count);
    const off = cursor % candidates.length;
    const rotated = candidates.slice(off).concat(candidates.slice(0, off));
    const result = rotated.slice(0, count);
    // 极端兜底：若中性池被去重耗尽仍不足（count > 池容量），用序号化中性话术补齐。
    let i = 1;
    while (result.length < count) {
      const filler = '记一件事：第 ' + i + ' 项待办';
      if (result.indexOf(filler) === -1) result.push(filler);
      i++;
    }
    return result;
  } catch (e) {
    // 永不抛错：异常时返回中性池前 count 条
    return NEUTRAL_POOL.slice(0, count);
  }
}

function hitsExisting(text, excludeTitles) {
  for (let i = 0; i < excludeTitles.length; i++) {
    const t = excludeTitles[i];
    if (typeof t === 'string' && t.trim().length >= 3 && text.indexOf(t.trim()) !== -1) return true;
  }
  return false;
}

/**
 * 取单句轮换推荐（首页收集卡「试试」/ 创建页 placeholder 共用）
 * 维度分层轮转：家人 ×2、中性 ×1、角色 ×1、历史 ×1，避免连续多轮落在同一维度。
 * @param {Object} opts
 * @param {Number}  opts.cursor        单调递增游标（由页面持久化）
 * @param {String}  opts.prev          上一句，用于防重复
 * @param {Array}   opts.excludeTitles 近 N 条未完成任务标题，用于避免推已建事项
 */
function pickHint(opts) {
  const o = opts || {};
  const cursor = Math.max(0, parseInt(o.cursor, 10) || 0);
  const prev = typeof o.prev === 'string' ? o.prev : '';
  const recent = Array.isArray(o.recent) ? o.recent : [];
  const excludeTitles = Array.isArray(o.excludeTitles) ? o.excludeTitles : [];
  const isDemo = !!o.isDemo;
  const members = Array.isArray(o.members) ? o.members : [];
  const tasks = Array.isArray(o.tasks) ? o.tasks : [];
  try {
    const family = buildFamilyPool(members, isDemo, cursor);
    const role = buildRolePool(members, isDemo);
    const history = buildHistoryPool(tasks);
    // 交错展开成一条确定序列：家人 ×2、中性、角色、历史，各槽独立计数避免同轮撞句
    const order = family.length ? ['C', 'D', 'A', 'B', 'C2'] : ['D', 'A', 'B'];
    const pools = { C: family, D: NEUTRAL_POOL, A: role, B: history };
    const counters = { C: 0, C2: 1, D: 0, A: 0, B: 0 };
    const seq = [];
    for (let r = 0; r < NEUTRAL_POOL.length; r++) {
      for (let j = 0; j < order.length; j++) {
        const slot = order[j];
        const key = slot === 'C2' ? 'C' : slot;
        const p = pools[key] || [];
        const idx = counters[slot]++;
        if (idx < p.length) seq.push(p[idx]);
      }
    }
    if (!seq.length) return NEUTRAL_POOL[0];
    const off = ((cursor || 1) - 1) % seq.length;
    for (let i = 0; i < seq.length; i++) {
      const text = seq[(off + i) % seq.length];
      if (text === prev || recent.indexOf(text) !== -1) continue;
      if (hitsExisting(text, excludeTitles)) continue;
      return text;
    }
    for (let i = 0; i < NEUTRAL_POOL.length; i++) {
      const text = NEUTRAL_POOL[(cursor + i) % NEUTRAL_POOL.length];
      if (text !== prev && recent.indexOf(text) === -1) return text;
    }
    return NEUTRAL_POOL[0];
  } catch (e) {
    return NEUTRAL_POOL[0];
  }
}

module.exports = {
  buildRecommendations,
  pickHint,
  NEUTRAL_POOL,
  ROLE_SCRIPTS,
  FAMILY_TEMPLATES,
  buildHistoryPool,
};
