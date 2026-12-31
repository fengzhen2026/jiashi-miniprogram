// utils/task-amount.js —— 任务金额的本机存储（只写 wx 本机 storage，严禁上云）
// 键按演示/正式模式隔离：正式 jiashi_task_amounts_v1 / 演示 demo_task_amounts_v1。
// 结构：
//   { tasks:  { [taskId]:   { amount, updatedAt } },   // 本期金额（回执预填 / 本期留痕）
//     series: { [seriesId]: { amount, updatedAt } } }  // 周期系列模板（下期默认继承）
// 删除任务时只删 tasks 记录（series 模板保留给后续期次）；清空需调用 clearAll。

var KEY_LIVE = 'jiashi_task_amounts_v1';
var KEY_DEMO = 'demo_task_amounts_v1';
var MODE_KEY = 'jiashi_mode_v1';

function isDemo() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return false;
    return wx.getStorageSync(MODE_KEY) === 'demo';
  } catch (e) { return false; }
}

function key() { return isDemo() ? KEY_DEMO : KEY_LIVE; }

function load() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return { tasks: {}, series: {} };
    var raw = wx.getStorageSync(key());
    if (raw && typeof raw === 'object' && raw.tasks && raw.series) return raw;
    return { tasks: {}, series: {} };
  } catch (e) { return { tasks: {}, series: {} }; }
}

function save(data) {
  try {
    if (typeof wx === 'undefined' || !wx.setStorageSync) return;
    wx.setStorageSync(key(), data || { tasks: {}, series: {} });
  } catch (e) {}
}

// 写入本期金额；seriesId 缺省沿用 taskId，使下期能继承本系列金额模板
function setAmount(taskId, amount, seriesId) {
  if (!taskId) return;
  var n = Number(amount) || 0;
  var data = load();
  if (n > 0) {
    var rec = { amount: n, updatedAt: Date.now() };
    data.tasks[String(taskId)] = rec;
    data.series[String(seriesId || taskId)] = rec;
  } else {
    delete data.tasks[String(taskId)];
  }
  save(data);
}

function getAmount(taskId) {
  if (!taskId) return 0;
  var r = load().tasks[String(taskId)];
  return r && r.amount ? Number(r.amount) : 0;
}

// 周期系列金额模板：新一期没有独立金额时作为默认值
function getSeriesAmount(seriesId) {
  if (!seriesId) return 0;
  var r = load().series[String(seriesId)];
  return r && r.amount ? Number(r.amount) : 0;
}

// 本期金额优先，缺失时回落系列模板
function resolveAmount(task) {
  if (!task) return 0;
  return getAmount(task.id) || getSeriesAmount(task.seriesId || task.id);
}

function setSeriesAmount(seriesId, amount) {
  if (!seriesId) return;
  var n = Number(amount) || 0;
  if (n <= 0) return;
  var data = load();
  data.series[String(seriesId)] = { amount: n, updatedAt: Date.now() };
  save(data);
}

// 删除任务时连删本期金额（系列模板保留）
function removeAmount(taskId) {
  if (!taskId) return;
  var data = load();
  delete data.tasks[String(taskId)];
  save(data);
}

function clearAll() {
  save({ tasks: {}, series: {} });
}

module.exports = {
  setAmount: setAmount,
  getAmount: getAmount,
  getSeriesAmount: getSeriesAmount,
  setSeriesAmount: setSeriesAmount,
  resolveAmount: resolveAmount,
  removeAmount: removeAmount,
  clearAll: clearAll
};
