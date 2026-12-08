// 家序 · 云服务客户端（单一实例）
// 配置来自 workbuddy_cloud_service 激活返回的 publicConfig。
// 小程序无 location.origin，endpoint 必须显式传入。

const { createMiniProgramWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram')
const { createDiagnosticWx } = require('./workbuddy-cloud-diagnostics')

const PUBLIC_CONFIG = {
  endpoint: 'https://mp-api.app.workbuddy.host',
  publishableKey: 'wbpk_I7rd14XmQbKpToBLKi7toD_Is9tW6t3gP1Zw8KMIeeViigjSHJ0kYdr',
  workBuddyOAuthClientId: 'cb_jq6QyEPkOkJXPcpz0JxS_wbapp_I7rd14XmQbKpToBLKi7toD',
};

const cloud = createMiniProgramWorkBuddyCloud({
  endpoint: PUBLIC_CONFIG.endpoint,
  publishableKey: PUBLIC_CONFIG.publishableKey,
  workBuddyOAuthClientId: PUBLIC_CONFIG.workBuddyOAuthClientId,
  wx: createDiagnosticWx(wx),
});

module.exports = { cloud };
