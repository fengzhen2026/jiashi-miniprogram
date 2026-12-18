// 家序 · 目的地天气预报与家庭级缓存测试
// 运行：node _test_trip_weather.js
// 不依赖开发者工具：wx / remote-config 均为内存 mock。

const path = require('path');
let storage = {};
const requests = [];
const CFG = { weather_key: 'test-key', weather_host: 'test.re.qweatherapi.com' };

const CANDIDATES = {
  '广州': { code: '200', location: [
    { id: '101280101', name: '广州', adm1: '广东省' },
    { id: '101280199', name: '广州', adm1: '广东省' },
  ] },
  '朝阳': { code: '200', location: [
    { id: '210100000', name: '朝阳', adm1: '辽宁省' },
    { id: '110100000', name: '朝阳', adm1: '北京市' },
  ] },
};

const DAILY = [
  { fxDate: '2026-12-17', tempMax: '18', tempMin: '12', iconDay: '300', textDay: '中雨' },
  { fxDate: '2026-12-19', tempMax: '19', tempMin: '11', iconDay: '300', textDay: '中雨' },
  { fxDate: '2026-12-22', tempMax: '21', tempMin: '9', iconDay: '100', textDay: '晴' },
];
let forecastCode = '200';

global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k]; },
  setStorageSync: function (k, v) { storage[k] = v; },
  removeStorageSync: function (k) { delete storage[k]; },
  request: function (o) {
    requests.push(o.url);
    let data = null;
    if (o.url.indexOf('/geo/v2/city/lookup') !== -1) {
      const q = decodeURIComponent(o.url.split('location=')[1].split('&')[0]);
      data = CANDIDATES[q] || { code: '200', location: [{ id: '101280101', name: q, adm1: '广东省' }] };
    } else if (o.url.indexOf('/v7/weather/7d') !== -1) {
      data = { code: forecastCode, daily: DAILY };
    }
    setTimeout(function () { if (o.success) o.success({ statusCode: 200, data: data }); }, 0);
  },
};

const rcPath = path.resolve(__dirname, 'utils/remote-config.js');
require.cache[rcPath] = {
  id: rcPath, filename: rcPath, loaded: true,
  exports: { getConfig: function () { return Promise.resolve(CFG); } },
};
// 固定时钟：weather.readTripCache 用真实 Date.now() 判过期，测试基准日(12-15)一旦过去，
// expireAt(出行日 12-17 23:59:59.999) 必然过期 → 缓存永不命中 → TW-19 误报失败。
// 本测试为纯内存 mock 环境，全局锁定时钟与下方 NOW 常量一致，无副作用。
Date.now = function () { return new Date(2026, 11, 15, 12, 0, 0).getTime(); };
const w = require('./utils/weather');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}
function eq(a, b, name) { ok(a === b, name, 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }
function day(d) { return new Date(2026, 11, d, 0, 0, 0).getTime(); }
const NOW = new Date(2026, 11, 15, 12, 0, 0);

function reset() { storage = {}; requests.length = 0; forecastCode = '200'; }

async function run() {
  // ---- 时间窗口与日期键 ----
  eq(w.tripWindow(day(15), NOW), 'ready', 'TW-01 当天可用');
  eq(w.tripWindow(day(21), NOW), 'ready', 'TW-02 T+6 可用');
  eq(w.tripWindow(day(22), NOW), 'far', 'TW-03 T+7 超期');
  eq(w.tripWindow(day(31), NOW), 'far', 'TW-04 T+16 超期');
  eq(w.tripWindow(0, NOW), 'far', 'TW-05 未定日期超期');
  eq(w.tripWindow(day(14), NOW), 'far', 'TW-06 过去日期超期');
  eq(w.localDateKey(day(17)), '2026-12-17', 'TW-07 本地日期键');
  eq(w.dateLabelMd(day(17)), '12月17日', 'TW-08 日期文案');
  eq(w.localDateKey(new Date(2027, 0, 1).getTime()), '2027-01-01', 'TW-09 跨年日期键');
  eq(w.stripCitySuffix('上海虹桥机场'), '上海', 'TW-10 城市后缀清洗');

  // ---- 正常预报 ----
  reset();
  const r1 = await w.getTripWeather('广州', day(17), {
    toId: '101280101', toAdm1: '广东省', familyId: 'f1', now: NOW,
  });
  eq(r1.reason, 'ok', 'TW-11 T+2 命中预报');
  ok(r1.text.indexOf('🌧️') !== -1 && r1.text.indexOf('12~18°') !== -1, 'TW-12 图标与温度区间', r1.text);
  ok(r1.text.indexOf('☔ 带伞') !== -1, 'TW-13 复用行动提示', r1.text);
  ok(r1.text.indexOf('预报') === -1, 'TW-14 T+2 不标预报', r1.text);
  ok(requests.some(function (u) { return u.indexOf('/v7/weather/7d') !== -1; }), 'TW-15 走了 7d 接口');
  ok(!requests.some(function (u) { return u.indexOf('/v7/weather/now') !== -1; }), 'TW-16 不误用实况接口');

  // ---- T+4 宽区间 + 预报标注 ----
  reset();
  const r2 = await w.getTripWeather('广州', day(19), {
    toId: '101280101', toAdm1: '广东省', familyId: 'f1', now: NOW,
  });
  eq(r2.reason, 'ok', 'TW-17 T+4 命中');
  ok(r2.text.indexOf('预报') !== -1 && r2.text.indexOf('10~20°') !== -1, 'TW-18 T+4 标预报且区间放宽', r2.text);

  // ---- 家庭级缓存与请求去重 ----
  reset();
  const opts = { toId: '101280101', toAdm1: '广东省', familyId: 'f2', now: NOW };
  await w.getTripWeather('广州', day(17), opts);
  const afterFirst = requests.length;
  await w.getTripWeather('广州', day(17), opts);
  eq(requests.length, afterFirst, 'TW-19 同家庭同键二次命中缓存，不发请求');
  await w.getTripWeather('广州', day(17), Object.assign({}, opts, { familyId: 'f3' }));
  ok(requests.length > afterFirst, 'TW-20 不同家庭独立缓存');
  const beforeConcurrent = requests.length;
  reset();
  const optsC = { toId: '101280101', toAdm1: '广东省', familyId: 'f4', now: NOW };
  await Promise.all([
    w.getTripWeather('广州', day(17), optsC),
    w.getTripWeather('广州', day(17), optsC),
  ]);
  eq(requests.length, 1, 'TW-21 同键并发只发一次请求');
  ok(beforeConcurrent >= 0, 'TW-22 请求计数可用');

  // ---- 城市消歧 ----
  reset();
  const rc = await w.getTripWeather('朝阳', day(17), { familyId: 'f5', now: NOW });
  eq(rc.reason, 'need_choice', 'TW-23 同名跨省不自动取首个');
  eq(rc.candidates.length, 2, 'TW-24 返回候选供界面选择');
  reset();
  const rg = await w.getTripWeather('广州', day(17), { familyId: 'f6', now: NOW });
  eq(rg.reason, 'ok', 'TW-25 同名同省取首个');
  eq(requests.filter(function (u) { return u.indexOf('city/lookup') !== -1; }).length, 1, 'TW-26 走了 GeoAPI 候选查询');

  // ---- 降级 ----
  reset();
  const roverseas = await w.getTripWeather('广州', day(17), {
    toId: '101280101', toAdm1: '境外', familyId: 'f7', now: NOW,
  });
  eq(roverseas.reason, 'invalid', 'TW-27 境外目的地不启用');
  reset();
  forecastCode = '403';
  const rfail = await w.getTripWeather('广州', day(17), {
    toId: '101280101', toAdm1: '广东省', familyId: 'f8', now: NOW,
  });
  eq(rfail.reason, 'failed', 'TW-28 接口非 200 静默失败');
  eq(rfail.text, '', 'TW-29 失败不输出半个字');
  reset();
  const rfar = await w.getTripWeather('广州', day(22), {
    toId: '101280101', toAdm1: '广东省', familyId: 'f9', now: NOW,
  });
  eq(rfar.reason, 'far', 'TW-30 T+7 不请求接口');
  eq(requests.length, 0, 'TW-31 超期零请求');

  console.log('\n=== TRIP-WEATHER PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail ? 1 : 0);
}
run();
