/**
 * utils/amount-history.js — 家庭档案 · 金额修改记录（仅本机，不上云）
 *
 * 设计口径（2026-12-31 最终方案）：
 *  - 修改记录跟随金额走：金额在哪它在哪。金额只落本机（jiashi_archive_amount_v1），
 *    因此修改记录同样只落本机新键 jiashi_archive_amount_hist_v1，任何写入路径都不上云。
 *  - 可见性 = 仅自己可见（与金额一致）：家人看不到金额，也看不到你改过金额。
 *    将来若立项「金额清单共享」，修改记录随金额一并上云；禁止单独把记录上云（可见性倒挂）。
 *  - 只记「编辑」：create 首次录入不记；from<=0（本机无旧值，如换设备）、from===to 不记。
 *  - 演示模式不记（demo 金额本来就只在本机示例键里，且退出演示全清）。
 *  - 每条记录最多保留 KEEP=10 条变更（新→旧），超出丢最旧。
 *  - 清理时机与本机金额键一致：软删保留，硬删降级 / 彻底删除 / 过期清理时随金额键一并清
 *    （gift-store.removeAmount 与 bill-store.clearLocal 内部调用 clear）。
 *
 * 存储结构：{ 'g:12': [{ f: 200, t: 300, at: 1730000000000 }], 'b:3': [...] }
 *   f=旧金额, t=新金额（元，两位小数），at=变更时间戳(ms)；数组新条目在前。
 */
'use strict';

const KEY_HIST = 'jiashi_archive_amount_hist_v1';
const MODE_KEY = 'jiashi_mode_v1';
const KEEP = 10;

function isDemoMode() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return false;
    return wx.getStorageSync(MODE_KEY) === 'demo';
  } catch (e) { return false; }
}

function readMap() {
  try {
    const raw = wx.getStorageSync(KEY_HIST);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    return {};
  } catch (e) { return {}; }
}

function writeMap(map) {
  try { wx.setStorageSync(KEY_HIST, map || {}); return true; } catch (e) { return false; }
}

function round2(n) { return Math.round(Number(n) * 100) / 100; }

/**
 * 记一次金额变更。返回是否真正写入。
 * 不记的条件：演示模式 / id 为空 / 旧值 <=0（本机无旧值，换设备后第一次录入）/ 新值 <=0（清空金额）/ 旧新相同。
 */
function record(kind, id, fromVal, toVal) {
  if (isDemoMode()) return false;
  const k = String(id == null ? '' : id).trim();
  if (!k) return false;
  const from = round2(fromVal);
  const to = round2(toVal);
  if (!isFinite(from) || from <= 0) return false;
  if (!isFinite(to) || to <= 0 || from === to) return false;
  const map = readMap();
  const key = (kind || 'g') + ':' + k;
  const arr = Array.isArray(map[key]) ? map[key] : [];
  arr.unshift({ f: from, t: to, at: Date.now() });
  map[key] = arr.slice(0, KEEP);
  return writeMap(map);
}

/** 某条记录的修改记录（新→旧）；无记录返回 [] */
function list(kind, id) {
  const k = String(id == null ? '' : id).trim();
  if (!k) return [];
  const map = readMap();
  const arr = map[(kind || 'g') + ':' + k];
  return Array.isArray(arr) ? arr.slice() : [];
}

/** 清掉某条记录的修改历史（随本机金额键的销毁路径一起调用）；无则不动 */
function clear(kind, id) {
  const k = String(id == null ? '' : id).trim();
  if (!k) return false;
  const map = readMap();
  const key = (kind || 'g') + ':' + k;
  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  delete map[key];
  return writeMap(map);
}

module.exports = {
  record: record,
  list: list,
  clear: clear,
  isDemoMode: isDemoMode,
  KEEP: KEEP,
  KEY: KEY_HIST,
};
