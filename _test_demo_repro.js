// 家序 · 演示数据可复现体检 v3
// 目的：验证「用户照抄示例话术，能否得到页面上看到的解析结果」。
// v3 修正 v2 的假阳性：
//   ① 原话未提及的字段（位置/周期）只记「演示自相矛盾」，不再计入 MUST 失败；
//   ② 依赖成员配置的字段（负责人、交接型 viewType）在无成员上下文中降为 INFO，
//      因为正式模式新用户本来就需要先添加家人，不是解析器缺陷。
//   ③ 自相矛盾只在主上下文记一次，避免同一问题重复计数。

const ai = require('./utils/ai');

// 与 utils/local-store.js seedDemo 的 8 条保持一致。
const DEMO = [
  { id: 'seed-task-1', title: '接朵朵放学', location: '实验小学', assignee: '爸爸', repeat: '每周四', viewType: 'wait_other', rawText: '每周四下午4点半去实验小学接朵朵，让爸爸接' },
  { id: 'seed-task-2', title: '预约儿童体检', location: '社区医院', assignee: '妈妈', repeat: '', viewType: 'todo', rawText: '下周带朵朵去社区医院体检' },
  { id: 'seed-task-3', title: '等快递退款到账', location: '', assignee: '妈妈', repeat: '', viewType: 'wait_other', rawText: '那件外套退款还没到' },
  { id: 'seed-task-4', title: '看看王阿姨推荐的钢琴老师', location: '', assignee: '爸爸', repeat: '', viewType: 'follow_up', rawText: '王阿姨推荐的钢琴老师，让爸爸下周问一下' },
  { id: 'seed-task-5', title: '交物业费', location: '', assignee: '妈妈', repeat: '每季度', viewType: 'done', rawText: '物业费每季度交一下' },
  { id: 'seed-task-6', title: '今天取快递', location: '菜鸟驿站', assignee: '妈妈', repeat: '', viewType: 'todo', rawText: '今天去菜鸟驿站取一下快递' },
  { id: 'seed-task-7', title: '交下学期校服费', location: '实验小学', assignee: '妈妈', repeat: '每学期', viewType: 'todo', rawText: '每学期去实验小学交校服费' },
  { id: 'seed-task-8', title: '北京到广州的航班', location: '北京出发', assignee: '我', repeat: '', viewType: 'todo', rawText: '明天下午3点从北京回广州的航班' },
];

const CTX_DEMO = {
  members: [{ name: '妈妈', aliases: [] }, { name: '爸爸', aliases: [] }, { name: '朵朵', aliases: [] }],
  me: { name: '妈妈' },
};
const CTX_NEW = { members: [], me: { name: '我' } };

const mustPass = [], mustFail = [], conflicts = [], infos = [];

function norm(s) { return String(s || '').replace(/\s+/g, ''); }
function contains(a, b) {
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  return na.indexOf(nb) !== -1 || nb.indexOf(na) !== -1;
}
function pass(v) { mustPass.push(v); }
function fail(v, why) { mustFail.push(v + ' → ' + why); }
function conflict(v, why) { conflicts.push(v + ' → ' + why); }
function info(v, why) { infos.push(v + ' → ' + why); }

function runCase(demo, ctx, ctxLabel, primary) {
  const tag = ctxLabel + '「' + demo.title + '」';
  let d;
  try {
    d = ai.parseText(demo.rawText, ctx);
  } catch (e) {
    fail(tag + ' 解析不抛异常', e && e.message);
    return;
  }
  pass(tag + ' 解析不抛异常');

  // 位置：原话没写地点，不算解析器缺陷，只提示演示数据不一致。
  if (demo.location) {
    const inRaw = contains(demo.rawText, demo.location) || demo.location === '北京出发';
    if (inRaw) {
      if (contains(d.location, demo.location)) pass(tag + ' 位置可复现（' + demo.location + '）');
      else fail(tag + ' 位置可复现（' + demo.location + '）', '解析位置="' + d.location + '"');
    } else if (primary) {
      conflict(tag + ' 演示位置「' + demo.location + '」', '原话未提及；rawText="' + demo.rawText + '"');
    }
  }

  // 周期：同上。
  if (demo.repeat) {
    const inRaw = contains(demo.rawText, demo.repeat);
    if (inRaw) {
      if (d.repeat === demo.repeat) pass(tag + ' 周期可复现（' + demo.repeat + '）');
      else fail(tag + ' 周期可复现（' + demo.repeat + '）', '解析周期="' + d.repeat + '"');
    } else if (primary) {
      conflict(tag + ' 演示周期「' + demo.repeat + '」', '原话未提及；rawText="' + demo.rawText + '"');
    }
  }

  // 视图类型：交接判定依赖成员名单；无成员上下文时降级为提示。
  if (demo.viewType !== 'done') {
    const needsMember = (ctx.members || []).length === 0 &&
      demo.viewType === 'wait_other' && /让|叫|给|由/.test(demo.rawText);
    if (needsMember) {
      info(tag + ' 视图类型（' + demo.viewType + '）', '需先配置家庭成员才能复现交接语义；解析="' + d.viewType + '"');
    } else if (d.viewType === demo.viewType) {
      pass(tag + ' 视图类型可复现（' + demo.viewType + '）');
    } else {
      fail(tag + ' 视图类型可复现（' + demo.viewType + '）', '解析 viewType="' + d.viewType + '"');
    }
  }

  // 标题永远只是草稿，差异不计失败。
  if (!contains(d.title, demo.title)) {
    info(tag + ' 标题', '解析="' + d.title + '" vs 演示="' + demo.title + '"（草稿可人工润色）');
  }

  // 负责人：原话显式提到且已配置成员 → MUST；否则 INFO。
  if (demo.assignee && demo.assignee !== '我') {
    const mentioned = contains(demo.rawText, demo.assignee);
    if (mentioned && (ctx.members || []).length > 0) {
      if (d.assignee === demo.assignee) pass(tag + ' 负责人可复现（' + demo.assignee + '）');
      else fail(tag + ' 负责人可复现（' + demo.assignee + '）', '解析负责人="' + d.assignee + '"');
    } else if (primary) {
      info(tag + ' 负责人', '演示="' + demo.assignee + '"；需人工指定或未配置成员；解析="' + d.assignee + '"');
    }
  }
}

console.log('════════ 家序 · 演示数据可复现体检 v3 ════════');
console.log('MUST 失败 = 真缺陷（话术里写了却解析不出来）');
console.log('演示自相矛盾 = 页面展示了话术里没有的信息');
console.log('INFO = 草稿可调整 / 需先配置成员\n');

console.log('########## 一、演示模式（已配置成员）##########');
DEMO.forEach(function (d) { runCase(d, CTX_DEMO, '演示ctx', true); });
console.log('########## 二、正式模式新用户（无成员）##########');
DEMO.forEach(function (d) { runCase(d, CTX_NEW, '新用户ctx', false); });

console.log('\n\n════════ 体检汇总 v3 ════════');
console.log('MUST 通过 ' + mustPass.length + ' / MUST 失败 ' + mustFail.length);
console.log('\n【MUST 失败 · 解析器缺陷】');
if (!mustFail.length) console.log('  （无）');
mustFail.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });

console.log('\n【演示自相矛盾 · 需改话术或展示字段】');
if (!conflicts.length) console.log('  （无）');
conflicts.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });

console.log('\n【INFO · 草稿差异 / 需配置成员】共 ' + infos.length + ' 条');
infos.slice(0, 8).forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
if (infos.length > 8) console.log('  … 另有 ' + (infos.length - 8) + ' 条');

console.log('\n══════════════════════════════');
process.exit(mustFail.length || conflicts.length ? 1 : 0);
