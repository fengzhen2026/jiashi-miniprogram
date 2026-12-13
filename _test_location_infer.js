// 家序 · 地点语义推断回归测试
// 运行：node _test_location_infer.js
// 覆盖：显式地点优先、单一推断、多候选(两孩)、人名消歧、行程短路、
//       置信度隔离(推断不计分)、学校类可见性降级、幂等(LLM 二次出口)、伪地点不沉淀。

const ai = require('./utils/ai');
const llm = require('./utils/llm-engine');

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name);
}
function eq(actual, expected, name) {
  if (actual === expected) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + ' → 期望 "' + expected + '"，实际 "' + actual + '"');
}
function draft(text, opts) {
  const o = opts || {};
  const d = ai.parseText(text, { members: o.members || [], me: { name: '妈妈' } });
  if (o.visibility) d.visibility = o.visibility;
  return d;
}
const PLACES = [
  { name: '实验小学', detail: '朵朵学校 · 望京' },
  { name: '七小', detail: '儿子学校 · 望京' },
  { name: '社区医院', detail: '体检中心' },
  { name: '菜鸟驿站', detail: '取件点' },
];
const MEMBERS = [
  { name: '朵朵', aliases: [], location: '' },
  { name: '小宝', aliases: [], location: '' },
];
const TASKS = [{ location: '实验小学' }, { location: '实验小学' }];

console.log('[1] 单一匹配 → 推断落位并标记');
{
  const d = draft('周四下午4点半接朵朵放学', { members: MEMBERS });
  ai.inferLocation(d, { places: [PLACES[0]], members: MEMBERS, tasks: [] });
  eq(d.location, '实验小学', 'LOC-01 接朵朵放学 → 实验小学');
  eq(d.locationInferred, true, 'LOC-02 推断标记为真');
  ok(d.needsConfirm.some(function (x) { return x.indexOf('地点为推断') === 0; }), 'LOC-03 needsConfirm 带推断标记');
}

console.log('[2] 多候选(两孩) → 出候选不静默填');
{
  const d = draft('周四下午接孩子放学', { members: MEMBERS });
  ai.inferLocation(d, { places: [PLACES[0], PLACES[1]], members: MEMBERS, tasks: [] });
  eq(d.location, '', 'LOC-04 多候选时 location 保持空');
  eq(d.locationCandidates.length, 2, 'LOC-05 候选数为 2');
  ok(d.needsConfirm.some(function (x) { return x.indexOf('有多个候选') !== -1; }), 'LOC-06 标记需选择');
}

console.log('[3] 人名消歧 → 锁定该成员学校');
{
  const d = draft('接朵朵放学', { members: MEMBERS });
  ai.inferLocation(d, { places: [PLACES[0], PLACES[1]], members: MEMBERS, tasks: [] });
  eq(d.location, '实验小学', 'LOC-07 接朵朵 → 朵朵学校(实验小学)');
}

console.log('[4] 显式地点优先，不被推断覆盖');
{
  const d = draft('去社区医院接朵朵', { members: MEMBERS });
  ai.inferLocation(d, { places: PLACES, members: MEMBERS, tasks: [] });
  eq(d.location, '社区医院', 'LOC-08 显式地点保留');
  eq(d.locationInferred, false, 'LOC-09 显式地点无推断标记');
}

console.log('[5] 行程短路');
{
  const d = draft('明天下午3点从北京回广州的航班', { members: MEMBERS });
  eq(d.isTrip, true, 'LOC-10 行程被识别');
  ai.inferLocation(d, { places: PLACES, members: MEMBERS, tasks: [] });
  eq(d.location, '北京出发', 'LOC-11 行程伪地点不被推断覆盖');
}

console.log('[6] 置信度隔离：推断不抬高 confidence');
{
  const withPlace = draft('接朵朵放学', { members: MEMBERS });
  withPlace.location = '实验小学';
  const inferred = draft('接朵朵放学', { members: MEMBERS });
  inferred.location = '实验小学';
  inferred.locationInferred = true;
  ok(ai.scoreConfidence(withPlace) > ai.scoreConfidence(inferred),
    'LOC-12 推断地点比显式地点置信度低 0.2');
  ok(ai.scoreConfidence(inferred) < 0.8, 'LOC-13 推断叠加仍 < 0.8，LLM 纠错不被关闭');
}

console.log('[7] 学校类可见性降级 + 幂等重建标记');
{
  const d = draft('接朵朵放学', { members: MEMBERS, visibility: 'family' });
  ai.inferLocation(d, { places: [PLACES[0]], members: MEMBERS, tasks: [] });
  eq(d.visibility, 'core_family', 'LOC-14 family 降为 core_family');
  // 模拟 LLM merge：清空地点标记后再过一次统一出口
  d.needsConfirm = d.needsConfirm.filter(function (x) { return x.indexOf('地点') !== 0; });
  ai.inferLocation(d, { places: [PLACES[0]], members: MEMBERS, tasks: [] });
  ok(d.needsConfirm.some(function (x) { return x.indexOf('地点为推断') === 0; }), 'LOC-15 二次出口幂等重建标记');
}

console.log('[8] LLM merge 清除推断标记');
{
  const base = draft('接朵朵放学', { members: MEMBERS });
  base.location = '实验小学';
  base.locationInferred = true;
  base.locationCandidates = [{ name: '七小' }];
  const merged = llm._mergeModel(base, { title: '接朵朵放学', location: '实验小学' },
    { members: MEMBERS }, 'test');
  eq(merged.locationInferred, false, 'LOC-16 模型给出地点后清推断标记');
  eq(merged.locationCandidates.length, 0, 'LOC-17 模型给出地点后清候选');
}

console.log('[9] 无地点库时不推断');
{
  const d = draft('接孩子放学', { members: MEMBERS });
  ai.inferLocation(d, { places: [], members: [], tasks: [] });
  eq(d.location, '', 'LOC-18 空数据源保持空');
  eq(d.locationInferred, false, 'LOC-19 无推断标记');
}

console.log('\n=== LOC PASS=' + pass + ' FAIL=' + fail + ' ===');
process.exit(fail ? 1 : 0);
