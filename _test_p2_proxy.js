'use strict';

/**
 * p2Proxy 云函数定向回归：按服务端 HTTP 状态注入 ok，防 401/403/404 被静默判成功。
 * 通过 Module._load 注入 wx-server-sdk 与 https 桩，直接验证真实 exports.main。
 */
const Module = require('module');
const path = require('path');

let mockResponse = { status: 200, body: { applied: 1 } };
let throwNetwork = false;

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'wx-server-sdk') return { DYNAMIC_CURRENT_ENV: 'test', init: function () {} };
  if (request === 'https') {
    return {
      request: function (url, opts, cb) {
        const handlers = {};
        const req = {
          on: function (ev, fn) { handlers[ev] = fn; return req; },
          write: function () {},
          end: function () {
            if (throwNetwork) { handlers.error && handlers.error(new Error('network down')); return; }
            const payload = typeof mockResponse === 'string' ? mockResponse : JSON.stringify(mockResponse);
            const res = {
              setEncoding: function () {},
              on: function (ev, fn) { if (ev === 'data') fn(payload); if (ev === 'end') fn(); }
            };
            cb(res);
          }
        };
        return req;
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const proxy = require(path.join(__dirname, 'cloudfunctions/p2Proxy/index.js'));
Module._load = origLoad;

let pass = 0, fail = 0;
function ok(c, n) { if (c) pass++; else { fail++; console.log('FAIL ' + n); } }
function eq(a, b, n) { ok(a === b, n + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const env = { P2_API_BASE: 'https://api.example.com', P2_API_SECRET: 'sec' };
Object.assign(process.env, env);

(async function () {
  mockResponse = { status: 200, body: { applied: 1 } };
  let r = await proxy.main({ path: '/api/mirror/sync', body: { union_id: 'u' } });
  eq(r.ok, true, 'PR-01 200 判成功');
  eq(r.status, 200, 'PR-01b 保留 status');

  mockResponse = { status: 401, body: { error: 'invalid signature' } };
  r = await proxy.main({ path: '/api/draft/get', body: { draft_id: 'd' } });
  eq(r.ok, false, 'PR-02 401 判失败');
  eq(r.error, 'invalid signature', 'PR-02b 401 透传错误体');

  mockResponse = { status: 403, body: { error: 'unbound' } };
  r = await proxy.main({ path: '/api/mirror/sync', body: { union_id: 'u' } });
  eq(r.ok, false, 'PR-03 403 判失败');
  eq(r.error, 'unbound', 'PR-03b 403 透传错误体');

  mockResponse = { status: 404, body: { error: 'draft not found' } };
  r = await proxy.main({ path: '/api/draft/get', body: { draft_id: 'd' } });
  eq(r.ok, false, 'PR-04 404 判失败');
  eq(r.error, 'draft not found', 'PR-04b 404 透传错误体');

  mockResponse = 'not-json';
  r = await proxy.main({ path: '/api/draft/get', body: {} });
  eq(r.ok, false, 'PR-05 非 JSON 响应判失败');

  throwNetwork = true;
  r = await proxy.main({ path: '/api/draft/get', body: {} });
  eq(r.ok, false, 'PR-06 网络异常判失败');
  throwNetwork = false;

  delete process.env.P2_API_BASE;
  r = await proxy.main({ path: '/api/draft/get', body: {} });
  eq(r.ok, false, 'PR-07 未配置判失败');
  process.env.P2_API_BASE = env.P2_API_BASE;

  r = await proxy.main({ path: '/api/evil', body: {} });
  eq(r.ok, false, 'PR-08 非白名单路径拒绝');

  console.log('P2 PROXY RESULT: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})();
