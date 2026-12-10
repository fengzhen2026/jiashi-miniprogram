// 远端配置下发：回归用例（Node 模拟 wx / cloud.database，不依赖开发者工具）
// 校验点：
//  RC-01 云端读取 weather_key / weather_host 并写入本机缓存
//  RC-02 缓存有效期内不再请求云端
//  RC-03 云端失败且有过期缓存 → 沿用旧配置（stale-while-error）
//  RC-04 云端失败且无缓存 → 返回空配置，由天气模块降级公共源
//  RC-05 配置不完整（缺 host）→ 不缓存、不返回
//  RC-06 天气模块使用下发的 key/host 请求和风
//  RC-07 无下发配置 → 天气降级公共源
const storage = {};
const requests = [];
global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k]; },
  setStorageSync: function (k, v) { storage[k] = v; },
  removeStorageSync: function (k) { delete storage[k]; },
  request: function (o) {
    requests.push(o.url);
    let data = null;
    if (o.url.indexOf('/geo/v2/city/lookup') !== -1) {
      data = { code: '200', location: [{ id: '101010100' }] };
    } else if (o.url.indexOf('/v7/weather/now') !== -1) {
      data = { code: '200', now: { text: '晴', temp: '25', icon: '100' } };
    } else if (o.url.indexOf('api.vvhan.com') !== -1) {
      data = { success: true, data: { info: { type: '多云', high: '30' } } };
    }
    setTimeout(function () {
      if (o.success) o.success({ statusCode: 200, data: data });
    }, 0);
  },
  showToast: function () {},
  reLaunch: function () {},
  navigateTo: function () {},
  switchTab: function () {},
  setNavigationBarTitle: function () {},
  getSystemInfoSync: function () { return { platform: 'devtools' }; },
};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

// ---------- stub cloud.database.from('app_config') ----------
let dbResult = { data: [] };
let dbCalls = 0;
const fakeCloud = {
  database: {
    from: function (table) {
      dbCalls++;
      return {
        select: function () { return this; },
        in: function () { return Promise.resolve(dbResult); },
      };
    },
  },
};
const cloudPath = require.resolve('./utils/cloud');
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true, exports: { cloud: fakeCloud },
};

const rcPath = require.resolve('./utils/remote-config');
function freshModule() {
  delete require.cache[rcPath];
  return require('./utils/remote-config');
}

const GOOD = [
  { config_key: 'weather_key', value: 'K_FROM_CLOUD' },
  { config_key: 'weather_host', value: 'h.re.qweatherapi.com' },
];

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

(async function () {
  // RC-01 云端读取并缓存
  storage.jiashi_remote_config_v1 = '';
  dbCalls = 0;
  dbResult = { data: GOOD };
  let rc = freshModule();
  let cfg = await rc.getConfig();
  ok(cfg.weather_key === 'K_FROM_CLOUD' && cfg.weather_host === 'h.re.qweatherapi.com', 'RC-01a 读到云端下发的 key/host', JSON.stringify(cfg));
  ok(dbCalls === 1, 'RC-01b 触发一次云端查询');
  ok(!!storage.jiashi_remote_config_v1, 'RC-01c 写入本机缓存');

  // RC-02 缓存命中
  cfg = await rc.getConfig();
  ok(dbCalls === 1, 'RC-02 缓存有效期内不再请求云端', String(dbCalls));

  // RC-03 过期缓存 + 云端失败 → 沿用旧值
  const cached = JSON.parse(storage.jiashi_remote_config_v1);
  cached.fetchedAt = Date.now() - rc.TTL - 1000;
  storage.jiashi_remote_config_v1 = JSON.stringify(cached);
  rc = freshModule();
  dbResult = { error: { code: 'NETWORK' } };
  cfg = await rc.getConfig();
  ok(cfg.weather_key === 'K_FROM_CLOUD', 'RC-03 云端失败沿用过期缓存', JSON.stringify(cfg));

  // RC-04 无缓存 + 云端失败 → 空配置
  storage.jiashi_remote_config_v1 = '';
  rc = freshModule();
  cfg = await rc.getConfig();
  ok(cfg.weather_key === '' && cfg.weather_host === '', 'RC-04 无缓存且云端失败返回空配置', JSON.stringify(cfg));

  // RC-05 配置不完整
  storage.jiashi_remote_config_v1 = '';
  dbResult = { data: [{ config_key: 'weather_key', value: 'ONLY_KEY' }] };
  rc = freshModule();
  cfg = await rc.getConfig();
  ok(cfg.weather_key === '', 'RC-05a 缺 host 时不返回半套配置', JSON.stringify(cfg));
  ok(storage.jiashi_remote_config_v1 === '', 'RC-05b 缺 host 时不写缓存');

  // RC-06 天气模块使用下发配置
  storage.jiashi_remote_config_v1 = '';
  storage.jiashi_weather_cache_v1 = '';
  storage.jiashi_weather_geo_v1 = '';
  dbResult = { data: GOOD };
  rc = freshModule();
  let weatherPath = require.resolve('./utils/weather');
  delete require.cache[weatherPath];
  const weather = require('./utils/weather');
  requests.length = 0;
  const text = await weather.getWeather('北京');
  ok(text === '☀️ 晴 25°', 'RC-06a 和风数据解析正确（含图标）', String(text));
  ok(requests.some(function (u) { return u.indexOf('h.re.qweatherapi.com') !== -1 && u.indexOf('key=K_FROM_CLOUD') !== -1; }), 'RC-06b 请求使用下发的 host/key', JSON.stringify(requests));

  // RC-07 无配置 → 降级公共源
  storage.jiashi_remote_config_v1 = '';
  storage.jiashi_weather_cache_v1 = '';
  storage.jiashi_weather_geo_v1 = '';
  dbResult = { error: { code: 'NETWORK' } };
  rc = freshModule();
  delete require.cache[weatherPath];
  const weather2 = require('./utils/weather');
  requests.length = 0;
  const text2 = await weather2.getWeather('北京');
  ok(text2 === '⛅ 多云 30°', 'RC-07a 降级公共源仍返回天气（文字兜底图标）', String(text2));
  ok(requests.some(function (u) { return u.indexOf('api.vvhan.com') !== -1; }) && !requests.some(function (u) { return u.indexOf('qweatherapi') !== -1; }), 'RC-07b 未请求和风域名', JSON.stringify(requests));

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail > 0) process.exit(1);
})().catch(function (e) {
  console.log('FAIL 未捕获异常 → ' + (e && e.stack || e));
  process.exit(1);
});
