// 单测：utils/recommend.js 个性化推荐
// 运行：node _test_recommend.js
const rec = require('./utils/recommend');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const MEMBERS = [
  { id: 'u1', name: '我', role: '管理员', isMe: true },
  { id: 'u2', name: '爸爸', role: '成员', isMe: false },
  { id: 'u3', name: '朵朵', role: '孩子', isMe: false },
];

// 1. 冷启动：成员/历史为空，返回恰好 4 条中性且不重复
let r = rec.buildRecommendations({ members: [], tasks: [], isDemo: false, count: 4 });
ok(r.length === 4, '冷启动返回 4 条', r);
ok(new Set(r).size === 4, '冷启动结果无重复', r);

// 2. 演示模式禁用人名：结果中不得出现「朵朵/爸爸/妈妈」
r = rec.buildRecommendations({ members: MEMBERS, tasks: [], isDemo: true, count: 4 });
ok(!r.some(function (x) { return /朵朵|爸爸|妈妈/.test(x); }), '演示模式无具体人名', r);

// 3. 正式模式 B 维度：重复事项优先
const tasksRepeat = [
  { title: '交物业费', repeat: '每季度', state: 'active', viewType: 'todo' },
  { title: '取快递', location: '菜鸟驿站', state: 'pending', viewType: 'todo' },
  { title: '看医生', state: 'active', viewType: 'todo' },
];
r = rec.buildRecommendations({ members: [], tasks: tasksRepeat, isDemo: false, count: 4 });
ok(r.some(function (x) { return x.indexOf('又到') === 0; }), 'B 维度生成重复事项提醒', r);

// 4. B 维度过滤 seed/demo：全是示例任务时不得生成历史推荐
const tasksSeed = [
  { title: '接朵朵放学', repeat: '每周四', state: 'active', seed: true },
  { title: '交物业费', repeat: '每季度', state: 'done', demo: true },
  { title: '取快递', location: '菜鸟驿站', state: 'active', demo: true },
];
r = rec.buildRecommendations({ members: [], tasks: tasksSeed, isDemo: false, count: 4 });
ok(!r.some(function (x) { return x.indexOf('又到') === 0; }), 'B 维度过滤 seed/demo', r);

// 5. C 维度：正式模式带真实家人名，排除自己
r = rec.buildRecommendations({ members: MEMBERS, tasks: [], isDemo: false, count: 4 });
ok(r.some(function (x) { return x.indexOf('爸爸') !== -1; }), 'C 维度带真实家人名', r);
ok(!r.some(function (x) { return x.indexOf('我取快递') !== -1; }), 'C 维度排除自己', r);

// 6. 孩子角色：A 维度生成孩子场景话术
const childMembers = [{ id: 'c', name: '娃', role: '孩子', isMe: true }];
r = rec.buildRecommendations({ members: childMembers, tasks: [], isDemo: false, count: 4 });
ok(r.some(function (x) { return /作业|兴趣班|练习本|手工/.test(x); }), 'A 维度孩子场景', r);

// 7. 去重：任意 count 下结果恒无重复
r = rec.buildRecommendations({ members: MEMBERS, tasks: tasksRepeat, isDemo: false, count: 6 });
ok(new Set(r).size === r.length, '去重在大 count 下仍成立', r);

// 8. 防御式：异常入参不抛错、返回 count 条
try {
  r = rec.buildRecommendations({ members: 'bad', tasks: null, isDemo: false, count: 3 });
  ok(r.length === 3, '异常入参返回 count 条', r);
} catch (e) {
  ok(false, '异常入参不抛错', String(e));
}

// 9. count=1 边界
r = rec.buildRecommendations({ members: [], tasks: [], isDemo: false, count: 1 });
ok(r.length === 1, 'count=1 边界', r);

// 10. 话术门禁：全池必须过真实 ai.parseText 且产出 ≥2 结构化能力位
const ai = require('./utils/ai');
const parseCtx = { members: [{ name: '妈妈', aliases: [] }, { name: '爸爸', aliases: [] }, { name: '朵朵', aliases: [] }], me: { name: '妈妈' } };
function abilityBits(text) {
  const d = ai.parseText(text, parseCtx);
  const bits = [];
  if (d.dueText) bits.push('due');
  if (d.assignee) bits.push('assignee');
  if (d.location) bits.push('location');
  if (d.repeat) bits.push('repeat');
  if (d.visibility && d.visibility !== 'core_family') bits.push('visibility');
  if (d.isTrip) bits.push('trip');
  if (d.viewType && d.viewType !== 'todo') bits.push('view');
  return bits;
}
const poolTexts = [].concat(
  rec.NEUTRAL_POOL,
  Object.keys(rec.ROLE_SCRIPTS).reduce(function (a, k) { return a.concat(rec.ROLE_SCRIPTS[k]); }, []),
  rec.FAMILY_TEMPLATES.map(function (t) { return t.replace('{name}', '爸爸'); }),
  rec.buildHistoryPool(tasksRepeat)
);
const weak = poolTexts.filter(function (t) { return abilityBits(t).length < 2; });
ok(weak.length === 0, '全池话术过真实解析 ≥2 能力位门禁（' + poolTexts.length + ' 条）', weak);

// 11. pickHint：连续 12 次轮换不重复，且维度交错
const names = [
  { id: 'u1', name: '妈妈', role: '管理员', isMe: true },
  { id: 'u2', name: '爸爸', role: '成员', isMe: false },
  { id: 'u3', name: '朵朵', role: '孩子', isMe: false },
];
const hints = [];
for (let c = 1; c <= 12; c++) {
  hints.push(rec.pickHint({ members: names, tasks: tasksRepeat, isDemo: false, cursor: c, prev: hints[c - 2] || '', recent: hints.slice(-3) }));
}
ok(new Set(hints).size === 12, 'pickHint 连续 12 次不重复', hints);
ok(hints.some(function (h) { return /爸爸|朵朵/.test(h); }), 'pickHint 正式模式含真实家人名', hints);

// 12. pickHint：演示模式禁人名 + prev 防重复 + 已建标题排除
let dh = [];
for (let c = 1; c <= 8; c++) {
  dh.push(rec.pickHint({ members: MEMBERS, tasks: [], isDemo: true, cursor: c, prev: dh[c - 2] || '', recent: dh.slice(-3) }));
}
ok(!dh.some(function (h) { return /朵朵|爸爸|妈妈/.test(h); }), 'pickHint 演示模式无具体人名', dh);
ok(rec.pickHint({ members: [], tasks: [], isDemo: false, cursor: 1, prev: rec.NEUTRAL_POOL[0] }) !== rec.NEUTRAL_POOL[0],
  'pickHint 跳过 prev 防重复');
ok(rec.pickHint({ members: [], tasks: [], isDemo: false, cursor: 1, excludeTitles: ['北京回广州'] }) !== '明天下午三点从北京回广州的航班',
  'pickHint 排除已建近似标题');

console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail === 0 ? 0 : 1);
