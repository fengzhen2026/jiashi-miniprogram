'use strict';

/**
 * 配置加载：全部来自环境变量，禁止在代码中硬编码 AppSecret / Token。
 */
function boolEnv(val) {
  return val === '1' || val === 'true' || val === 'TRUE' || val === 'yes';
}

function loadConfig(env) {
  var e = env || process.env || {};
  return {
    appId: e.WX_APPID || '',
    appSecret: e.WX_APPSECRET || '',
    token: e.WX_TOKEN || '',
    encodingAESKey: e.WX_ENCODING_AES_KEY || '',
    mpAppId: e.MP_APPID || 'wx1a2b2f660be76b30',
    subscribeTemplateId: e.WX_SUBSCRIBE_TEMPLATE_ID || '',
    port: Number(e.PORT || 8080),
    dataFile: e.DATA_FILE || './data/p2-store.json',
    aiWording: e.AI_WORDING || '',
    ipCidrs: (e.WECHAT_IP_CIDRS || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    killSwitch: {
      all: boolEnv(e.KILL_ALL),
      proactive: boolEnv(e.KILL_PROACTIVE),
      write: boolEnv(e.KILL_WRITE),
      query: boolEnv(e.KILL_QUERY)
    },
    // 与 P0 一致的免打扰策略：工作日 21:30–次日 07:30，周末 07:30–09:30
    quietHours: {
      weekdayStart: '21:30',
      weekdayEnd: '07:30',
      weekendStart: '07:30',
      weekendEnd: '09:30'
    }
  };
}

function validateConfig(cfg) {
  var missing = [];
  ['appId', 'appSecret', 'token', 'encodingAESKey'].forEach(function (k) {
    if (!cfg[k]) missing.push(k);
  });
  return { ok: missing.length === 0, missing: missing };
}

module.exports = { loadConfig: loadConfig, validateConfig: validateConfig, boolEnv: boolEnv };
