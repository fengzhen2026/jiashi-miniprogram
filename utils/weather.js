// 家序 · 天气（一期：手动城市）
// 设计约束：
//   1) 天气是装饰性信息，任何失败都不得影响首屏 —— 统一 resolve(null)，由调用方降级为「只显示日期」；
//   2) 30 分钟缓存 + 4 秒超时 + in-flight 去重（onLoad 与 onShow 会连打，避免重复请求互相覆盖）；
//   3) 城市由用户手动设置（picker mode=region），不使用定位授权，隐私声明零变更。
// 上线注意：正式源需在 config 填 WEATHER_KEY，并在小程序后台配置 request 合法域名（devapi.qweather.com）。
//           未填 key 时走免密钥公共源，仅供开发/演示，稳定性与合规均无保证。

const config = require('./config');

const CACHE_KEY = 'jiashi_weather_cache_v1';
const TTL = 30 * 60 * 1000;
const TIMEOUT = 4000;

let inflight = null;

function readAll() {
  try {
    return wx.getStorageSync(CACHE_KEY) || {};
  } catch (e) {
    return {};
  }
}

function readCache(query) {
  const item = readAll()[query];
  if (!item || !item.text) return null;
  if (Date.now() - item.at > TTL) return null;
  return item.text;
}

function writeCache(query, text) {
  const all = readAll();
  all[query] = { text: text, at: Date.now() };
  try { wx.setStorageSync(CACHE_KEY, all); } catch (e) { /* 缓存失败不影响展示 */ }
}

// 切换城市时必须清掉该城市缓存，否则新城市会短暂显示旧城市的天气
function clearCache(query) {
  const all = readAll();
  if (query) delete all[query];
  try { wx.setStorageSync(CACHE_KEY, all); } catch (e) { /* noop */ }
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

// 城市名去掉行政后缀，公共源与和风都吃「北京」这种短名
function shortName(name) {
  return String(name || '')
    .replace(/(特别行政区|自治州|地区|盟|市|县)$/u, '')
    .trim();
}

// 和风天气：{ code:'200', now:{ temp, text } }
function fromQWeather(query, key) {
  const url = 'https://devapi.qweather.com/v7/weather/now?location='
    + encodeURIComponent(query) + '&key=' + encodeURIComponent(key) + '&gzip=n';
  return fetchJSON(url).then(function (json) {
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
  const key = config.WEATHER_KEY;
  if (key) {
    return fromQWeather(query, key).then(function (text) {
      return text || fromPublic(query);
    });
  }
  return fromPublic(query);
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
