// utils/quota.js —— 额度快照（B 类状态数值）：只写本机 storage，严禁上云。
// 产品口径：
//   1) 额度是“需要定期核对的数值”，不是待办；快照与条目 id 绑定，仅存本机（正式/演示隔离）。
//   2) 阈值提示在首页 onShow 本地扫描：剩余/总额 < 阈值 → 提醒；数值异常先拦截。
//   3) 快照过期（now - updatedAt > 复核周期 + 7 天宽限，无周期兜底 30 天）只提示「该更新额度了」，
//      不报低余额预警，避免旧数值长期高亮误导。

var KEY_LIVE = 'jiashi_quota_v1';
var KEY_DEMO = 'demo_quota_v1';
var MODE_KEY = 'jiashi_mode_v1';
var DAY = 86400000;

var QUOTA_TITLE_RE = /额度|信用卡|白条|花呗|余额|信贷/;
var DEFAULT_THRESHOLD = 20;   // 默认剩余阈值 20%
var STALE_DAYS_DEFAULT = 30;  // 无复核周期时的过期天数
var GRACE_DAYS = 7;           // 复核周期宽限

function isDemo() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return false;
    return wx.getStorageSync(MODE_KEY) === 'demo';
  } catch (e) { return false; }
}

function key() { return isDemo() ? KEY_DEMO : KEY_LIVE; }

function load() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return { items: {} };
    var raw = wx.getStorageSync(key());
    if (raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object') return raw;
    return { items: {} };
  } catch (e) { return { items: {} }; }
}

function saveRaw(data) {
  try {
    if (typeof wx === 'undefined' || !wx.setStorageSync) return;
    wx.setStorageSync(key(), data || { items: {} });
  } catch (e) {}
}

// 名称命中额度类关键词 → 允许记录额度快照，并强制 secretLocal（与家记 isSecretTitle 共用）
function isQuotaTitle(title) {
  return QUOTA_TITLE_RE.test(String(title || ''));
}

// 数值边界校验：总额度 > 0；0 ≤ 剩余 ≤ 总额度；阈值 1–99
function validate(rec) {
  var r = rec || {};
  var total = Number(r.total);
  var remaining = Number(r.remaining);
  var thRaw = (r.thresholdPct === '' || r.thresholdPct === undefined || r.thresholdPct === null)
    ? DEFAULT_THRESHOLD : Number(r.thresholdPct);
  if (r.total === '' || r.total === undefined || r.total === null || !isFinite(total) || total <= 0) {
    return { ok: false, code: 'TOTAL', message: '总额度需为大于 0 的数字' };
  }
  if (r.remaining === '' || r.remaining === undefined || r.remaining === null || !isFinite(remaining) || remaining < 0 || remaining > total) {
    return { ok: false, code: 'REMAINING', message: '剩余额度需在 0 与总额度之间' };
  }
  if (!isFinite(thRaw) || thRaw < 1 || thRaw > 99) {
    return { ok: false, code: 'THRESHOLD', message: '提醒阈值需在 1%–99% 之间' };
  }
  return {
    ok: true,
    total: total,
    remaining: remaining,
    thresholdPct: Math.round(thRaw),
  };
}

// 写入/更新快照；校验失败返回 { ok:false }，不落库
function save(itemId, rec, title, extra) {
  if (!itemId) return { ok: false, code: 'ID', message: '缺少条目' };
  var v = validate(rec);
  if (!v.ok) return v;
  var data = load();
  var prev = data.items[String(itemId)] || {};
  var ex = extra || {};
  var reviewDays = Number(ex.reviewDays);
  if (!isFinite(reviewDays) || reviewDays <= 0) reviewDays = Number(prev.reviewDays) || 0;
  var reviewTaskId = ex.reviewTaskId !== undefined ? String(ex.reviewTaskId || '') : String(prev.reviewTaskId || '');
  data.items[String(itemId)] = {
    itemId: String(itemId),
    title: String(title || prev.title || ''),
    total: v.total,
    remaining: v.remaining,
    thresholdPct: v.thresholdPct,
    reviewDays: reviewDays,
    reviewTaskId: reviewTaskId,
    updatedAt: Number(ex.updatedAt) || Date.now(),
  };
  saveRaw(data);
  return { ok: true, record: data.items[String(itemId)] };
}

function get(itemId) {
  if (!itemId) return null;
  return load().items[String(itemId)] || null;
}

function remove(itemId) {
  if (!itemId) return;
  var data = load();
  if (data.items[String(itemId)]) {
    delete data.items[String(itemId)];
    saveRaw(data);
  }
}

function all() {
  var items = load().items;
  return Object.keys(items).map(function (k) { return items[k]; });
}

// 过期阈值：有复核周期 → 周期天数 + 7 天宽限；无周期兜底 30 天
function staleLimit(rec) {
  var d = Number(rec && rec.reviewDays) || 0;
  return d > 0 ? d + GRACE_DAYS : STALE_DAYS_DEFAULT;
}

// 单条判定：status = ok / low / stale（stale 优先于 low：过期快照不报低余额）
function evaluate(rec, now) {
  if (!rec || !rec.total) return null;
  var ts = now || Date.now();
  var ageDays = Math.max(0, Math.floor((ts - (Number(rec.updatedAt) || 0)) / DAY));
  var limit = staleLimit(rec);
  var stale = ageDays > limit;
  var ratioPct = Math.round((Number(rec.remaining) || 0) / Number(rec.total) * 1000) / 10;
  var thresholdPct = Number(rec.thresholdPct) || DEFAULT_THRESHOLD;
  // 过期快照不参与低余额判定：先判 stale，避免旧数值长期高亮误导
  var low = !stale && ratioPct < thresholdPct;
  var status = stale ? 'stale' : (low ? 'low' : 'ok');
  var message = '';
  if (status === 'low') {
    message = '剩余 ' + ratioPct + '% · 低于 ' + thresholdPct + '% 阈值';
  } else if (status === 'stale') {
    message = '快照更新于 ' + ageDays + ' 天前 · 该更新额度了';
  }
  return {
    itemId: rec.itemId,
    title: rec.title || '',
    status: status,
    stale: stale,
    low: low,
    ageDays: ageDays,
    limitDays: limit,
    ratioPct: ratioPct,
    thresholdPct: thresholdPct,
    message: message,
  };
}

// 首页本地扫描：只输出需要露出的告警；低余额优先于待更新，同级按剩余比例升序
function scan(now) {
  var list = all().map(function (r) { return evaluate(r, now); }).filter(function (r) {
    return r && r.status !== 'ok';
  });
  list.sort(function (a, b) {
    var aw = a.status === 'low' ? 0 : 1;
    var bw = b.status === 'low' ? 0 : 1;
    if (aw !== bw) return aw - bw;
    if (a.status === 'low') return a.ratioPct - b.ratioPct;
    return b.ageDays - a.ageDays;
  });
  var lowCount = 0;
  var staleCount = 0;
  list.forEach(function (r) { if (r.status === 'low') lowCount++; else staleCount++; });
  return {
    alerts: list,
    lowCount: lowCount,
    staleCount: staleCount,
    first: list[0] || null,
    extra: list.length > 1 ? list.length - 1 : 0,
  };
}

function clearAll() { saveRaw({ items: {} }); }

module.exports = {
  isQuotaTitle: isQuotaTitle,
  validate: validate,
  save: save,
  get: get,
  remove: remove,
  all: all,
  staleLimit: staleLimit,
  evaluate: evaluate,
  scan: scan,
  clearAll: clearAll,
  DEFAULT_THRESHOLD: DEFAULT_THRESHOLD,
  STALE_DAYS_DEFAULT: STALE_DAYS_DEFAULT,
  GRACE_DAYS: GRACE_DAYS,
};
