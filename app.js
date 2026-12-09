// applicationId 取自 .wbapp_I7rd14XmQbKpToBLKi7toD.genie 的 appId。
// 原为占位符 __WORKBUDDY_APPLICATION_ID__，真机预览时不会被替换，导致埋点初始化静默失败（被 catch 吞掉）。
const ANALYTICS_APP_ID = 'wbapp_I7rd14XmQbKpToBLKi7toD';
try {
  require('@tencent-ai/workbuddy-analytics').init({ applicationId: ANALYTICS_APP_ID });
} catch (_) {}

App({
  globalData: {
    appName: '家序',
    familyName: '我的家',
  },
});
