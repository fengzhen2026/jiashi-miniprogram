'use strict';

const http = require('http');
const crypto = require('crypto');
const { loadConfig, validateConfig } = require('./config');
const { checkSignature, decrypt } = require('./wechat-crypto');
const { parseXml } = require('./xml');

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let chunks = '';
    req.setEncoding('utf8');
    req.on('data', function (c) {
      chunks += c;
      if (chunks.length > (limit || 1024 * 1024)) reject(new Error('body too large'));
    });
    req.on('end', function () { resolve(chunks); });
    req.on('error', reject);
  });
}

function ipAllowed(ip, cidrs) {
  if (!cidrs || !cidrs.length) return true;
  return cidrs.some(function (rule) {
    if (rule === ip) return true;
    const m = rule.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
    if (!m) return false;
    const toLong = function (s) {
      return s.split('.').reduce(function (acc, x) { return (acc << 8) + Number(x); }, 0) >>> 0;
    };
    const mask = (0xffffffff << (32 - Number(m[2]))) >>> 0;
    return (toLong(ip) & mask) === (toLong(m[1]) & mask);
  });
}

function createServer(cfg, deps) {
  const o = deps || {};
  const handler = o.handler;
  const nowFn = o.now || function () { return Date.now(); };

  function respond(res, status, body, isText) {
    res.writeHead(status, {
      'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'
    });
    res.end(isText ? String(body) : JSON.stringify(body));
  }

  return http.createServer(function (req, res) {
    const url = new URL(req.url, 'http://localhost');
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');

    if (url.pathname === '/health') {
      return respond(res, 200, { ok: true, service: 'jiashi-p2-server', time: nowFn() });
    }

    // 小程序内部 API：HMAC 头鉴权，不走微信回调验签
    if (url.pathname.indexOf('/api/') === 0) {
      if (req.method !== 'POST' || !o.api) return respond(res, 404, { error: 'not found' });
      return readBody(req).then(function (rawBody) {
        let body = {};
        try { body = JSON.parse(rawBody); } catch (e) { return respond(res, 400, { error: 'invalid json' }); }
        return o.api.handle('POST', url.pathname, body, {
          rawBody: rawBody,
          timestamp: req.headers['x-p2-timestamp'] || '',
          sign: req.headers['x-p2-sign'] || ''
        }).then(function (r) { respond(res, r.status || 200, r.body); });
      }).catch(function (e) { respond(res, 400, { error: String(e.message || e) }); });
    }

    if (!ipAllowed(ip, cfg.ipCidrs)) {
      return respond(res, 403, { error: 'ip not allowed' });
    }

    const q = url.searchParams;
    const timestamp = q.get('timestamp') || '';
    const nonce = q.get('nonce') || '';
    const signature = q.get('signature') || '';
    const msgSignature = q.get('msg_signature') || '';

    if (!checkSignature(cfg.token, timestamp, nonce, signature)) {
      return respond(res, 403, 'invalid signature', true);
    }

    if (req.method === 'GET') {
      let echostr = q.get('echostr') || '';
      if (msgSignature && cfg.encodingAESKey) {
        try {
          echostr = decrypt(cfg.encodingAESKey, echostr, cfg.appId).message;
        } catch (e) {
          return respond(res, 403, 'invalid echostr', true);
        }
      }
      return respond(res, 200, echostr, true);
    }

    if (req.method !== 'POST') return respond(res, 405, { error: 'method not allowed' });

    readBody(req).then(function (xml) {
      const parsed = parseXml(xml);
      let messageXml = xml;
      if (parsed.Encrypt) {
        try {
          messageXml = decrypt(cfg.encodingAESKey, parsed.Encrypt, cfg.appId).message;
        } catch (e) {
          return respond(res, 400, 'decrypt failed', true);
        }
      }
      const msg = parseXml(messageXml);
      if (!msg.FromUserName) return respond(res, 400, 'invalid message', true);

      // 微信要求 5 秒内响应；业务处理异步进行，异常不得导致回调重试风暴。
      const task = handler ? Promise.resolve().then(function () { return handler.handle(msg); }) : Promise.resolve();
      if (o.syncMode) {
        return task.then(function () { respond(res, 200, 'success', true); })
          .catch(function (e) {
            (o.onError || console.error)('[p2] handle error', e);
            respond(res, 200, 'success', true);
          });
      }
      task.catch(function (e) { (o.onError || console.error)('[p2] handle error', e); });
      return respond(res, 200, 'success', true);
    }).catch(function (e) {
      respond(res, 400, String(e.message || e), true);
    });
  });
}

if (require.main === module) {
  const cfg = loadConfig();
  const check = validateConfig(cfg);
  if (!check.ok) {
    console.error('[p2] 缺少必要配置：' + check.missing.join(', ') + '（参考 .env.example）');
    process.exit(1);
  }
  // 延迟加载 handler，避免初始化顺序问题
  const { createHandler } = require('./handler');
  const { createApi } = require('./api');
  const handler = createHandler(cfg);
  const api = createApi(cfg, { store: handler.store, identity: handler.identity });
  const server = createServer(cfg, { handler: handler, api: api });
  server.listen(cfg.port, function () {
    console.log('[p2] jiashi-p2-server listening on :' + cfg.port);
  });
}

module.exports = { createServer: createServer, ipAllowed: ipAllowed, readBody: readBody };
