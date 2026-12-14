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
  // 缓存里只有纯文案；图标在读取时按文字补，兼容升级前的旧缓存。
  return composeWeatherText(item.text);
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

// 天气图标：和风 icon code 优先，文字关键词兜底（公共源 / 旧缓存无 code）。
// 只做装饰，映射不到就返回空串，绝不影响文案本身。
// code 表按百位分组：1xx 晴云、3xx 雨、4xx 雪、5xx 雾霾、6xx 台风；
// 150-153 是夜间版本，单独给月亮/薄云，避免夜里显示太阳。
function iconOf(code) {
  const c = parseInt(code, 10);
  if (isNaN(c)) return '';
  if (c === 100) return '☀️';
  if (c === 150) return '🌙';
  if (c >= 101 && c <= 103) return '⛅';
  if (c >= 151 && c <= 153) return '🌤️';
  if (c === 104) return '☁️';
  if (c === 303 || c === 311) return '⛈️';
  if (c >= 300 && c <= 399) return '🌧️';
  if (c === 404) return '🌨️';
  if (c >= 400 && c <= 499) return '❄️';
  if (c >= 500 && c <= 599) return '🌫️';
  if (c >= 600 && c <= 699) return '🌀';
  return '';
}

function iconFromText(text) {
  const t = String(text || '');
  if (/雷/.test(t)) return '⛈️';
  if (/台风|飓风|风暴/.test(t)) return '🌀';
  if (/雪|冰雹/.test(t)) return '❄️';
  if (/雨/.test(t)) return '🌧️';
  if (/雾|霾|沙尘|浮尘|扬沙/.test(t)) return '🌫️';
  if (/阴/.test(t)) return '☁️';
  if (/多云|少云/.test(t)) return '⛅';
  if (/晴/.test(t)) return '☀️';
  return '';
}

// 行动提示：只在有明确行动价值时给 2–3 字，避免撑爆胶囊。
// 优先级 强对流 > 雨 > 雪 > 雾霾：同一时刻只出一条，雨夹雪按「带伞」处理。
function tipOf(text, code) {
  const t = String(text || '');
  const c = parseInt(code, 10);
  if (/台风|飓风|冰雹/.test(t) || c === 304 || (c >= 600 && c <= 699)) return '少出门';
  if (/雨|雷/.test(t) || (c >= 300 && c <= 399)) return '带伞';
  if (/雪|冻雨/.test(t) || (c >= 400 && c <= 499)) return '防滑';
  if (/雾|霾|沙尘|浮尘|扬沙/.test(t) || (c >= 500 && c <= 599)) return '戴口罩';
  return '';
}

// 提示配图：只在提示文字前加一个符号，不单独出现，避免被读成「天气状态」而非「行动建议」。
// 防滑/少出门没有贴切的单色符号，退到通用警示与房屋，语义略有折扣但不误导。
const TIP_ICON = {
  '带伞': '☔',
  '防滑': '⚠️',
  '戴口罩': '😷',
  '少出门': '🏠',
};

// 文案 + 图标 + 提示：「12月10日 周四 · 🌧️ 小雨 12° · ☔ 带伞」
// 图标前置、提示后置；两者都是装饰信息，映射不到就省略，绝不影响基础文案。
function composeWeatherText(text, code) {
  const base = String(text || '').trim();
  if (!base) return '';
  const icon = iconOf(code) || iconFromText(base);
  const tip = tipOf(base, code);
  const tipText = tip ? ((TIP_ICON[tip] || '') ? TIP_ICON[tip] + ' ' + tip : tip) : '';
  return (icon ? icon + ' ' : '') + base + (tipText ? ' · ' + tipText : '');
}

// 和风天气：{ code:'200', now:{ temp, text, icon } }
// 返回 { text, icon }：text 保持纯文案用于缓存，icon 只参与当次渲染。
function fromQWeather(id, cfg) {
  return fetchJSON(apiUrl('/v7/weather/now', id, cfg)).then(function (json) {
    if (!json || json.code !== '200' || !json.now) return null;
    const text = String(json.now.text || '').trim();
    const temp = parseInt(json.now.temp, 10);
    if (!text) return null;
    const base = isNaN(temp) ? text : text + ' ' + temp + '°';
    return { text: base, icon: json.now.icon };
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
    return { text: hi ? text + ' ' + hi + '°' : text, icon: '' };
  });
}

function fetchWeather(query) {
  return remoteConfig.getConfig().then(function (cfg) {
    if (!cfg || !cfg.weather_key || !cfg.weather_host) return fromPublic(query);
    return resolveLocation(query, cfg).then(function (id) {
      if (!id) return fromPublic(query);
      return fromQWeather(id, cfg).then(function (res) {
        return res || fromPublic(query);
      });
    });
  });
}

// 对外唯一入口。city 为 picker 选中的市名（可带「市」）。返回 Promise<string|null>
// 返回值形如「⛅ 多云 0°」；缓存只存纯文案，图标在写出前合成。
function getWeather(city) {
  const query = shortName(city);
  if (!query) return Promise.resolve(null);
  const hit = readCache(query);
  if (hit) return Promise.resolve(hit);
  if (inflight && inflight.query === query) return inflight.promise;
  const promise = fetchWeather(query).then(function (res) {
    inflight = null;
    if (!res || !res.text) return null;
    writeCache(query, res.text);
    return composeWeatherText(res.text, res.icon);
  });
  inflight = { query: query, promise: promise };
  return promise;
}

// 拆出提示段：「⛅ 多云 0° · 带伞」→ { main:'⛅ 多云 0°', tip:'带伞' }
// 拆开只为让提示单独上色；无提示时 tip 为空，调用方按原文输出即可。
function splitWeather(text) {
  const s = String(text || '');
  const i = s.lastIndexOf(' · ');
  if (i < 0) return { main: s, tip: '' };
  return { main: s.slice(0, i), tip: s.slice(i + 3) };
}

module.exports = {
  getWeather,
  clearCache,
  shortName,
  iconOf,
  iconFromText,
  tipOf,
  TIP_ICON,
  composeWeatherText,
  splitWeather,
};
