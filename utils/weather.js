// 家序 · 天气（一期：手动城市）
// 设计约束：
//   1) 天气是装饰性信息，任何失败都不得影响首屏 —— 统一 resolve(null)，由调用方降级为「只显示日期」；
//   2) 30 分钟缓存 + 4 秒超时 + in-flight 去重（onLoad 与 onShow 会连打，避免重复请求互相覆盖）；
//   3) 城市由用户手动设置（picker mode=region），不使用定位授权，隐私声明零变更。
// 上线注意：和风 2026 年起停用公共域名，改用账号专属 API Host；key 与 host 均由云端 app_config 下发，
//           不在前端硬编码。新版 v7 接口的 location 只接受 LocationID / 经纬度，
//           城市名需先经 GeoAPI 转换（结果长期缓存）。
//           小程序后台需把下发的 WEATHER_HOST 域名加入 request 合法域名。

const remoteConfig = require('./remote-config');

const CACHE_KEY = 'jiashi_weather_cache_v1';
const GEO_CACHE_KEY = 'jiashi_weather_geo_v1';
const TTL = 30 * 60 * 1000;
const TIMEOUT = 4000;

let inflight = null;
const geoSeed = {};

function readAll(key) {
  try {
    return wx.getStorageSync(key) || {};
  } catch (e) {
    return {};
  }
}

function writeAll(key, val) {
  try { wx.setStorageSync(key, val); } catch (e) { /* 缓存失败不影响展示 */ }
}

function readCache(query) {
  const item = readAll(CACHE_KEY)[query];
  if (!item || !item.text) return null;
  if (Date.now() - item.at > TTL) return null;
  return item.text;
}

function writeCache(query, text) {
  const all = readAll(CACHE_KEY);
  all[query] = { text: text, at: Date.now() };
  writeAll(CACHE_KEY, all);
}

// 切换城市时必须清掉该城市缓存，否则新城市会短暂显示旧城市的天气
function clearCache(query) {
  const all = readAll(CACHE_KEY);
  if (query) delete all[query];
  writeAll(CACHE_KEY, all);
}

// 统一请求：永远 resolve，不 reject，超时与网络错误都返回 null
function fetchJSON(url) {
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      resolve(null);
    }, TIMEOUT);
    wx.request({
      url: url,
      method: 'GET',
      timeout: TIMEOUT,
      success: function (res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res && res.statusCode === 200 ? res.data : null);
      },
      fail: function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(null);
      },
    });
  });
}

function apiUrl(path, location, cfg) {
  const host = String(cfg.weather_host || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return 'https://' + host + path + '?location=' + encodeURIComponent(location)
    + '&key=' + encodeURIComponent(cfg.weather_key) + '&gzip=n';
}

// 城市名去掉行政后缀。「北京市/市辖区/海淀区」这类多级值由调用方传最后一级
function shortName(name) {
  return String(name || '')
    .replace(/(特别行政区|自治州|地区|盟|市|县|区)$/u, '')
    .trim();
}

// 城市名 -> LocationID。GeoAPI 结果长期缓存（行政区划 ID 极少变动），
// 失败返回 null 由上层静默降级到公共源，不阻塞天气展示。
function resolveLocation(query, cfg) {
  return new Promise(function (resolve) {
    const stored = readAll(GEO_CACHE_KEY);
    if (stored[query]) return resolve(stored[query]);
    if (geoSeed[query]) return resolve(geoSeed[query]);
    const url = apiUrl('/geo/v2/city/lookup', query, cfg);
    fetchJSON(url).then(function (json) {
      const list = json && json.code === '200' ? json.location : null;
      const id = list && list.length && list[0].id ? String(list[0].id) : '';
      if (!id) return resolve(null);
      geoSeed[query] = id;
      stored[query] = id;
      writeAll(GEO_CACHE_KEY, stored);
      resolve(id);
    });
  });
}

// 和风天气：{ code:'200', now:{ temp, text } }
function fromQWeather(id, cfg) {
  return fetchJSON(apiUrl('/v7/weather/now', id, cfg)).then(function (json) {
    if (!json || json.code !== '200' || !json.now) return null;
    const text = String(json.now.text || '').trim();
    const temp = parseInt(json.now.temp, 10);
    if (!text) return null;
    return isNaN(temp) ? text : text + ' ' + temp + '°';
  });
}

// 免密钥公共源（开发/演示用）：{ success:true, data:{ info:{ type, high, low } } }
function fromPublic(query) {
  const url = 'https://api.vvhan.com/api/weather?city=' + encodeURIComponent(query);
  return fetchJSON(url).then(function (json) {
    if (!json || !json.success || !json.data) return null;
    const info = json.data.info || {};
    const text = String(info.type || '').trim();
    if (!text) return null;
    const hi = String(info.high || '').replace(/[^\d-]/g, '');
    return hi ? text + ' ' + hi + '°' : text;
  });
}

function fetchWeather(query) {
  return remoteConfig.getConfig().then(function (cfg) {
    if (!cfg || !cfg.weather_key || !cfg.weather_host) return fromPublic(query);
    return resolveLocation(query, cfg).then(function (id) {
      if (!id) return fromPublic(query);
      return fromQWeather(id, cfg).then(function (text) {
        return text || fromPublic(query);
      });
    });
  });
}

// 对外唯一入口。city 为 picker 选中的市名（可带「市」）。返回 Promise<string|null>
function getWeather(city) {
  const query = shortName(city);
  if (!query) return Promise.resolve(null);
  const hit = readCache(query);
  if (hit) return Promise.resolve(hit);
  if (inflight && inflight.query === query) return inflight.promise;
  const promise = fetchWeather(query).then(function (text) {
    inflight = null;
    if (!text) return null;
    writeCache(query, text);
    return text;
  });
  inflight = { query: query, promise: promise };
  return promise;
}

module.exports = {
  getWeather,
  clearCache,
  shortName,
};
