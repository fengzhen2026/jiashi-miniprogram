/**
 * utils/archive.js — 已完成历史期次归档分组（纯函数，零 wx 依赖）
 *
 * 背景：周期任务（还贷款 / 还信用卡）每完成一期就多一条 done 记录，
 * 「已完成」列表平铺会随期数无界增长。本模块按 seriesId 把这些记录
 * 聚合：每个系列只保留最新 1 期在「已完成」平铺，更早期次归入「历史期次」折叠区。
 *
 * 约定：
 *   - 不删数据、不改云端结构，各端按同一规则本地推断，结果天然一致
 *   - 无 seriesId（且无 periodKey）的单次任务保持原样，不归档
 *   - 非 done 状态的记录（如重开后变回 active）不参与聚合，原样留在 current
 *   - 期次计数 = 实际记录到的期次（逾期跳过的中间期不补编号）
 */

/** 取系列标识：优先 seriesId；旧数据无 seriesId 时用 periodKey 的冒号前缀兜底 */
function seriesIdOf(t) {
  if (!t) return '';
  if (t.seriesId) return String(t.seriesId);
  var pk = String(t.periodKey || t.period_key || '');
  var i = pk.indexOf(':');
  return i > 0 ? pk.slice(0, i) : '';
}

function isDone(t) {
  return !!t && (t.state === 'done' || t.viewType === 'done');
}

/**
 * 把已完成列表拆成「平铺区」与「归档区」。
 * @param {Array<object>} tasks 已完成列表（scope=done 的 filtered）
 * @returns {{current: Array, archived: Array, groups: Array<{seriesId, title, count, latestDueAt, items}>}}
 */
function splitDone(tasks) {
  var list = Array.isArray(tasks) ? tasks : [];
  var bySid = {};
  var sidOrder = [];
  list.forEach(function (t) {
    if (!isDone(t)) return;
    var sid = seriesIdOf(t);
    if (!sid) return;
    if (!bySid[sid]) { bySid[sid] = []; sidOrder.push(sid); }
    bySid[sid].push(t);
  });

  var archivedIds = {};
  var groups = [];
  sidOrder.forEach(function (sid) {
    var arr = bySid[sid].slice().sort(function (a, b) {
      var d = (Number(b.dueAt) || 0) - (Number(a.dueAt) || 0);
      if (d) return d;
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
    if (arr.length <= 1) return; // 仅 1 期：留在平铺区，不产生归档
    var rest = arr.slice(1);
    rest.forEach(function (t) { archivedIds[String(t.id)] = true; });
    groups.push({
      seriesId: sid,
      title: arr[0].title || rest[0].title || '',
      count: rest.length,
      latestDueAt: Number(arr[0].dueAt) || 0,
      items: rest,
    });
  });
  // 最近有活动的系列排前面
  groups.sort(function (a, b) { return b.latestDueAt - a.latestDueAt; });

  var current = [];
  var archived = [];
  list.forEach(function (t) {
    if (t && archivedIds[String(t.id)]) archived.push(t);
    else current.push(t);
  });
  return { current: current, archived: archived, groups: groups };
}

module.exports = {
  splitDone: splitDone,
  seriesIdOf: seriesIdOf,
};
