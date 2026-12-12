// 家序 · 个性化推荐话术（纯函数，无副作用，不依赖 store）
// 供创建页 examples 与首页空态 STARTERS 共用，保证两页话术一致。
//
// 设计约束（对应已排查的漏洞）：
//   1) 演示模式禁用具体人名，只用角色泛化 + 中性兜底，避免示例身份泄漏回潮。
//   2) B 维度过滤 seed/demo 任务，避免把演示内容当用户习惯。
//   3) C 维度只用真实成员 name（排除自己），正式模式 names 缺失时降级。
//   4) 防御式：任一入参为空/异常都回落到中性池，永不抛错、永不返回空数组。
//   5) 去重：A/B/C/D 聚合后按文本去重，不足 count 用中性池补齐。
//   6) 一次返回完整数组，调用方一次 setData 写入（配合页面 _inputVersion 防异步覆盖）。

// A · 角色维度话术（每档最多 4 条，取 1）
const ROLE_SCRIPTS = {
  '管理员': [
    '提醒家人交物业费',
    '周末安排一次家庭体检',
    '记一下下周的家庭采购清单',
    '把家里的保单找出来整理一下',
  ],
  '成员': [
    '周五下午三点开会，带上手提电脑',
    '下周一提醒交房租',
    '明天下午去牙科复诊',
    '周四晚上七点视频会议',
  ],
  '孩子': [
    '提醒我明天交作业',
    '周六上午有兴趣班，记得带水杯',
    '老师让买的练习本，别忘记了',
    '下周要交手工，准备一下材料',
  ],
};

// 孩子通用角色（演示模式 role='孩子' 时用，不含具体人名）
const CHILD_GENERIC = ROLE_SCRIPTS['孩子'];

// D · 中性兜底池（含原有 4 条 + 4 条扩充），去重后补齐
const NEUTRAL_POOL = [
  '明天下午三点从北京回广州的航班',
  '周五下午三点开会，带上手提电脑',
  '周六去菜鸟驿站取快递',
  '下周一提醒交房租',
  '明天去超市买点水果和牛奶',
  '周四晚上七点视频会议',
  '周末带孩子去公园走走',
  '月底记得交水电费',
];

// C · 家人维度模板（{name} 替换真实成员名，排除自己）
const FAMILY_TEMPLATES = [
  '提醒{name}取快递',
  '让{name}周六去体检',
  '和{name}约个时间聊聊',
  '提醒{name}交房租',
];

function firstValid(list) {
  return Array.isArray(list) ? (list.filter(function (x) { return typeof x === 'string' && x.trim(); })[0] || '') : '';
}

// A 维度：按 role 取一条角色化话术。演示模式孩子角色也允许（无人名）。
function buildRole(members, isDemo) {
  if (!Array.isArray(members) || !members.length) return '';
  let me = null;
  for (let i = 0; i < members.length; i++) {
    if (members[i] && members[i].isMe) { me = members[i]; break; }
  }
  if (!me) me = members[0];
  const role = me && me.role;
  if (role === '孩子') return firstValid(CHILD_GENERIC);
  // 演示模式：管理员/成员都用中性，避免把演示身份带进推荐。
  if (isDemo) return '';
  if (role === '管理员' || role === '成员') return firstValid(ROLE_SCRIPTS[role]);
  return '';
}

// B 维度：从真实历史任务提取高频信号。过滤 seed/demo、过滤已完成。
function buildHistory(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 3) return '';
  const valid = tasks.filter(function (t) {
    return t && !t.seed && !t.demo && t.state !== 'done' && t.title;
  });
  if (valid.length < 3) return '';
  // 重复事项优先（repeat 非空且内容短）
  const repeated = valid.filter(function (t) { return typeof t.repeat === 'string' && t.repeat.trim() && t.repeat.length <= 8; });
  if (repeated.length) {
    const title = (repeated[0].title || '').replace(/^(每周|每月|每天|每季度)/, '');
    if (title) return '又到' + title + '的时间了';
  }
  // 高频地点
  const locCount = {};
  valid.forEach(function (t) { if (t.location) locCount[t.location] = (locCount[t.location] || 0) + 1; });
  const topLoc = Object.keys(locCount).sort(function (a, b) { return locCount[b] - locCount[a]; })[0];
  if (topLoc && locCount[topLoc] >= 2) return '再去一趟' + topLoc;
  // 待跟进事项
  const follow = valid.filter(function (t) { return t.viewType === 'follow_up'; })[0];
  if (follow && follow.title) return '跟进一下' + follow.title;
  return '';
}

// C 维度：用真实家庭成员名（排除自己），演示模式禁用。
function buildFamily(members, isDemo) {
  if (isDemo || !Array.isArray(members) || members.length < 2) return '';
  const others = members.filter(function (m) { return m && !m.isMe && m.name; });
  if (!others.length) return '';
  return FAMILY_TEMPLATES[0].replace('{name}', others[0].name);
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
 * 生成个性化推荐话术
 * @param {Object} opts
 * @param {Array}  opts.members 成员数组（含 name/role/isMe）
 * @param {Array}  opts.tasks   历史任务数组（含 title/repeat/location/viewType/state/seed/demo）
 * @param {Boolean} opts.isDemo 是否演示模式
 * @param {Number}  opts.count  需要条数，默认 4
 * @returns {Array<String>} 去重后恰好 count 条（不足用中性池补齐）
 */
function buildRecommendations(opts) {
  const o = opts || {};
  const count = Math.max(1, parseInt(o.count, 10) || 4);
  const isDemo = !!o.isDemo;
  let members = o.members, tasks = o.tasks;
  if (!Array.isArray(members)) members = [];
  if (!Array.isArray(tasks)) tasks = [];

  try {
    const candidates = dedup([
      buildRole(members, isDemo),
      buildHistory(tasks),
      buildFamily(members, isDemo),
    ].concat(NEUTRAL_POOL));

    const result = candidates.slice(0, count);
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

module.exports = {
  buildRecommendations,
  NEUTRAL_POOL,
  ROLE_SCRIPTS,
  FAMILY_TEMPLATES,
};
