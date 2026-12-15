// 家序 · 天气（一期：手动城市；目的地天气为独立第二条链路）
// 设计约束：
//   1) 天气是装饰性信息，任何失败都不得影响首屏 —— 统一 resolve(null)，由调用方降级为「只显示日期」；
//   2) 首页实况 30 分钟缓存；目的地预报按 {familyId|locationId|fxDate} 缓存到出行日结束，
//      两者都有 4 秒超时 + in-flight 去重（onLoad 与 onShow 会连打，避免重复请求互相覆盖）；
//   3) 城市由用户手动设置（picker mode=region），不使用定位授权，隐私声明零变更；
//   4) 目的地天气只服务 T+0~T+6，超期不编造数据，由调用方显示「出发前 7 天再提醒」。
// 上线注意：和风 2026 年起停用公共域名，改用账号专属 API Host；key 与 host 均由云端 app_config 下发，
//           不在前端硬编码。新版 v7 接口的 location 只接受 LocationID / 经纬度，
//           城市名需先经 GeoAPI 转换（结果长期缓存）。
//           小程序后台需把下发的 WEATHER_HOST 域名加入 request 合法域名。

const remoteConfig = require('./remote-config');

const CACHE_KEY = 'jiashi_weather_cache_v1';
const GEO_CACHE_KEY = 'jiashi_weather_geo_v1';
const TRIP_CACHE_KEY = 'jiashi_trip_weather_v1';
const GEO_CANDIDATE_KEY = 'jiashi_weather_geo_candidates_v1';
const TTL = 30 * 60 * 1000;
const TIMEOUT = 4000;

let inflight = null;
const geoSeed = {};
const tripInflight = {};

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

// ---------- 目的地天气（行程预报，与首页实况完全独立）----------
function pad2(v) { return v < 10 ? '0' + v : String(v); }
function localDateKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function dateLabelMd(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
function dayDiff(tripDate, now) {
  if (!tripDate) return -9999;
  const a = new Date(tripDate);
  a.setHours(0, 0, 0, 0);
  const b = new Date(now || Date.now());
  b.setHours(0, 0, 0, 0);
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}
// 只有 T+0~T+6 有可靠预报；超期由调用方显示「出发前 7 天再提醒天气」。
function tripWindow(tripDate, now) {
  const d = dayDiff(tripDate, now);
  return d >= 0 && d <= 6 ? 'ready' : 'far';
}
function stripCitySuffix(name) {
  return String(name || '').trim()
    .replace(/.{0,2}(?:机场|航站楼|火车站|高铁站|车站|酒店|宾馆|校区|仓库)$/, '')
    .replace(/[东南西北中]站$/, '')
    .trim();
}
// fxDate 是目的地当地日期；境外城市的当地日期与用户本地日期会错位，直接不启用。
function isDomesticAdm1(adm1) {
  const s = String(adm1 || '').trim();
  if (!s) return true; // 无地域信息时不误杀已确定的 LocationID
  return /(省|自治区|特别行政区|台湾|香港|澳门|北京|上海|天津|重庆)/.test(s);
}
function readTripCache(key) {
  const item = readAll(TRIP_CACHE_KEY)[key];
  if (!item || !item.text) return null;
  if (Date.now() > item.expireAt) return null;
  return item.text;
}
function writeTripCache(key, text, tripDate) {
  const all = readAll(TRIP_CACHE_KEY);
  const expire = new Date(tripDate);
  expire.setHours(23, 59, 59, 999);
  all[key] = { text: text, expireAt: expire.getTime(), at: Date.now() };
  writeAll(TRIP_CACHE_KEY, all);
}
// 候选整表缓存：只存首个 id 无法消歧（实测「朝阳」10 个候选，首选是辽宁省朝阳）。
function lookupCandidates(query) {
  const name = stripCitySuffix(query);
  if (!name) return Promise.resolve([]);
  const stored = readAll(GEO_CANDIDATE_KEY);
  if (Array.isArray(stored[name])) return Promise.resolve(stored[name]);
  return remoteConfig.getConfig().then(function (cfg) {
    if (!cfg || !cfg.weather_key || !cfg.weather_host) return [];
    return fetchJSON(apiUrl('/geo/v2/city/lookup', name, cfg)).then(function (json) {
      const list = json && json.code === '200' && Array.isArray(json.location) ? json.location : [];
      const mapped = list.slice(0, 10).map(function (x) {
        return { name: String(x.name || ''), adm1: String(x.adm1 || ''), id: String(x.id || '') };
      }).filter(function (x) { return x.id; });
      if (mapped.length) {
        const all = readAll(GEO_CANDIDATE_KEY);
        all[name] = mapped;
        writeAll(GEO_CANDIDATE_KEY, all);
      }
      return mapped;
    });
  });
}
function pickCandidate(query, list) {
  const exact = list.filter(function (x) { return x.name === query; });
  const pool = exact.length ? exact : list;
  if (!pool.length) return { candidate: null, needChoice: false, candidates: [] };
  if (pool.length === 1) return { candidate: pool[0], needChoice: false, candidates: [] };
  const adm1s = {};
  pool.forEach(function (x) { adm1s[x.adm1 || ''] = 1; });
  // 同名但分属不同省份 → 交用户选；同级候选（同省多区）取首个即可。
  if (Object.keys(adm1s).length > 1) return { candidate: null, needChoice: true, candidates: pool };
  return { candidate: pool[0], needChoice: false, candidates: [] };
}
function buildTripForecast(daily, diff) {
  if (!daily) return '';
  const icon = iconOf(daily.iconDay) || iconFromText(daily.textDay);
  const lo = parseInt(daily.tempMin, 10);
  const hi = parseInt(daily.tempMax, 10);
  let range = '';
  if (!isNaN(lo) && !isNaN(hi)) {
    range = (diff >= 4 ? (lo - 1) + '~' + (hi + 1) : lo + '~' + hi) + '°';
  }
  const head = (icon ? icon + ' ' : '') + (diff >= 4 ? '预报 ' : '') + (range || String(daily.textDay || ''));
  const tip = tipOf(daily.textDay || '', daily.iconDay);
  const tipText = tip ? ((TIP_ICON[tip] || '') ? TIP_ICON[tip] + ' ' + tip : tip) : '';
  return head + (tipText ? ' · ' + tipText : '');
}
/**
 * 目的地天气：Promise<{ text, reason, candidates }>
 *   reason = ok | far | need_choice | invalid | failed；text 为空时调用方整段不渲染。
 *   options = { toId, toAdm1, familyId, now }
 */
function getTripWeather(city, tripDate, options) {
  const opts = options || {};
  const name = stripCitySuffix(city);
  if (!name || tripWindow(tripDate, opts.now) !== 'ready') {
    return Promise.resolve({ text: '', reason: 'far', candidates: [] });
  }
  const fxDate = localDateKey(tripDate);
  const diff = dayDiff(tripDate, opts.now);
  const resolveId = opts.toId
    ? Promise.resolve({ id: String(opts.toId), candidates: [] })
    : lookupCandidates(name).then(function (list) {
        const picked = pickCandidate(name, list);
        if (picked.needChoice) return { needChoice: true, candidates: picked.candidates };
        return { id: picked.candidate ? picked.candidate.id : '', candidates: [] };
      });

  return resolveId.then(function (r) {
    if (r.needChoice) return { text: '', reason: 'need_choice', candidates: r.candidates };
    if (!r.id) return { text: '', reason: 'invalid', candidates: [] };
    if (!isDomesticAdm1(opts.toAdm1)) return { text: '', reason: 'invalid', candidates: [] };

    const key = String(opts.familyId || 'demo') + '|' + r.id + '|' + fxDate;
    const hit = readTripCache(key);
    if (hit) return Promise.resolve({ text: hit, reason: 'ok', candidates: [] });
    if (tripInflight[key]) return tripInflight[key];

    const promise = remoteConfig.getConfig().then(function (cfg) {
      if (!cfg || !cfg.weather_key || !cfg.weather_host) return null;
      return fetchJSON(apiUrl('/v7/weather/7d', r.id, cfg)).then(function (json) {
        if (!json || json.code !== '200' || !Array.isArray(json.daily)) return null;
        const day = json.daily.filter(function (x) { return x.fxDate === fxDate; })[0];
        return buildTripForecast(day, diff);
      });
    }).then(function (text) {
      delete tripInflight[key];
      if (!text) return { text: '', reason: 'failed', candidates: [] };
      writeTripCache(key, text, tripDate);
      return { text: text, reason: 'ok', candidates: [] };
    });
    tripInflight[key] = promise;
    return promise;
  });
}

module.exports = {
  getWeather,
  getTripWeather,
  lookupCandidates,
  tripWindow,
  dayDiff,
  localDateKey,
  dateLabelMd,
  stripCitySuffix,
  pickCandidate,
  clearCache,
  shortName,
  iconOf,
  iconFromText,
  tipOf,
  TIP_ICON,
  composeWeatherText,
  splitWeather,
};
