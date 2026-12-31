/**
 * utils/p2-client.js — 小程序 ↔ P2 服务端安全通道
 *
 * 密钥不落小程序端：统一经云函数 p2Proxy 转发并签名（P2_API_BASE / P2_API_SECRET
 * 存云函数环境变量）。云函数未部署或服务端未配置时静默降级，不影响 P0/P1 主流程。
 */
function call(path, body) {
  return new Promise(function (resolve) {
    try {
      if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
        resolve({ ok: false, error: 'cloud unavailable' });
        return;
      }
      wx.cloud.callFunction({
        name: 'p2Proxy',
        data: { path: path, body: body || {} },
        success: function (r) { resolve((r && r.result) || { ok: false, error: 'empty result' }); },
        fail: function (e) { resolve({ ok: false, error: String(e && e.errMsg || e) }); }
      });
    } catch (_) { resolve({ ok: false, error: 'exception' }); }
  });
}

function getDraft(draftId, unionId) {
  if (!draftId || !unionId) return Promise.resolve({ ok: false, error: 'missing params' });
  return call('/api/draft/get', { draft_id: String(draftId), union_id: String(unionId) });
}

function confirmDraft(draftId, unionId) {
  if (!draftId || !unionId) return Promise.resolve({ ok: false, error: 'missing params' });
  return call('/api/draft/confirmed', { draft_id: String(draftId), union_id: String(unionId) });
}

function syncMirror(unionId, records, full) {
  if (!unionId || !Array.isArray(records)) return Promise.resolve({ ok: false, error: 'missing params' });
  return call('/api/mirror/sync', { union_id: String(unionId), records: records, full: !!full });
}

function bind(info) {
  if (!info || !info.union_id) return Promise.resolve({ ok: false, error: 'missing union_id' });
  return call('/api/bind', info);
}

function reportQuota(unionId, category, remain) {
  if (!unionId) return Promise.resolve({ ok: false, error: 'missing union_id' });
  return call('/api/subscribe/quota', { union_id: String(unionId), category: category || 'default', remain: remain });
}

module.exports = {
  call: call,
  getDraft: getDraft,
  confirmDraft: confirmDraft,
  syncMirror: syncMirror,
  bind: bind,
  reportQuota: reportQuota,
  stashHomePrefill: stashHomePrefill,
  consumeHomePrefill: consumeHomePrefill
};

/**
 * P2 家记草稿分流：collect → jiacang 的预填数据通道。
 * 不走 URL 参数：信息类 value 属敏感内容，且 JSON 编码后长度不可控。
 * 优先 app.globalData；测试/无 App 环境降级 wx storage；读后即清（一次性消费）。
 */
var HOME_PREFILL_KEY = 'jiashi_p2_home_prefill';

function stashHomePrefill(prefill) {
  if (!prefill) return;
  try {
    if (typeof getApp === 'function') {
      var app = getApp();
      if (app && app.globalData) { app.globalData[HOME_PREFILL_KEY] = prefill; return; }
    }
  } catch (_) { /* 降级走 storage */ }
  try { wx.setStorageSync(HOME_PREFILL_KEY, prefill); } catch (_) {}
}

function consumeHomePrefill() {
  try {
    if (typeof getApp === 'function') {
      var app = getApp();
      if (app && app.globalData && app.globalData[HOME_PREFILL_KEY]) {
        var p = app.globalData[HOME_PREFILL_KEY];
        app.globalData[HOME_PREFILL_KEY] = null;
        return p;
      }
    }
  } catch (_) { /* 降级走 storage */ }
  var s = null;
  try { s = wx.getStorageSync(HOME_PREFILL_KEY) || null; } catch (_) {}
  if (s) { try { wx.removeStorageSync(HOME_PREFILL_KEY); } catch (_) {} }
  return s;
}
