// 家序 · 记忆页轻量本地指标（P0 验收用，零网络请求）
// 存储 key：jiashi_memory_metrics_v1；跨天自动清零。
// Node 测试环境无 wx 时退化为内存计数，保证单测可断言。

const STORAGE_KEY = 'jiashi_memory_metrics_v1';

function todayStr(now) {
  const d = new Date(typeof now === 'number' ? now : Date.now());
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

function emptyDay(dateStr) {
  return {
    date: dateStr,
    pageViews: 0,
    memViews: 0,
    relViews: 0,
    drawerOpens: 0,
    jumps: 0,
    jumpFromRel: 0,
  };
}

let memFallback = null;

function hasWxStorage() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function' && typeof wx.setStorageSync === 'function';
}

function readRaw() {
  if (hasWxStorage()) {
    try { return wx.getStorageSync(STORAGE_KEY) || null; } catch (e) { return null; }
  }
  return memFallback;
}

function writeRaw(val) {
  if (hasWxStorage()) {
    try { wx.setStorageSync(STORAGE_KEY, val); } catch (e) { /* ignore */ }
    return;
  }
  memFallback = val;
}

function readToday(now) {
  const today = todayStr(now);
  const raw = readRaw();
  if (!raw || typeof raw !== 'object' || raw.date !== today) return emptyDay(today);
  const base = emptyDay(today);
  Object.keys(base).forEach(function (k) {
    if (k !== 'date') base[k] = Number(raw[k]) || 0;
  });
  return base;
}

function bump(field, delta, now) {
  if (['pageViews', 'memViews', 'relViews', 'drawerOpens', 'jumps', 'jumpFromRel'].indexOf(field) < 0) return readToday(now);
  const cur = readToday(now);
  cur[field] += (typeof delta === 'number' ? delta : 1);
  writeRaw(cur);
  return cur;
}

function round(n, digits) {
  const p = Math.pow(10, digits);
  return Math.round(n * p) / p;
}

function summary(now) {
  const d = readToday(now);
  const tabTotal = d.memViews + d.relViews;
  return {
    date: d.date,
    pageViews: d.pageViews,
    memViews: d.memViews,
    relViews: d.relViews,
    drawerOpens: d.drawerOpens,
    jumps: d.jumps,
    jumpFromRel: d.jumpFromRel,
    // 口径：关系 tab 浏览占比 = relViews / (memViews + relViews)
    relTabSwitchRate: tabTotal > 0 ? round(d.relViews / tabTotal, 4) : 0,
    // 口径：每次页面访问打开抽屉的平均次数
    drawerOpenRate: d.pageViews > 0 ? round(d.drawerOpens / d.pageViews, 4) : 0,
    // 口径：每次抽屉会话的平均继续跳转次数
    avgJumps: d.drawerOpens > 0 ? round(d.jumps / d.drawerOpens, 2) : 0,
  };
}

// 业务语义封装（页面层直接调用，避免散落字段名）
function recordPageView(now) { return bump('pageViews', 1, now); }
function recordTabView(tab, now) { return bump(tab === 'rel' ? 'relViews' : 'memViews', 1, now); }
function recordDrawerOpen(now) { return bump('drawerOpens', 1, now); }
function recordJump(fromRel, now) {
  const cur = bump('jumps', 1, now);
  if (fromRel) bump('jumpFromRel', 1, now);
  return cur;
}

function resetForTest() {
  memFallback = null;
  if (hasWxStorage()) {
    try { wx.removeStorageSync(STORAGE_KEY); } catch (e) { /* ignore */ }
  }
}

module.exports = {
  STORAGE_KEY: STORAGE_KEY,
  bump: bump,
  summary: summary,
  recordPageView: recordPageView,
  recordTabView: recordTabView,
  recordDrawerOpen: recordDrawerOpen,
  recordJump: recordJump,
  _resetForTest: resetForTest,
};
