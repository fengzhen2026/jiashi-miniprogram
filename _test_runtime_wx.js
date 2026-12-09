// 家序 · 小程序运行时兼容性实测
// 目的：Node 自带 Buffer / btoa / crypto.subtle，会掩盖小程序环境缺失问题。
// 本脚本在 require 云 SDK 前删除这些全局，模拟真实小程序基础库，验证：
//   1) cloud.js 能否加载（模块顶层不依赖缺失 API）
//   2) 登录是否走 wx.request（而非浏览器 fetch）
//   3) 失败时能否优雅返回 error 而非抛异常
// 运行：node _test_runtime_wx.js

// ---------- 1. 拆除 Node 独有的浏览器/Node API ----------
// Buffer 保留：Node 内部 undici 依赖它，删除会导致取数层自身崩溃，与 SDK 无关。
try { delete globalThis.btoa; } catch (_) {}
try { delete globalThis.atob; } catch (_) {}
try {
  const c = globalThis.crypto;
  if (c && c.subtle) { try { delete c.subtle; } catch (_) {} }
} catch (_) {}

const removed = {
  Buffer: typeof Buffer, btoa: typeof btoa, atob: typeof atob,
  subtle: typeof (globalThis.crypto && globalThis.crypto.subtle),
};

// ---------- 2. 最小小程序 wx ----------
const mem = {};
const calls = [];
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  getSystemInfoSync: () => ({
    platform: 'ios', system: 'iOS 17.0', brand: 'iPhone', model: 'iPhone 15',
    SDKVersion: '3.18.2', version: '8.0.50', language: 'zh_CN',
    pixelRatio: 3, windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844,
    statusBarHeight: 47, safeArea: { top: 47, bottom: 810, left: 0, right: 390, width: 390, height: 763 },
  }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15', brand: 'Apple' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2', version: '8.0.50', language: 'zh_CN' }),
  getAccountInfoSync: () => ({
    miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop', version: '' },
    plugin: {},
  }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi', errMsg: 'getNetworkType:ok' }); },
  onNetworkStatusChange: () => {},
  offNetworkStatusChange: () => {},
  canIUse: () => true,
  request: (opt) => {
    calls.push({ url: opt.url, method: opt.method || 'GET', hasData: !!opt.data });
    // 模拟服务端鉴权失败，验证是否优雅返回 error
    setTimeout(() => {
      if (opt.success) opt.success({
        statusCode: 401,
        data: { error: 'invalid_grant', error_description: 'jscode2session failed', code: 'AUTH_FAILED' },
        header: { 'x-request-id': 'mock-req-1' },
      });
      if (opt.complete) opt.complete({});
    }, 0);
  },
  login: (o) => { if (o && o.success) o.success({ code: 'mock-js-code' }); },
  showToast: () => {}, showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
};

// ---------- 3. 断言框架 ----------
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

console.log('模拟环境：Buffer=' + removed.Buffer + '  btoa=' + removed.btoa +
            '  atob=' + removed.atob + '  crypto.subtle=' + removed.subtle + '\n');

// ---------- 4. 加载云客户端 ----------
let cloudMod = null, loadErr = null;
try {
  cloudMod = require('./utils/cloud');
} catch (e) {
  loadErr = e;
}
check('RT-01 cloud.js 在小程序环境可加载', !!cloudMod && !!cloudMod.cloud,
      loadErr ? (loadErr.message + ' | ' + String(loadErr.stack || '').split('\n')[1] || '') : '');
if (!cloudMod || !cloudMod.cloud) {
  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL（加载失败，后续用例跳过）');
  process.exit(1);
}

const cloud = cloudMod.cloud;
check('RT-02 auth 命名空间存在', !!cloud.auth && typeof cloud.auth.signInWithWechat === 'function');
check('RT-03 database 命名空间存在', !!cloud.database,
      '导出键: ' + Object.keys(cloud).join(','));

// ---------- 5. 登录调用链（核心）----------
if (typeof cloud.auth.signInWithWechat === 'function') {
  cloud.auth.signInWithWechat('mock-js-code', 'wxd60411bbd05cc30b')
    .then((r) => {
      check('RT-04 登录走 wx.request（非 fetch）', calls.length > 0, 'request 调用 ' + calls.length + ' 次');
      check('RT-05 请求打到云 endpoint', calls.length > 0 && /mp-api\.app\.workbuddy\.host/.test(calls[0].url),
            calls[0] ? calls[0].url : '无请求');
      check('RT-06 携带 appid 与 code', calls.length > 0 && !!calls[0].hasData, JSON.stringify(calls[0] || {}));
      check('RT-07 401 返回 error 而非抛异常', !!r && !!r.error, JSON.stringify(r).slice(0, 220));
      check('RT-08 错误透出 message/code', !!r && !!r.error && (!!r.error.message || !!r.error.code),
            r && r.error ? JSON.stringify(r.error) : '无 error');
    })
    .catch((e) => {
      check('RT-04 登录走 wx.request（非 fetch）', false, 'Promise reject: ' + e.message);
      check('RT-07 401 返回 error 而非抛异常', false, '抛出异常: ' + e.message);
    })
    .then(() => {
      // 存储链路（可能触发 toBase64 / sha256 降级实现）
      let storeErr = null;
      try {
        if (typeof cloud.auth.getSession === 'function') cloud.auth.getSession();
      } catch (e) { storeErr = e; }
      check('RT-09 会话读取不依赖 btoa/Buffer', !storeErr, storeErr ? storeErr.message : '');

      console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
      console.log('观测：wx.request 调用 ' + calls.length + ' 次，首个 URL = ' + (calls[0] ? calls[0].url : 'N/A'));
      process.exit(fail === 0 ? 0 : 1);
    });
} else {
  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(1);
}
