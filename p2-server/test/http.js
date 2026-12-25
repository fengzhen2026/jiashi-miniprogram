'use strict';

const http = require('http');
const { createStore } = require('../src/store');
const { createIdentity } = require('../src/identity');
const { createHandler } = require('../src/handler');
const { createApi, signRequest } = require('../src/api');
const { createServer } = require('../src/server');
const cryptoMod = require('../src/wechat-crypto');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const AES = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const TOKEN = 'jiashi_http_token';
const cfg = {
  appId: 'wx123', appSecret: 'sec', token: TOKEN, encodingAESKey: AES,
  mpAppId: 'wx1a2b2f660be76b30', apiSecret: 'http-secret', dataFile: '',
  aiWording: '', ipCidrs: [],
  killSwitch: { all: false, proactive: false, write: false, query: false }
};
const store = createStore({ filePath: require('os').tmpdir() + '/p2-test-http.json' });
store.reset();
const identity = createIdentity(store, { now: function () { return Date.now(); } });
identity.bind({ unionId: 'uH', mpOpenid: 'oH', familyId: 'F9', memberId: 'M9', role: 'owner' });
const sent = [];
const fakeApi = { sendCustomerText: function (openid, text) { sent.push(text); return Promise.resolve({ errcode: 0 }); } };
const handler = createHandler(cfg, { store: store, api: fakeApi, identity: identity });
const api = createApi(cfg, { store: store, identity: identity });
const server = createServer(cfg, { handler: handler, api: api });

function request(port, method, path, body, headers) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: path, headers: headers || {} }, function (res) {
      let chunks = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { chunks += c; });
      res.on('end', function () { resolve({ status: res.statusCode, body: chunks }); });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

server.listen(0, '127.0.0.1', function () {
  const port = server.address().port;
  const ts = String(Date.now());
  const nonce = 'n1';
  const sig = cryptoMod.createSignature(TOKEN, ts, nonce);

  request(port, 'GET', '/health')
    .then(function (r) {
      eq(r.status, 200, 'HTTP-01 健康检查');
      return request(port, 'GET', '/?signature=bad&timestamp=' + ts + '&nonce=' + nonce + '&echostr=ECHO');
    })
    .then(function (r) {
      eq(r.status, 403, 'HTTP-02 错误签名拒绝');
      return request(port, 'GET', '/?signature=' + sig + '&timestamp=' + ts + '&nonce=' + nonce + '&echostr=ECHO');
    })
    .then(function (r) {
      eq(r.body, 'ECHO', 'HTTP-03 验签回显 echostr');
      const xml = '<xml><ToUserName><![CDATA[gh_1]]></ToUserName><FromUserName><![CDATA[oH]]></FromUserName>' +
        '<CreateTime>' + ts + '</CreateTime><MsgType><![CDATA[text]]></MsgType>' +
        '<Content><![CDATA[家记：护照 2027-01-24 到期，放玄关抽屉]]></Content><MsgId>90001</MsgId></xml>';
      const enc = cryptoMod.encrypt(AES, 'wx123', xml);
      const msgSig = cryptoMod.createSignature(TOKEN, ts, nonce);
      return request(port, 'POST', '/?signature=' + msgSig + '&timestamp=' + ts + '&nonce=' + nonce + '&msg_signature=' + msgSig,
        '<xml><Encrypt><![CDATA[' + enc + ']]></Encrypt></xml>', { 'Content-Type': 'application/xml' });
    })
    .then(function (r) {
      eq(r.body, 'success', 'HTTP-04 加密消息 5s 内响应 success');
      return new Promise(function (resolve) { setTimeout(resolve, 80); });
    })
    .then(function () {
      eq(sent.length, 1, 'HTTP-05 异步处理仅回 1 条客服消息');
      ok(sent[0].indexOf('pages/collect/collect?draft=') !== -1, 'HTTP-06 含确认入库文字链');
      const draftId = store.table('chat_drafts').all()[0].draft_id;
      const body = JSON.stringify({ draft_id: draftId, union_id: 'uH' });
      const hSig = signRequest('http-secret', 'POST', '/api/draft/get', body, ts);
      return request(port, 'POST', '/api/draft/get', body, {
        'Content-Type': 'application/json', 'X-P2-Timestamp': ts, 'X-P2-Sign': hSig
      });
    })
    .then(function (r) {
      eq(r.status, 200, 'HTTP-07 内部 API HMAC 头鉴权通过');
      const parsed = JSON.parse(r.body);
      eq(parsed.draft_id, store.table('chat_drafts').all()[0].draft_id, 'HTTP-08 草稿内容正确');
      const did = store.table('chat_drafts').all()[0].draft_id;
      const badBody = JSON.stringify({ draft_id: did, union_id: 'uH' });
      return request(port, 'POST', '/api/draft/get', badBody, {
        'Content-Type': 'application/json', 'X-P2-Timestamp': ts, 'X-P2-Sign': '0'.repeat(64)
      });
    })
    .then(function (r) {
      eq(r.status, 401, 'HTTP-09 内部 API 坏签名返回 401');
      eq(JSON.parse(r.body).error, 'invalid signature', 'HTTP-09b 401 含错误体');
      const unboundBody = JSON.stringify({ union_id: 'not-bound' });
      const unboundSig = signRequest('http-secret', 'POST', '/api/mirror/sync', unboundBody, ts);
      return request(port, 'POST', '/api/mirror/sync', unboundBody, {
        'Content-Type': 'application/json', 'X-P2-Timestamp': ts, 'X-P2-Sign': unboundSig
      });
    })
    .then(function (r) {
      eq(r.status, 403, 'HTTP-10 未绑定镜像同步返回 403');
      eq(JSON.parse(r.body).error, 'unbound', 'HTTP-10b 403 含错误体');
      server.close(function () {
        console.log('HTTP RESULT: ' + pass + ' passed, ' + fail + ' failed');
        if (fail) process.exit(1);
      });
    })
    .catch(function (e) { console.error(e); server.close(); process.exit(1); });
});
