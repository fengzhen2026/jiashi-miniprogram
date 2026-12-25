// 详情页「任务转交」自绘成员抽屉定向测试
// 运行：node _test_transfer_picker.js
// 覆盖：排除自己/当前负责人灰显标注、带头像字段、点选绑定 assigneeId、无可转交成员提示、WXML/WXSS 契约
const path = require('path');
const fs = require('fs');
const Module = require('module');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}
const appDir = __dirname;
const toasts = [];
global.wx = {
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function (o) { toasts.push(o.title); },
  showActionSheet: function () { throw new Error('transfer 不应再调用 wx.showActionSheet'); },
  showModal: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  navigateTo: function () {},
  navigateBack: function () {},
};

const storeStub = {
  isDemoMode: function () { return false; },
  getFamilyContext: function () { return { familyId: 'f1', meId: 'u1', meName: '爸爸' }; },
  listMembers: function () { return Promise.resolve([]); },
  findMemberByName: function () { return Promise.resolve(''); },
  getTask: function () { return Promise.resolve(null); },
  createTaskStore: function () { return {}; },
};
const storePath = require.resolve(path.join(appDir, 'utils', 'store.js'));
const sMod = new Module(storePath);
sMod.filename = storePath; sMod.loaded = true; sMod.exports = storeStub;
require.cache[storePath] = sMod;

const weatherStub = {
  getTripWeather: function () { return Promise.resolve({ text: '', reason: 'failed', candidates: [] }); },
  dateLabelMd: function () { return ''; },
  stripCitySuffix: function (s) { return String(s || '').trim(); },
};
const weatherPath = require.resolve(path.join(appDir, 'utils', 'weather.js'));
const wMod = new Module(weatherPath);
wMod.filename = weatherPath; wMod.loaded = true; wMod.exports = weatherStub;
require.cache[weatherPath] = wMod;

let detailDef = null;
global.Page = function (def) { detailDef = def; };
require(path.join(appDir, 'pages', 'detail', 'detail.js'));

function makePage(data) {
  const page = Object.assign({}, detailDef);
  page.data = Object.assign({}, JSON.parse(JSON.stringify(detailDef.data || {})), data);
  page._busy = false;
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (k) {
      const keys = k.replace(/\[(\d+)\]/g, '.$1').split('.');
      let obj = this.data;
      for (let i = 0; i < keys.length - 1; i++) {
        if (!obj[keys[i]]) obj[keys[i]] = {};
        obj = obj[keys[i]];
      }
      obj[keys[keys.length - 1]] = patch[k];
    }, this);
  };
  page.signerName = function () { return '爸爸'; };
  page.updateWithLog = function (patch, logText, action) {
    page._lastUpdate = { patch: patch, logText: logText, action: action };
  };
  return page;
}

const members = [
  { id: 'u1', name: '爸爸', role: '管理员', color: '#3157d5', avatarUrl: 'https://img/a.png' },
  { id: 'u2', name: '妈妈', role: '家人', color: '#0f766e', avatarUrl: '' },
  { id: 'u3', name: '奶奶', role: '家人', color: '#c2740b', avatarUrl: '' },
  { id: 'u4', name: '爷爷', role: '家人', color: '#6d28d9', avatarUrl: '' },
  { id: 'u5', name: '外公', role: '家人', color: '#be185d', avatarUrl: '' },
  { id: 'u6', name: '外婆', role: '家人', color: '#0369a1', avatarUrl: '' },
  { id: 'u7', name: '姑姑', role: '家人', color: '#4d7c0f', avatarUrl: '' },
];

// T1 候选人含头像字段、7 人全展示（不受 6 项上限截断）；当前负责人/自己灰显标注
const p1 = makePage({
  members: members,
  activeMemberId: 'u1',
  task: { id: 't1', assignee: '爸爸', assigneeId: 'u1', state: 'pending' },
});
p1.transfer();
ok(p1.data.transferVisible === true, 'TR-01 打开自绘抽屉');
ok(p1.data.transferCandidates.length === 7, 'TR-02 7 名成员全部展示，无 6 项截断', p1.data.transferCandidates.length);
ok(p1.data.transferCandidates[0].avatarUrl === 'https://img/a.png' && p1.data.transferCandidates[0].color === '#3157d5', 'TR-03 保留头像与色块字段');
ok(p1.data.transferCandidates[0].disabled === true && p1.data.transferCandidates[0].tag === '当前负责', 'TR-04 自己且为当前负责人 → 灰显「当前负责」');
ok(p1.data.transferCandidates.slice(1).every(function (m) { return !m.disabled && m.tag === ''; }), 'TR-05 其余成员均可点选');
p1.onTransferPick({ currentTarget: { dataset: { id: 'u1' } } });
ok(!p1._lastUpdate, 'TR-06 点灰显成员不触发转交');

// T2 代操作场景：当前负责人 != 当前操作视角，二者都灰显且分别标注
const p2 = makePage({
  members: members,
  activeMemberId: 'u2',
  task: { id: 't1', assignee: '爸爸', assigneeId: 'u1', state: 'pending' },
});
p2.transfer();
ok(p2.data.transferCandidates[0].disabled && p2.data.transferCandidates[0].tag === '当前负责', 'TR-07 当前负责人灰显「当前负责」');
ok(p2.data.transferCandidates[1].disabled && p2.data.transferCandidates[1].tag === '自己', 'TR-08 当前操作视角灰显「自己」');
ok(p2.data.transferCandidates.filter(function (m) { return !m.disabled; }).length === 5, 'TR-09 代操作下剩余 5 名可转交');

// T3 点选即转交：直接绑定目标 uid + 日志留痕 + 关闭弹层
p2.onTransferPick({ currentTarget: { dataset: { id: 'u4' } } });
ok(p2.data.transferVisible === false, 'TR-10 点选后关闭抽屉');
ok(p2._lastUpdate && p2._lastUpdate.patch.assignee === '爷爷' && p2._lastUpdate.patch.assigneeId === 'u4' && p2._lastUpdate.patch.state === 'pending', 'TR-11 直接绑定目标成员 uid，不按姓名反查');
ok(p2._lastUpdate.action === 'transfer' && p2._lastUpdate.logText === '爸爸 转交给 爷爷', 'TR-12 轨迹留痕含转交动作与目标');

// T4 无可转交成员：提示 toast，不弹空抽屉
const p3 = makePage({ members: members.slice(0, 1), activeMemberId: 'u1', task: { id: 't1', assignee: '爸爸', assigneeId: 'u1' } });
toasts.length = 0;
p3.transfer();
ok(p3.data.transferVisible === false && toasts.indexOf('暂无其他家人可转交') !== -1, 'TR-13 0 候选时不弹抽屉并提示');

// T5 头像加载失败降级与关闭
const p4 = makePage({ members: members, activeMemberId: 'u1', task: { id: 't1', assignee: '妈妈', assigneeId: 'u2' } });
p4.transfer();
p4.onTransferAvatarError({ currentTarget: { dataset: { idx: 0 } } });
ok(p4.data.transferCandidates[0].avatarUrl === '', 'TR-14 头像加载失败清 url 回落首字色块');
p4.closeTransfer();
ok(p4.data.transferVisible === false, 'TR-15 取消关闭抽屉');

// T6 WXML/WXSS 契约
const wxml = fs.readFileSync(path.join(appDir, 'pages', 'detail', 'detail.wxml'), 'utf8');
const wxss = fs.readFileSync(path.join(appDir, 'pages', 'detail', 'detail.wxss'), 'utf8');
const jsSrc = fs.readFileSync(path.join(appDir, 'pages', 'detail', 'detail.js'), 'utf8');
ok(wxml.indexOf('transferCandidates') !== -1 && wxml.indexOf('onTransferPick') !== -1 && wxml.indexOf('tr-avatar') !== -1 && wxml.indexOf('tr-tag') !== -1, 'TR-16 wxml 渲染带头像与禁选标注的候选列表');
ok(wxss.indexOf('.tr-item.disabled') !== -1 && wxss.indexOf('.tr-avatar') !== -1, 'TR-17 wxss 定义灰显态与头像样式');
ok(!/transfer\(\)\s*\{[\s\S]{0,400}showActionSheet/.test(jsSrc), 'TR-18 transfer 不再调用 wx.showActionSheet');

console.log('');
console.log('任务转交选择器：' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
