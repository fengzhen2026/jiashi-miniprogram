/**
 * _test_archive_hist.js — 已完成历史期次归档分组定向测试
 * 覆盖 utils/archive.js splitDone：系列聚合 / 最新一期平铺 / 更早期次归档 / 边界
 */
const archive = require('./utils/archive');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

function mk(id, seriesId, dueAt, extra) {
  return Object.assign({ id: id, title: '还房贷', state: 'done', viewType: 'done', seriesId: seriesId, dueAt: dueAt, createdAt: dueAt }, extra || {});
}
var D = 86400000;
var T0 = 1760000000000;

// 1. 三期同系列：最新一期平铺，前两期归档
var a = archive.splitDone([mk('h1', 's1', T0), mk('h2', 's1', T0 + 30 * D), mk('h3', 's1', T0 + 60 * D)]);
eq(a.current.length, 1, 'AR-01 最新 1 期留在平铺区');
eq(a.current[0].id, 'h3', 'AR-02 平铺的是 dueAt 最大的一期');
eq(a.archived.length, 2, 'AR-03 更早 2 期进入归档区');
eq(a.groups.length, 1, 'AR-04 归为 1 个系列');
eq(a.groups[0].count, 2, 'AR-05 归档计数 2');
eq(a.groups[0].items[0].id, 'h2', 'AR-06 归档内按 dueAt 倒序（次新在前）');
eq(a.groups[0].items[1].id, 'h1', 'AR-07 最旧在最后');
eq(a.groups[0].seriesId, 's1', 'AR-08 系列标识正确');

// 2. 单期系列不归档
var b = archive.splitDone([mk('x1', 's2', T0)]);
eq(b.current.length, 1, 'AR-09 单期仍在平铺区');
eq(b.archived.length, 0, 'AR-10 单期不产生归档');
eq(b.groups.length, 0, 'AR-11 单期不产生归档组');

// 3. 无 seriesId 的单次任务不归档
var c = archive.splitDone([mk('n1', '', T0), mk('n2', '', T0 + D)]);
eq(c.current.length, 2, 'AR-12 无 seriesId 全部留在平铺区');
eq(c.archived.length, 0, 'AR-13 无 seriesId 不归档');

// 4. 旧数据无 seriesId，用 periodKey 前缀兜底分组
var d = archive.splitDone([
  Object.assign(mk('p1', '', T0), { seriesId: '' }),
  Object.assign(mk('p2', '', T0 + 30 * D), { seriesId: '', periodKey: 's9:2026-02' }),
  Object.assign(mk('p3', '', T0 + 60 * D), { seriesId: '', periodKey: 's9:2026-03' }),
]);
eq(d.groups.length, 1, 'AR-14 periodKey 前缀兜底成组');
eq(d.groups[0].seriesId, 's9', 'AR-15 取 periodKey 冒号前缀为系列标识');
eq(d.archived.length, 1, 'AR-16 兜底分组：仅同组的更早期次归档');
eq(d.archived[0].id, 'p2', 'AR-16b 归档的是同系列旧期');
eq(d.current.some(function (t) { return t.id === 'p3'; }), true, 'AR-17 最新期次留在平铺');
eq(d.current.some(function (t) { return t.id === 'p1'; }), true, 'AR-18 无 periodKey 的首期原样留在平铺');

// 5. 非 done 状态不参与归档
var e = archive.splitDone([
  mk('r1', 's3', T0),
  Object.assign(mk('r2', 's3', T0 + 30 * D), { state: 'active', viewType: 'todo' }),
]);
eq(e.archived.length, 0, 'AR-19 未完成记录不归档');
eq(e.current.length, 2, 'AR-20 全部留在平铺区');

// 6. 多系列按最近活动排序
var f = archive.splitDone([
  mk('m1', 'A', T0), mk('m2', 'A', T0 + 30 * D),
  mk('m3', 'B', T0 + 10 * D), mk('m4', 'B', T0 + 90 * D),
]);
eq(f.groups.length, 2, 'AR-21 两个系列两个归档组');
eq(f.groups[0].seriesId, 'B', 'AR-22 最近活动系列排前');
eq(f.groups[1].seriesId, 'A', 'AR-23 较旧系列排后');

// 7. dueAt 相同按 createdAt 取新
var g = archive.splitDone([
  mk('t_a', 's5', T0, { createdAt: T0 + 5 }),
  mk('t_b', 's5', T0, { createdAt: T0 + 9 }),
]);
eq(g.current.length, 1, 'AR-24 同期取 1 条平铺');
eq(g.current[0].id, 't_b', 'AR-25 dueAt 相同取 createdAt 较新者');
eq(g.archived[0].id, 't_a', 'AR-26 较旧者归档');

// 8. 空输入安全
var h = archive.splitDone([]);
eq(h.current.length + h.archived.length + h.groups.length, 0, 'AR-27 空数组返回空结构');
var i2 = archive.splitDone();
eq(i2.current.length + i2.archived.length + i2.groups.length, 0, 'AR-28 undefined 安全');

// 9. 不丢数据：current + archived 与输入条数完全一致
var mix = [
  mk('z1', 'S', T0), mk('z2', 'S', T0 + D), mk('z3', 'S', T0 + 2 * D),
  mk('z4', '', T0 + 3 * D),
  Object.assign(mk('z5', 'S', T0 + 4 * D), { state: 'active', viewType: 'todo' }),
];
var j = archive.splitDone(mix);
eq(j.current.length + j.archived.length, mix.length, 'AR-29 归档后不丢数据');
eq(j.archived.map(function (t) { return t.id; }).sort().join(','), 'z1,z2', 'AR-30 归档集合正确（z1/z2 同系列先进组）');

// 10. 同标题不同系列不合并
var k = archive.splitDone([
  mk('k1', 'X', T0), mk('k2', 'X', T0 + D),
  mk('k3', 'Y', T0), mk('k4', 'Y', T0 + D),
]);
eq(k.groups.length, 2, 'AR-31 同标题不同 seriesId 各自成组');
ok(k.groups.every(function (gr) { return gr.title === '还房贷'; }), 'AR-32 组标题取系列标题');

console.log('');
console.log(`历史期次归档专项：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
