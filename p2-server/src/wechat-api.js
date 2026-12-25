'use strict';

/**
 * 微信 API 客户端：access_token 缓存、客服消息（文本/文字链）、订阅通知卡片。
 * 通过 fetcher 注入便于本地 mock 测试；不引入第三方 HTTP 库。
 */
const https = require('https');

function defaultFetcher(url, body) {
  return new Promise(function (resolve, reject) {
    const payload = body ? JSON.stringify(body) : '';
    const req = https.request(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload, 'utf8')
      } : {}
    }, function (res) {
      let chunks = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { chunks += c; });
      res.on('end', function () {
        try { resolve(JSON.parse(chunks)); } catch (e) { resolve({ raw: chunks }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(payload);
    req.end();
  });
}

/**
 * 生成客服文本消息内的「小程序文字链」标签。
 * 前提：服务号已认证且已关联小程序；path 必须在 app.json 已注册。
 */
function miniprogramLink(mpAppId, path, label) {
  return '<a href="https://mp.weixin.qq.com/" data-miniprogram-appid="' +
    String(mpAppId) + '" data-miniprogram-path="' +
    String(path) + '">' + String(label) + '</a>';
}

function createWechatApi(cfg, opts) {
  const o = opts || {};
  const fetcher = o.fetcher || defaultFetcher;
  let tokenCache = { token: '', expireAt: 0 };

  function getAccessToken(force) {
    if (!force && tokenCache.token && Date.now() < tokenCache.expireAt) {
      return Promise.resolve(tokenCache.token);
    }
    const url = 'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
      '&appid=' + encodeURIComponent(cfg.appId) +
      '&secret=' + encodeURIComponent(cfg.appSecret);
    return fetcher(url, null).then(function (r) {
      if (!r || !r.access_token) throw new Error('getAccessToken failed: ' + JSON.stringify(r));
      tokenCache = { token: r.access_token, expireAt: Date.now() + (Number(r.expires_in || 7200) - 200) * 1000 };
      return tokenCache.token;
    });
  }

  function post(pathname, body) {
    return getAccessToken().then(function (token) {
      return fetcher('https://api.weixin.qq.com' + pathname + '?access_token=' + encodeURIComponent(token), body);
    });
  }

  function sendCustomerText(openid, content, extra) {
    const text = String(content || '') + (cfg.aiWording ? '\n' + cfg.aiWording : '');
    const body = Object.assign({
      touser: openid,
      msgtype: 'text',
      text: { content: text }
    }, extra || {});
    return post('/cgi-bin/message/custom/send', body);
  }

  /**
   * 发送订阅通知卡片。
   * data 字段须符合公共模板库槽位（thing/time/phrase 等），page 仅允许本事务详情页。
   */
  function sendSubscribeMessage(openid, templateId, data, page, miniprogramState) {
    const body = {
      touser: openid,
      template_id: templateId || cfg.subscribeTemplateId,
      data: data,
      miniprogram: { appid: cfg.mpAppId, page: page || '' }
    };
    if (miniprogramState) body.miniprogram_state = miniprogramState;
    return post('/cgi-bin/message/subscribe/send', body);
  }

  return {
    getAccessToken: getAccessToken,
    post: post,
    sendCustomerText: sendCustomerText,
    sendSubscribeMessage: sendSubscribeMessage,
    miniprogramLink: miniprogramLink
  };
}

module.exports = { createWechatApi: createWechatApi, miniprogramLink: miniprogramLink, defaultFetcher: defaultFetcher };
