// 家序 · 远端运行时配置（天气凭据等，不在前端代码里硬编码）
// 设计约束：
//   1) 配置来自云数据库 app_config（public read），登录前也可读；
//   2) 内存 + 本机缓存 1 小时，避免每次开屏都请求云端；
//   3) 任何失败都 resolve 出可用结构，由调用方降级，绝不阻塞首屏；
//   4) 云端失败时沿用过期缓存（stale-while-error），比直接降级公共源更稳。
// 惰性加载：cloud.js 初始化时需要全局 wx，延迟到真正读取配置时再 require，
// 保证本模块可在无 wx 的纯 Node 环境被 require（回归脚本 / 静态构建）。
function getCloud() {
  return require('./cloud').cloud;
}

const CACHE_KEY = 'jiashi_remote_config_v1';
const TTL = 60 * 60 * 1000;
const FIELDS = ['weather_key', 'weather_host'];
const EMPTY = { weather_key: '', weather_host: '', fetchedAt: 0 };

let memory = null;

function readCache() {
  try {
    const raw = wx.getStorageSync(CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw);
    if (!cached || typeof cached !== 'object' || !cached.fetchedAt) return null;
    return cached;
  } catch (e) {
    return null;
  }
}

function writeCache(cfg) {
  memory = cfg;
  try { wx.setStorageSync(CACHE_KEY, JSON.stringify(cfg)); } catch (e) { /* 缓存失败不影响展示 */ }
}

function isUsable(cfg) {
  return !!(cfg && cfg.weather_key && cfg.weather_host);
}

// 对外唯一入口：返回 { weather_key, weather_host, fetchedAt }，永不 reject。
function getConfig() {
  const cached = memory || readCache();
  if (cached && isUsable(cached) && Date.now() - cached.fetchedAt < TTL) {
    return Promise.resolve(cached);
  }

  return getCloud().database.from('app_config')
    .select('config_key, value')
    .in('config_key', FIELDS)
    .then(function (r) {
      if (!r || r.error) return cached || EMPTY;
      const rows = Array.isArray(r.data) ? r.data : [];
      const cfg = { weather_key: '', weather_host: '', fetchedAt: Date.now() };
      rows.forEach(function (row) {
        if (row && FIELDS.indexOf(row.config_key) !== -1) cfg[row.config_key] = String(row.value || '');
      });
      if (!isUsable(cfg)) return cached || EMPTY;
      writeCache(cfg);
      return cfg;
    })
    .catch(function () {
      return cached || EMPTY;
    });
}

module.exports = {
  getConfig,
  CACHE_KEY,
  TTL,
};
