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
    // 按服务端 HTTP 状态注入 ok，避免 401/403/404 被小程序端误判为成功
    const status = Number(res && res.status) || 0;
    if (!status) {
      return Object.assign({}, res, { ok: false, error: (res && res.error) || 'invalid response' });
    }
    const ok = status >= 200 && status < 300;
    return Object.assign({}, res, {
      ok: ok,
      status: status,
      error: ok ? undefined : ((res && res.body && res.body.error) || 'api error')
    });
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
};
