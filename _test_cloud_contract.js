// 家序 · 云 API 契约探针
// 目的：在真机扫码前，先确认 4 类核心请求的 URL / method / body 形态正确，
//       避免真机上只看到笼统的 404 或 invalid payload。
// 只发 mock 请求，不触网。运行：node _test_cloud_contract.js

const mem = {};
const reqs = [];
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  getSystemInfoSync: () => ({ platform: 'ios', SDKVersion: '3.18.2' }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop' } }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  canIUse: () => true,
  request: (opt) => {
    let body = opt.data;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) {} }
    reqs.push({
      url: opt.url, method: (opt.method || 'GET').toUpperCase(),
      body: body, header: opt.header || {},
    });
    setTimeout(() => {
      if (opt.success) opt.success({ statusCode: 200, data: { ok: true }, header: {} });
      if (opt.complete) opt.complete({});
    }, 0);
  },
  login: (o) => { if (o && o.success) o.success({ code: 'mock-code' }); },
  showToast: () => {}, showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
};

const { cloud } = require('./utils/cloud');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '\n        → ' + extra : '')); }
}
function last() { return reqs[reqs.length - 1] || {}; }
function pickReq(match) { return reqs.filter(r => match.test(r.url)); }

(async () => {
  // ---------- 1. 登录 ----------
  reqs.length = 0;
  try { await cloud.auth.signInWithWechat('the-code', 'wxd60411bbd05cc30b'); } catch (e) {}
  const login = pickReq(/login-wechat/)[0];
  check('CC-01 登录 URL 命中 /login-wechat', !!login, reqs.map(r => r.url).join(' | '));
  check('CC-02 登录为 POST', login && login.method === 'POST', login && login.method);
  check('CC-03 登录携带 code 与 appid',
    login && JSON.stringify(login.body || {}).indexOf('the-code') > -1
           && JSON.stringify(login.body || {}).indexOf('wxd60411bbd05cc30b') > -1,
    login ? JSON.stringify(login.body) : '');
  check('CC-04 登录带鉴权头（publishable key）',
    login && !!(login.header['x-wb-webapp-access-key'] || login.header.authorization || login.header.apikey),
    login ? JSON.stringify(login.header) : '');

  // ---------- 2. 建家庭（RPC）----------
  reqs.length = 0;
  try {
    await Promise.resolve(cloud.database.rpc('create_family', {
      family_name: '测试家', family_invite_code: 'ABCD1234', display: '妈妈',
    }));
  } catch (e) { /* 探针只关心请求形态 */ }
  const rpc = last();
  check('CC-05 RPC URL 含函数名 create_family', /create_family/.test(rpc.url || ''), rpc.url);
  check('CC-06 RPC 为 POST', rpc.method === 'POST', rpc.method);
  check('CC-07 RPC body 传三个字段',
    rpc.body && rpc.body.family_name === '测试家' && rpc.body.family_invite_code === 'ABCD1234' && rpc.body.display === '妈妈',
    JSON.stringify(rpc.body));

  // ---------- 3. 加家庭（RPC）----------
  reqs.length = 0;
  try {
    await Promise.resolve(cloud.database.rpc('join_family', { invite: 'ABCD1234', display: '爸爸' }));
  } catch (e) { /* 同上 */ }
  const join = last();
  check('CC-08 加家庭 URL 含 join_family', /join_family/.test(join.url || ''), join.url);
  check('CC-09 加家庭 body 字段为 invite/display',
    join.body && join.body.invite === 'ABCD1234' && join.body.display === '爸爸', JSON.stringify(join.body));

  // ---------- 4. 查询事务（表查询）----------
  reqs.length = 0;
  try {
    await Promise.resolve(cloud.database.from('tasks').select('*').eq('family_id', 'fam-1')
      .order('created_at', { ascending: false }));
  } catch (e) { /* 同上 */ }
  const q = last();
  check('CC-10 表查询 URL 含 /tasks', /tasks/.test(q.url || ''), q.url);
  check('CC-11 表查询为 GET', q.method === 'GET', q.method);
  check('CC-12 表查询带 family_id 过滤', /family_id/.test(q.url || ''), q.url);
  check('CC-13 表查询带排序', /order/.test(q.url || ''), q.url);

  // ---------- 5. 域名一致性 ----------
  const hosts = new Set(reqs.concat([login || {}]).map(r => {
    const m = /^https?:\/\/([^/]+)/.exec(r.url || '');
    return m ? m[1] : '';
  }).filter(Boolean));
  check('CC-14 所有请求同一 host（只需配 1 条域名）', hosts.size <= 1, [...hosts].join(' | '));

  // ---------- 6. 请求头合规 ----------
  const anyReq = reqs[0] || login || {};
  check('CC-15 请求头无非法字符（小程序 header 限制）',
    Object.keys(anyReq.header || {}).every(k => /^[A-Za-z0-9-]+$/.test(k)),
    Object.keys(anyReq.header || {}).join(','));

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  console.log('观测到的 host：' + [...hosts].join(', '));
  process.exit(fail === 0 ? 0 : 1);
})();
