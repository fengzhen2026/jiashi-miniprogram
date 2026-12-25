'use strict';

/**
 * p2Proxy 云函数：代理小程序 → P2 服务端内部 API，集中管理签名密钥。
 * 环境变量：P2_API_BASE（HTTPS 域名）、P2_API_SECRET（HMAC 密钥）。
 * 未配置时返回 ok:false，不阻断小程序任何主流程。
 */
const cloud = require('wx-server-sdk');
const https = require('https');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const ALLOW_PATHS = [
  '/api/draft/get',
  '/api/draft/confirmed',
  '/api/mirror/sync',
  '/api/bind',
  '/api/subscribe/quota'
];

function signRequest(secret, method, path, bodyStr, timestamp) {
  return crypto.createHmac('sha256', String(secret || ''))
    .update([timestamp, method, path, bodyStr].join('\n'))
    .digest('hex');
}

function postJson(url, bodyStr, headers) {
  return new Promise(function (resolve, reject) {
    const req = https.request(url, {
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(bodyStr, 'utf8')
      }, headers || {})
    }, function (res) {
      let chunks = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { chunks += c; });
      res.on('end', function () {
        try { resolve(JSON.parse(chunks)); } catch (e) { resolve({ ok: false, error: 'invalid response' }); }
      });
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

exports.main = async function (event) {
  const base = process.env.P2_API_BASE || '';
  const secret = process.env.P2_API_SECRET || '';
  const path = String((event && event.path) || '');
  if (!base || !secret || ALLOW_PATHS.indexOf(path) === -1) {
    return { ok: false, error: 'p2 proxy not configured' };
  }
  const bodyStr = JSON.stringify(event.body || {});
  const ts = String(Date.now());
  const sign = signRequest(secret, 'POST', path, bodyStr, ts);
  try {
    const res = await postJson(base + path, bodyStr, {
      'X-P2-Timestamp': ts,
      'X-P2-Sign': sign
    });
    // 统一注入 ok 字段供小程序端判定
    return Object.assign({}, res, { ok: true, status: res && res.status });
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
};
