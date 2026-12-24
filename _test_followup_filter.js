// 跟进页列表渲染回归：防止 applyFilter 缺 members / self 导致计数有值但列表为空
const path = require('path');
const Module = require('module');
const appDir = __dirname;

let pass = 0, fail = 0;
const ok = (cond, name, extra) => {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
};
const wait = ms => new Promise(r => setTimeout(r, ms));

let listImpl = () => Promise.resolve({ data: [], error: null });
let membersImpl = () => Promise.resolve([{ id: 'u1', name: '爸爸', color: '#3157d5' }]);
let guardCalls = 0;
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e));

global.wx = {
  getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {},
  showToast: () => {}, showModal: () => {}, showActionSheet: () => {},
  showLoading: () => {}, hideLoading: () => {}, navigateTo: () => {},
};
global.Page = def => { global.__followupDef = def; };

const storePath = require.resolve(path.join(appDir, 'utils', 'store.js'));
const stub = new Module(storePath);
stub.filename = storePath;
stub.loaded = true;
stub.exports = {
  createTaskStore: () => ({ list: () => listImpl() }),
  listMembers: () => membersImpl(),
  guardError: () => { guardCalls++; return false; },
  groupByDue: (arr) => arr.length ? [{ key: 'today', label: '今天', items: arr }] : [],
  dueTextOf: t => t.dueText || '',
};
require.cache[storePath] = stub;
require(path.join(appDir, 'pages', 'followup', 'followup.js'));

function makePage() {
  const p = Object.assign({}, global.__followupDef);
  p.data = JSON.parse(JSON.stringify(global.__followupDef.data || {}));
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach(k => {
      const ks = k.split('.');
      let o = this.data;
      for (let i = 0; i < ks.length - 1; i++) { if (!o[ks[i]]) o[ks[i]] = {}; o = o[ks[i]]; }
      o[ks[ks.length - 1]] = patch[k];
    }, this);
    if (cb) cb.call(this);
  };
  return p;
}
const countItems = p => p.data.groups.reduce((n, g) => n + g.items.length, 0);

const TASKS = [];
for (let i = 0; i < 12; i++) {
  TASKS.push({ id: 't' + i, title: '待我处理' + i, viewType: 'todo', state: 'active', assignee: '爸爸', dueAt: Date.now() + 3600000 });
}
TASKS.push({ id: 'w1', title: '等对方', viewType: 'wait_other', state: 'active', assignee: '妈妈' });
TASKS.push({ id: 'f1', title: '需跟进', viewType: 'follow_up', state: 'active', assignee: '爸爸' });
TASKS.push({ id: 'd1', title: '已完成', viewType: 'done', state: 'done', assignee: '爸爸' });

(async () => {
  // F1 load 后计数与列表一致（原缺陷：tabs 有 12，groups 为空）
  listImpl = () => Promise.resolve({ data: TASKS, error: null });
  membersImpl = () => Promise.resolve([{ id: 'u1', name: '爸爸', color: '#3157d5' }]);
  let p = makePage();
  p.onLoad();
  await wait(20);
  ok(p.data.viewState === 'ready' && p.data.tabs[0].count === 12 && countItems(p) === 12,
    'F1 待我处理计数与渲染条目一致', { tabs: p.data.tabs, groups: countItems(p) });
  ok(p.data.groups[0].items[0].avatarInitial === '爸' && p.data.groups[0].items[0].avatarColor === '#3157d5',
    'F1a 成员头像正确匹配', p.data.groups[0].items[0]);

  // F2 四个 tab 按 viewType 正确过滤
  const expected = { todo: 12, wait_other: 1, follow_up: 1, done: 1 };
  for (const key of Object.keys(expected)) {
    p.switchTab({ currentTarget: { dataset: { key } } });
    ok(countItems(p) === expected[key], 'F2 tab=' + key + ' 过滤条目=' + expected[key], countItems(p));
  }

  // F3 成员接口 reject 不阻塞列表，头像走首字兜底
  membersImpl = () => Promise.reject(new Error('members fail'));
  p = makePage();
  p.onLoad();
  await wait(20);
  ok(p.data.viewState === 'ready' && countItems(p) === 12, 'F3 成员加载失败不阻塞列表', { viewState: p.data.viewState, groups: countItems(p) });
  ok(p.data.groups[0].items[0].avatarInitial === '爸' &&
     p.data.groups[0].items[0].avatarColor === '#98a2b3' && !p.data.groups[0].items[0].avatarUrl,
    'F3a 无成员时按负责人首字与中性色兜底', p.data.groups[0].items[0]);

  // F4 头像加载失败回调不因 self 未定义报错
  p.onAssigneeAvatarError({ currentTarget: { dataset: { gi: 0, idx: 0, key: 'k1' } } });
  ok(p._failedAvatars.k1 === true && p.data.groups[0].items[0].avatarUrl === '',
    'F4 头像失败兜底正常');

  // F5 load 完成前切 tab 不抛错
  membersImpl = () => Promise.resolve([]);
  p = makePage();
  p.switchTab({ currentTarget: { dataset: { key: 'wait_other' } } });
  ok(countItems(p) === 0, 'F5 load 前切换 tab 安全兜底');
  await p.load();
  ok(countItems(p) === 1, 'F5a load 后按当前 activeTab 渲染', countItems(p));

  // F6 主列表读取失败走错误态
  guardCalls = 0;
  listImpl = () => Promise.resolve({ data: null, error: { code: 'NO_SESSION' } });
  p = makePage();
  p.onLoad();
  await wait(20);
  ok(p.data.viewState === 'error' && guardCalls === 1, 'F6 主列表失败显示错误态并触发守卫');

  // F7 listMembers reject 且 taskStore.list reject 时不产生未捕获拒绝
  listImpl = () => Promise.reject(new Error('list fail'));
  p = makePage();
  await p.load();
  ok(p.data.viewState === 'error' && unhandled.length === 0, 'F7 无未捕获 Promise 拒绝', unhandled.length);

  console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
