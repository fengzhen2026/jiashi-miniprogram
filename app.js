// applicationId 取自 .wbapp_I7rd14XmQbKpToBLKi7toD.genie 的 appId。
// 原为占位符 __WORKBUDDY_APPLICATION_ID__，真机预览时不会被替换，导致埋点初始化静默失败（被 catch 吞掉）。
const ANALYTICS_APP_ID = 'wbapp_I7rd14XmQbKpToBLKi7toD';
try {
  require('@tencent-ai/workbuddy-analytics').init({ applicationId: ANALYTICS_APP_ID });
} catch (_) {}

// P1 订阅消息推送：初始化微信云开发（失败不影响主流程，端内提醒照常可用）
try {
  if (typeof wx !== 'undefined' && typeof wx.cloud !== 'undefined') {
    wx.cloud.init({
      env: 'jiashi-remind-d2gywufep3e482c55',
      traceUser: false
    });
  }
} catch (_) {}

App({
  globalData: {
    appName: '家事回声',
    familyName: '我的家',
  },
});
