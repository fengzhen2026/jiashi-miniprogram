// 家序 · 头像签名 URL 缓存
// 对象存储是私有桶，<image> 不能直接加载 object key，必须先换成签名 URL。
// 签名有效期取 1800s（SDK 允许 1–3600），缓存提前 5 分钟视为过期。
// 三级缓存：内存 Map → wx 本地存储 → 批量签名，避免每次进页面都发签名请求。
const { cloud } = require('./cloud');

const CACHE_KEY = 'jx_avatar_urls_v1';
const SIGN_TTL = 1800;
const REFRESH_AHEAD = 300;

let mem = null;      // { [key]: { url, exp } }  exp 为秒级时间戳
let pending = null;  // 单飞：并发调用共用同一次签名请求

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function readCache() {
  if (mem) return mem;
  mem = {};
  try {
    const raw = wx.getStorageSync(CACHE_KEY);
    if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) {
        const v = raw[k];
        // 落盘的 URL 可能已过期，读时过滤掉，避免把 403 地址交给 <image>
        if (v && v.url && v.exp > nowSec()) mem[k] = { url: v.url, exp: v.exp };
      });
    }
  } catch (e) {
    mem = {};
  }
  return mem;
}

function writeCache() {
  try { wx.setStorageSync(CACHE_KEY, mem || {}); } catch (e) {}
}

// 批量签名：一次请求换回所有 key 的 URL，6 人只发 1 次。
function signAll(keys) {
  return cloud.storage.createSignedUrls(keys, SIGN_TTL).then(function (r) {
    if (!r || r.error) return {};
    const rows = r.data || [];
    const cache = readCache();
    const exp = nowSec() + SIGN_TTL;
    const map = {};
    rows.forEach(function (row, i) {
      const url = row && (row.signedUrl || row.signedURL);
      if (!url) return;
      // 服务端可能返回规范化后的 path，取不到就按入参顺序对齐
      const key = row.path && keys.indexOf(row.path) !== -1 ? row.path : keys[i];
      if (!key) return;
      map[key] = url;
      cache[key] = { url: url, exp: exp };
    });
    writeCache();
    return map;
  });
}

// 解析一组 object key → { key: url }。
// 缓存命中的不再签名；签名失败时用尚未过期的旧 URL 顶上，不让头像闪白。
function resolve(keys) {
  const list = (keys || []).filter(Boolean);
  if (!list.length) return Promise.resolve({});
  const cache = readCache();
  const out = {};
  const missing = [];
  list.forEach(function (k) {
    const hit = cache[k];
    if (hit && hit.url && hit.exp - nowSec() > REFRESH_AHEAD) { out[k] = hit.url; return; }
    if (missing.indexOf(k) === -1) missing.push(k);
  });
  if (!missing.length) return Promise.resolve(out);

  const job = pending || (pending = signAll(missing).then(function (map) {
    pending = null;
    return map;
  }, function () {
    pending = null;
    return {};
  }));

  return job.then(function (map) {
    const merged = Object.assign({}, out, map);
    missing.forEach(function (k) {
      if (!merged[k] && cache[k] && cache[k].url) merged[k] = cache[k].url;
    });
    return merged;
  });
}

// 单张签名：换头像后立刻拿到可渲染地址，不必等下一次 listMembers。
function signOne(key) {
  if (!key) return Promise.resolve('');
  return resolve([key]).then(function (map) { return map[key] || ''; });
}

function putUrl(key, url, ttl) {
  if (!key || !url) return;
  const cache = readCache();
  cache[key] = { url: url, exp: nowSec() + (ttl || SIGN_TTL) };
  writeCache();
}

function dropUrl(key) {
  if (!key) return;
  const cache = readCache();
  delete cache[key];
  writeCache();
}

// 换头像后旧对象的 URL 已无意义，直接清掉。
// mem 置 null 而不是空对象：下次 readCache 会重新从本地存储懒加载。
function clearAll() {
  mem = null;
  pending = null;
  try { wx.removeStorageSync(CACHE_KEY); } catch (e) {}
}

module.exports = { resolve, signOne, putUrl, dropUrl, clearAll, SIGN_TTL };
