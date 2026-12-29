// 家序 · 概览卡可点击 + 负责人头像 + 配色稳定 + reopen 回写 回归测试
// 运行：node _test_overview_avatar.js
// 纯本地：不触网、不依赖微信开发者工具。

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}

const fs = require('fs');
const path = require('path');

global.wx = {
  getStorageSync() { return ''; },
  setStorageSync() {},
  removeStorageSync() {},
  showToast() {},
  navigateTo() {},
  switchTab() {},
  stopPullDownRefresh() {},
};

// ---------- 1. 负责人头像映射 ----------
const taskAvatar = require('./utils/task-avatar');
const members = [
  { id: 'm1', name: '妈妈', color: '#3157d5', avatarUrl: '', avatarKey: '' },
  { id: 'm2', name: '爸爸', color: '#137a54', avatarUrl: 'https://cdn/a.png', avatarKey: 'k2' },
  { id: 'm3', name: '妈妈', color: '#6941c6', avatarUrl: '', avatarKey: '' },
];
ok(taskAvatar.of(members, { assigneeId: 'm3', assignee: '妈妈' }, {}).color === '#6941c6', 'AV-01 assigneeId 优先，重名不错配');
ok(taskAvatar.of(members, { assignee: '爸爸' }, {}).color === '#137a54', 'AV-02 无 assigneeId 时按名字回落');
const unknown = taskAvatar.of(members, { assignee: '王阿姨' }, {});
ok(unknown !== null && !!unknown.color, 'AV-03 未知负责人仍返回色块（头像永不消失）');
ok(unknown.color === '#98a2b3', 'AV-03a 未知负责人用固定中性色，不做姓名哈希');
ok(unknown.initial === '王', 'AV-03b 未知负责人回落到姓名首字');
ok(taskAvatar.of(members, {}, {}).initial === '人', 'AV-03c 负责人为空时首字兜底「人」');
ok(taskAvatar.of(members, { assignee: '王阿姨' }, {}).avatarUrl === '', 'AV-03d 兜底色块不带过期头像 URL');
ok(taskAvatar.of(members, { assigneeId: 'm2' }, { k2: true }).avatarUrl === '', 'AV-04 失败签名 URL 被屏蔽');
ok(taskAvatar.of(members, { assigneeId: 'm2' }, {}).avatarUrl === 'https://cdn/a.png', 'AV-05 正常 URL 透传');
ok(taskAvatar.of(members, { assigneeId: 'm1' }, {}).initial === '妈', 'AV-06 无头像回落首字');

// ---------- 2. 成员配色按 id 稳定（源码契约） ----------
const cloudSrc = fs.readFileSync(path.join(__dirname, 'utils/cloud-store.js'), 'utf8');
ok(/function memberColor\(id\)/.test(cloudSrc), 'CL-01 memberColor 按 owner_id 哈希存在');
ok(/color: memberColor\(m\.owner_id\)/.test(cloudSrc), 'CL-02 成员映射使用 owner_id 取色');
ok(!/MEMBER_COLORS\[i % MEMBER_COLORS\.length\]/.test(cloudSrc), 'CL-03 旧的按索引取色已移除');

// ---------- 3. WXML 与注册契约 ----------
const idx = fs.readFileSync(path.join(__dirname, 'pages/index/index.wxml'), 'utf8');
['unclosed', 'done', 'pending'].forEach(function (s) {
  ok(idx.indexOf('data-scope="' + s + '"') !== -1, 'UI-01 统计卡 scope=' + s + ' 已绑定');
});
ok(idx.indexOf('bindtap="goFamily"') !== -1, 'UI-02 家人卡绑定家庭页');
ok(idx.indexOf('其中待接下') !== -1, 'UI-03 待接下已标注为进行中的子集');
ok(idx.indexOf('onAssigneeAvatarError') !== -1, 'UI-04 首页头像失败兜底已绑定');
ok(idx.indexOf('assignee-avatar') !== -1, 'UI-05 首页任务卡有头像节点');
ok(!/wx:if="\{\{item\.avatarColor\}\}"/.test(idx), 'UI-05a 首页头像不再被 avatarColor 条件关掉');

const fu = fs.readFileSync(path.join(__dirname, 'pages/followup/followup.wxml'), 'utf8');
const fuJs = fs.readFileSync(path.join(__dirname, 'pages/followup/followup.js'), 'utf8');
// 跟进页紧凑行负责人改为文字胶囊/行尾文字（不渲染头像 image），校验负责人降级文本与容错函数保留。
ok(fu.indexOf('{{item.assignee}}') !== -1 && fuJs.indexOf('onAssigneeAvatarError') !== -1, 'UI-06 跟进页负责人降级展示与容错处理已保留');
ok(!/wx:if="\{\{item\.avatarColor\}\}"/.test(fu), 'UI-06a 跟进页头像不再被条件关掉');
const tk = fs.readFileSync(path.join(__dirname, 'pages/tasks/tasks.wxml'), 'utf8');
ok(tk.indexOf('onAssigneeAvatarError') !== -1, 'UI-07 清单页头像失败兜底已绑定');
ok(!/wx:if="\{\{item\.avatarColor\}\}"/.test(tk), 'UI-07a 清单页头像不再被条件关掉');
const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
ok(appJson.pages.indexOf('pages/tasks/tasks') !== -1, 'UI-08 清单页已注册到 app.json');

const detailSrc = fs.readFileSync(path.join(__dirname, 'pages/detail/detail.js'), 'utf8');
ok(/patch\.viewType = 'todo'/.test(detailSrc), 'DT-01 reopen 回写 viewType');
ok(/viewType !== 'follow_up'/.test(detailSrc), 'DT-02 reopen 保留 follow_up 人工标记');

// ---------- 4. 清单页 scope 筛选实际执行 ----------
const TASKS = [
  { id: 't1', viewType: 'todo', state: 'pending', assignee: '妈妈', dueAt: 0 },
  { id: 't2', viewType: 'wait_other', state: 'active', assignee: '爸爸', dueAt: 0 },
  { id: 't3', viewType: 'done', state: 'done', assignee: '妈妈', dueAt: 0 },
  { id: 't4', viewType: 'todo', state: 'declined', assignee: '王阿姨', dueAt: 0 },
];
const mockStore = {
  createTaskStore() {
    return { list() { return Promise.resolve({ data: TASKS, error: null }); } };
  },
  listMembers() { return Promise.resolve(members); },
  groupByDue(arr) { return [{ key: 'all', label: '全部', items: arr }]; },
  dueTextOf() { return ''; },
  guardError() { return false; },
};
const storePath = require.resolve('./utils/store.js');
require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: mockStore };

let pageDef = null;
global.Page = function (o) { pageDef = o; };
const tasksPath = require.resolve('./pages/tasks/tasks.js');
delete require.cache[tasksPath];
require('./pages/tasks/tasks.js');
pageDef.setData = function (o) { Object.assign(this.data, o); };
const realLoad = pageDef.load;

function runScope(scope, title) {
  pageDef.onLoad({ scope: scope, title: title });
  pageDef.onShow();
  return new Promise(function (r) { setTimeout(r, 0); });
}

(async function () {
  await runScope('unclosed');
  ok(pageDef.data.count === 3, 'TS-01 unclosed = viewType 非 done（含 declined）');
  ok(pageDef.data.groups.some(function (g) {
    return g.key === 'declined' && g.items.some(function (i) { return i.stateLabel === '已婉拒'; });
  }), 'TS-02 declined 归入「已婉拒」独立折叠组并显式标注');

  await runScope('done');
  ok(pageDef.data.count === 1, 'TS-03 done 仅含已完成');

  await runScope('pending');
  ok(pageDef.data.count === 1, 'TS-04 pending 仅含待接下，不含已婉拒');

  await runScope('pending', encodeURIComponent('待接下'));
  ok(pageDef.data.title === '待接下', 'TS-05 中文标题解码正确');

  await runScope('bogus');
  ok(pageDef.data.scope === 'unclosed', 'TS-06 非法 scope 回落 unclosed');

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
