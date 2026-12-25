/**
 * utils/push.js — P1 订阅消息前端门面
 *
 * 关键约束：wx.requestSubscribeMessage 必须在用户 tap 的同步调用栈内触发，
 * 不能放在 Promise/异步回调里，否则微信不弹授权窗。
 *
 * 所有云函数依赖均为防御式：wx.cloud 不存在、云函数未部署、网络失败时
 * 静默降级，不影响 P0 端内提醒主流程（演示模式/单元测试同样安全）。
 */
const sub = require('./subscribe');

var _openidCache = '';

/**
 * 请求订阅授权（必须在 tap 同步栈内调用）。
 * @returns {Promise<boolean>} 用户是否同意
 */
function requestAuth() {
  return new Promise(function (resolve) {
    try {
      if (typeof wx === 'undefined' || typeof wx.requestSubscribeMessage !== 'function') {
        resolve(false);
        return;
      }
      wx.requestSubscribeMessage({
        tmplIds: [sub.CONFIG.templateId],
        success: function (res) {
          resolve(res && res[sub.CONFIG.templateId] === 'accept');
        },
        fail: function () { resolve(false); }
      });
    } catch (_) { resolve(false); }
  });
}

/**
 * 获取 openid（云函数 login），带缓存。
 * @returns {Promise<string>}
 */
function getOpenid() {
  return new Promise(function (resolve) {
    if (_openidCache) { resolve(_openidCache); return; }
    try {
      if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
        resolve('');
        return;
      }
      wx.cloud.callFunction({
        name: 'login',
        success: function (r) {
          var oid = (r && r.result && r.result.openid) || '';
          if (oid) _openidCache = oid;
          resolve(oid);
        },
        fail: function () { resolve(''); }
      });
    } catch (_) { resolve(''); }
  });
}

/**
 * 同步提醒计划到云端。
 * @param {Array} plans buildPlans 生成的计划
 * @returns {Promise<object>}
 */
function syncPlans(plans) {
  return new Promise(function (resolve) {
    if (!plans || !plans.length) { resolve({ ok: true, skipped: true }); return; }
    try {
      if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
        resolve({ ok: false, error: 'cloud unavailable' });
        return;
      }
      wx.cloud.callFunction({
        name: 'syncPlan',
        data: { action: 'upsert', plans: plans },
        success: function (r) { resolve((r && r.result) || { ok: false }); },
        fail: function (e) { resolve({ ok: false, error: String(e) }); }
      });
    } catch (_) { resolve({ ok: false }); }
  });
}

/**
 * 取消某任务的全部计划（完成/删除/改期时调用）。
 * 返回 Promise：改期场景需要等取消完成后再重建，避免旧计划跳过或覆盖新计划。
 * @param {string} taskId
 * @returns {Promise<boolean>}
 */
function cancelTask(taskId) {
  return new Promise(function (resolve) {
    try {
      if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
        resolve(false);
        return;
      }
      wx.cloud.callFunction({
        name: 'syncPlan',
        data: { action: 'cancelTask', taskId: String(taskId || '') },
        success: function () { resolve(true); },
        fail: function () { resolve(false); }
      });
    } catch (_) { resolve(false); }
  });
}

/**
 * 组合流程：异步部分（授权成功后调用）。
 * 生成计划 → 取 openid → 同步云端。
 * @param {object} task 任务对象（需含 id/title/dueAt/remind）
 * @param {object} remindModule
 */
function syncTaskPlans(task, remindModule) {
  return getOpenid().then(function (openid) {
    if (!openid) return { ok: false, error: 'no openid' };
    var plans = sub.buildPlans(task, remindModule, {
      now: Date.now(),
      openid: openid,
      enableP2Routing: sub.P2_CHANNEL_ENABLED
    });
    return syncPlans(plans);
  });
}

module.exports = {
  requestAuth: requestAuth,
  getOpenid: getOpenid,
  syncPlans: syncPlans,
  cancelTask: cancelTask,
  syncTaskPlans: syncTaskPlans
};
