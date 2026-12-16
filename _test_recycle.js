// 家序 · 回收站权限边界与过期清理回归
// 运行：node _test_recycle.js
// 覆盖：purge owner 守卫 / purgeExpired 条件 / 本地清理 / UI 守卫 / 删除异常兜底
const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const mem = { 'jiashi_family_ctx_v1': { familyId: 'f1', meId: 'u1', meName: '爸爸' } };
global.wx = {
  getStorageSync: function (k) { return mem[k] === undefined ? '' : mem[k]; },
  setStorageSync: function (k, v) { mem[k] = v; },
  removeStorageSync: function (k) { delete mem[k]; },
  showToast: function () {}, showModal: function () {}, showLoading: function () {}, hideLoading: function () {},
};

// 拦截云模块，只观察请求条件，不发网络请求。
const cloudPath = require.resolve(path.join(__dirname, 'utils', 'cloud.js'));
const seen = [];
let deleteResult = { data: [], error: null };
function builder() {
  return {
    filters: [],
    eq: function (k, v) { this.filters.push(['eq', k, v]); return this; },
    gt: function (k, v) { this.filters.push(['gt', k, v]); return this; },
    gte: function (k, v) { this.filters.push(['gte', k, v]); return this; },
    lt: function (k, v) { this.filters.push(['lt', k, v]); return this; },
    order: function () { return this; },
    select: function () { seen.push(this.filters.slice()); return Promise.resolve(deleteResult); },
    update: function () { return this; },
    delete: function () { return this; },
    single: function () { return Promise.resolve({ data: null, error: null }); },
  };
}
const fakeCloud = {
  auth: { getSession: function () { return Promise.resolve({ data: { user: { id: 'u1' } } }); } },
  database: { from: function () { return builder(); } },
};
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true, exports: { cloud: fakeCloud },
};

const cloudStore = require(path.join(__dirname, 'utils', 'cloud-store.js'));
const localStore = require(path.join(__dirname, 'utils', 'local-store.js'));

(async function () {
  const cs = cloudStore.createTaskStore();

  seen.length = 0;
  deleteResult = { data: [], error: null };
  let r = await cs.purge('t1');
  const hasOwner = seen.some(function (f) {
    return f.some(function (x) { return x[0] === 'eq' && x[1] === 'owner_id' && x[2] === 'u1'; });
  });
  ok(hasOwner, 'RCY-01 purge 显式带 owner_id 过滤', seen);
  ok(!!r.error && r.error.code === 'NOT_FOUND_OR_FORBIDDEN', 'RCY-02 非创建者彻底删除被拒', r);

  deleteResult = { data: [{ id: 1 }], error: null };
  r = await cs.purge('t1');
  ok(!r.error && r.data.purged === 1, 'RCY-03 创建者可彻底删除', r);

  seen.length = 0;
  deleteResult = { data: [], error: null };
  const before = Date.now();
  await cs.purgeExpired();
  const f = seen[0] || [];
  const lt = f.find(function (x) { return x[0] === 'lt' && x[1] === 'deleted_at'; });
  ok(!!lt && lt[2] < before && lt[2] > before - 31 * 86400000, 'RCY-04 过期清理使用 30 天截止线', lt);
  ok(f.some(function (x) { return x[0] === 'gt' && x[1] === 'deleted_at' && x[2] === 0; }),
    'RCY-05 过期清理不碰正常记录', f);

  const now = Date.now();
  mem['jiashi_tasks_v1'] = [
    { id: 'a', title: '正常', deletedAt: 0 },
    { id: 'b', title: '新删', deletedAt: now - 1000 },
    { id: 'c', title: '过期', deletedAt: now - 31 * 86400000 },
  ];
  const lr = await localStore.createTaskStore().purgeExpired();
  const left = mem['jiashi_tasks_v1'];
  ok(lr.data.purged === 1 && left.length === 2 && !left.some(function (t) { return t.id === 'c'; }),
    'RCY-06 本地过期清理只移除过期项', { lr: lr.data, left: left.map(function (t) { return t.id; }) });

  const wxml = fs.readFileSync(path.join(__dirname, 'pages', 'recycle', 'recycle.wxml'), 'utf8');
  ok(/wx:if="\{\{item\.canPurge\}\}"/.test(wxml), 'RCY-07 非创建者隐藏彻底删除按钮');
  const detail = fs.readFileSync(path.join(__dirname, 'pages', 'detail', 'detail.js'), 'utf8');
  const section = detail.slice(detail.indexOf('removeTask()'), detail.indexOf('onUnload()'));
  ok(/\}\)\.catch\(function \(e\)/.test(section), 'RCY-08 删除异常有兜底提示');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
