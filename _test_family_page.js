// 家序 · 家庭页修复回归
// 覆盖：joinFamily 家庭名取云端档案、listMembers/listMembersDetail nameFirst 与错误态、
//       family 页 WXML 静态约束（nameFirst 绑定、无 charAt、失败态/未建家庭态、单 onShow）。
// 运行：node _test_family_page.js
// 通过 require.cache 注入 cloud / avatar / avatar-cache / remind mock，不触网。

const fs = require('fs');
const path = require('path');

const mem = {};
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast() {}, showLoading() {}, hideLoading() {}, setClipboardData() {},
  reLaunch() {}, login() {},
};

function inject(name, mock) {
  const p = path.resolve(__dirname, 'utils', name + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}

// 可动态改结果的假查询：from(table) → 链式 → then 时取 dbResults[table]() 当前值
const dbResults = {};
function fakeQuery(table) {
  const q = {};
  ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'delete'].forEach(function (m) {
    q[m] = function () { return q; };
  });
  q.then = function (fn, rej) {
    const produce = dbResults[table] || function () { return { data: [], error: null }; };
    return Promise.resolve().then(produce).then(fn, rej);
  };
  q.catch = function (fn) { return q.then().catch(fn); };
  return q;
}
const rpcResults = {};
function fakeRpc(name, params) {
  const produce = rpcResults[name] || function () { return { data: null, error: null }; };
  const p = Promise.resolve().then(function () { return produce(params); });
  return { then: function (fn, rej) { return p.then(fn, rej); }, catch: function (fn) { return p.catch(fn); } };
}

inject('cloud', {
  cloud: {
    database: { from: fakeQuery, rpc: fakeRpc },
    auth: { getSession: function () { return Promise.resolve({ data: { user: { id: 'u1', name: '测试用户' } } }); } },
  },
});
inject('avatar', {});
inject('avatar-cache', { resolve: function () { return Promise.resolve({}); } });
inject('remind', {});

const FAMILY_KEY = 'jiashi_family_ctx_v1';
const cloudStore = require('./utils/cloud-store');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

const REAL_ROWS = [
  { id: 1, family_id: 42, owner_id: 'u1', display_name: '爸爸', role: 'admin', member_kind: 'user' },
  { id: 2, family_id: 42, owner_id: 'guest_abc', display_name: '妹妹', role: 'member', member_kind: 'guest' },
];

(async function () {
  // ---------- 1. joinFamily：家庭名以云端档案为准 ----------
  mem[FAMILY_KEY] = '';
  dbResults.family_members = function () { return { data: [], error: null }; };
  rpcResults.join_family = function () { return { data: 42, error: null }; };
  dbResults.families = function () { return { data: [{ invite_code: 'AB12CD34', name: '王小明的家' }], error: null }; };
  const jr = await cloudStore.joinFamily('AB12CD34', '妈妈');
  ok('FP-01 joinFamily 成功', !jr.error, jr.error && jr.error.message);
  ok('FP-02 家庭名取云端档案（原硬编码「我们的家」）', jr.data.familyName === '王小明的家', '实际: ' + jr.data.familyName);
  ok('FP-03 邀请码沿用加入时输入值', jr.data.inviteCode === 'AB12CD34');

  // 档案查询失败 → 退回默认名，不阻断加入
  dbResults.families = function () { return { data: null, error: { code: 'RLS', message: '拒绝' } }; };
  mem[FAMILY_KEY] = '';
  const jr2 = await cloudStore.joinFamily('AB12CD34', '妈妈');
  ok('FP-04 档案查询失败降级为「我们的家」', !jr2.error && jr2.data.familyName === '我们的家', JSON.stringify(jr2.error));

  // ---------- 1.5 regenerateInviteCode：换新码并写回上下文 ----------
  rpcResults.regenerate_invite_code = function () { return { data: 'NEWCODE12', error: null }; };
  const rr = await cloudStore.regenerateInviteCode();
  ok('FP-18 重置成功回新码', !rr.error && rr.data === 'NEWCODE12');
  ok('FP-19 新码写回家庭上下文', (mem[FAMILY_KEY] || {}).inviteCode === 'NEWCODE12');
  rpcResults.regenerate_invite_code = function () { return { data: null, error: { code: 'FORBIDDEN', message: '仅创建者可重置' } }; };
  const rr2 = await cloudStore.regenerateInviteCode();
  ok('FP-20 重置失败透传 error', rr2 && rr2.error && rr2.error.message === '仅创建者可重置');

  // ---------- 2. 成员 nameFirst 与虚拟成员标记 ----------
  mem[FAMILY_KEY] = { familyId: 42, meId: 'u1', meName: '爸爸', familyName: '王小明的家', inviteCode: 'AB12CD34' };
  dbResults.family_members = function () { return { data: REAL_ROWS, error: null }; };
  const members = await cloudStore.listMembers();
  ok('FP-05 listMembers 仍返回数组（旧契约不破）', Array.isArray(members) && members.length === 2);
  ok('FP-06 nameFirst 由数据层预计算', members[0].nameFirst === '爸' && members[1].nameFirst === '妹',
     JSON.stringify(members.map(function (m) { return m.nameFirst; })));
  ok('FP-07 虚拟成员标记保持', members[1].isVirtual === true && members[0].isVirtual === false);

  // ---------- 3. listMembersDetail：失败态不再吞成空数组 ----------
  const detail = await cloudStore.listMembersDetail();
  ok('FP-08 detail 正常回 {data, error:null}', Array.isArray(detail.data) && detail.data.length === 2 && detail.error === null);
  dbResults.family_members = function () { return { data: null, error: { code: 'NETWORK', message: '网络错误' } }; };
  const detailErr = await cloudStore.listMembersDetail();
  ok('FP-09 查询失败回显 error（原实现吞成 []）', detailErr && detailErr.error && detailErr.error.code === 'NETWORK' && detailErr.data.length === 0,
     JSON.stringify(detailErr));
  const listAfterErr = await cloudStore.listMembers();
  ok('FP-10 旧契约 listMembers 失败仍回 []', Array.isArray(listAfterErr) && listAfterErr.length === 0);

  // ---------- 4. WXML / 页面静态约束 ----------
  const fwxml = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.wxml'), 'utf8');
  const dwxml = fs.readFileSync(path.resolve(__dirname, 'pages/detail/detail.wxml'), 'utf8');
  const fjs = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.js'), 'utf8');
  ok('FP-11 family.wxml 头像兜底绑定 nameFirst', fwxml.indexOf('{{item.nameFirst}}') !== -1);
  ok('FP-12 detail.wxml 两处兜底均绑定 nameFirst', (dwxml.match(/\{\{item\.nameFirst\}\}/g) || []).length === 2);
  ok('FP-13 WXML 不再出现 charAt 方法调用（WXML 不支持）',
     fwxml.indexOf('charAt(') === -1 && dwxml.indexOf('charAt(') === -1);
  ok('FP-14 family.js 无 onLoad（onShow 单入口，防双请求）', !/\bonLoad\s*\(/.test(fjs));
  ok('FP-15 family.wxml 含成员失败态与重试', fwxml.indexOf('membersError') !== -1 && fwxml.indexOf('retryMembers') !== -1);
  ok('FP-16 family.wxml 含未建家庭引导卡', fwxml.indexOf("pageState === 'noFamily'") !== -1 && fwxml.indexOf('goSetup') !== -1);
  ok('FP-17 family.js 含失败/引导处理逻辑', fjs.indexOf('listMembersDetail') !== -1 && fjs.indexOf('retryMembers') !== -1 && fjs.indexOf('goSetup') !== -1);

  // ---------- 5. 邀请码安全加固静态约束 ----------
  const swxml = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.wxml'), 'utf8');
  const sjs = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.js'), 'utf8');
  ok('FP-21 family 页含管理员专属重置入口', fwxml.indexOf('myRoleIsAdmin') !== -1 && fwxml.indexOf('resetInvite') !== -1);
  ok('FP-22 family.js 含重置确认弹窗逻辑', fjs.indexOf('regenerateInviteCode') !== -1 && fjs.indexOf('旧邀请码会立即作废') !== -1);
  ok('FP-23 setup 页不再提供自选邀请码输入', swxml.indexOf('onInviteCode') === -1 && swxml.indexOf('shuffleInvite') !== -1);
  ok('FP-24 setup.js 自选输入处理器已移除', sjs.indexOf('onInviteCode') === -1 && sjs.indexOf('shuffleInvite') !== -1);

  // ---------- 6. 批次一改版：摘要卡 / 成员横排 / 邀请两态 / 半屏邀请层 ----------
  const jwxml = fs.readFileSync(path.resolve(__dirname, 'pages/join/join.wxml'), 'utf8');
  ok('FP-25 hero 文案一行内且不含收口禁词', fwxml.indexOf('内容默认仅自己可见，标记后家人可见。') !== -1 && fwxml.indexOf('全家可见') === -1);
  ok('FP-26 摘要卡与周报跳转', fwxml.indexOf('digest-card') !== -1 && fwxml.indexOf('goReport') !== -1 && fjs.indexOf("'/pages/report/report'") !== -1);
  ok('FP-27 摘要卡失败降级（任务失败不显示 0）', fjs.indexOf('pair[0].error') !== -1 && fjs.indexOf('digest: null') !== -1);
  ok('FP-28 邀请折叠判据：真实成员数≥2，虚拟不计', fjs.indexOf('inviteFolded: realCount >= 2') !== -1 && fjs.indexOf('realCount >= 2') !== -1);
  ok('FP-29 收纳态入口在成员卡右上（＋邀请）', fwxml.indexOf('add-invite') !== -1 && fwxml.indexOf('openInviteSheet') !== -1);
  ok('FP-30 半屏邀请层含滚动穿透防护', fwxml.indexOf('inviteSheetOpen') !== -1 && fwxml.indexOf('catchtouchmove="noop"') !== -1 && fjs.indexOf('noop()') !== -1);
  ok('FP-31 弹层内重置入口按管理员裁剪', (fwxml.match(/wx:if="\{\{myRoleIsAdmin\}\}" class="reset-link"/g) || []).length === 2);
  ok('FP-32 「复制邀请码」按钮已移除（点码即复制）', fwxml.indexOf('>复制邀请码<') === -1 && fwxml.indexOf('bindtap="copyInvite"') !== -1);
  ok('FP-33 成员横排：scroll-x + 头像我角标', fwxml.indexOf('scroll-x class="members-h"') !== -1 && fwxml.indexOf('me-badge') !== -1);
  ok('FP-34 一人多号：重复称呼检测与口径提示', fjs.indexOf('dupHint') !== -1 && fwxml.indexOf('dup-hint') !== -1 && jwxml.indexOf('一人多号') !== -1);

  // ---------- 7. 方案 0.2 家庭名修改 UI（入口权限 / 校验 / RPC / 同步 / 竞态） ----------
  ok('FP-35 hero 标题行含按权限裁剪的改名入口',
    fwxml.indexOf('class="rename-entry" bindtap="openRenameFamily"') !== -1 && fwxml.indexOf('wx:if="{{canRenameFamily}}"') !== -1);
  ok('FP-36 改名弹层含输入/字数/错误位与滚动穿透防护',
    fwxml.indexOf('bindinput="onRenameInput"') !== -1 && fwxml.indexOf('bindconfirm="submitRenameFamily"') !== -1 &&
    fwxml.indexOf('{{renameError}}') !== -1 && (fwxml.match(/catchtouchmove="noop"/g) || []).length >= 3);
  const fwxss = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.wxss'), 'utf8');
  ok('FP-37 切换家庭入口在浅底 hero 上高对比可见（非白字）',
    fwxss.indexOf('.family-switch-entry') !== -1 && !/\.family-switch-entry\s*\{[^}]*color:\s*#fff\s*[;}]/i.test(fwxss));

  // 数据层：20 个 emoji（UTF-16 length=40）按码点计 20 字应放行，21 个 emoji 拦截
  let lastRenameArgs = null;
  rpcResults.rename_family = function (params) { lastRenameArgs = params; return { data: params.p_new_name, error: null }; };
  mem[FAMILY_KEY] = { familyId: 42, meId: 'u1', meName: '爸爸', familyName: '王小明的家', inviteCode: 'AB12CD34', role: '管理员' };
  const emoji20 = new Array(21).join('🏠');
  const rEmojiOk = await cloudStore.renameFamily(emoji20);
  const rEmojiBad = await cloudStore.renameFamily(emoji20 + '🏠');
  ok('FP-38 renameFamily 按码点计字（20 emoji 通过 / 21 emoji 拦截且不发 RPC）',
    !rEmojiOk.error && lastRenameArgs.p_new_name === emoji20 && rEmojiBad.error && rEmojiBad.error.code === 'INVALID_NAME');

  // 页面行为：用真实 store 门面 + mock 底层 cloud
  let familyPageDef = null;
  global.Page = function (def) { familyPageDef = def; };
  require('./pages/family/family.js');
  delete global.Page;
  function makeFamilyPage() {
    return Object.assign({}, familyPageDef, {
      data: JSON.parse(JSON.stringify(familyPageDef.data)),
      setData(patch) { for (const k in patch) this.data[k] = patch[k]; },
    });
  }
  const fkeys = require('./utils/family-keys');
  function seedFamilyCtx() {
    const ctx = { familyId: 42, meId: 'u1', meName: '爸爸', familyName: '王小明的家', inviteCode: 'AB12CD34', role: '管理员' };
    fkeys.commitFamily(ctx, { role: '管理员', displayName: '爸爸' });
    return ctx;
  }
  const storeFacade = require('./utils/store');

  // 非管理员不打开且提交被拦截
  seedFamilyCtx();
  const nonAdmin = makeFamilyPage();
  nonAdmin.setData({ demoMode: false, canRenameFamily: false, familyName: '王小明的家' });
  nonAdmin.openRenameFamily();
  nonAdmin.setData({ renameOpen: true, renameDraft: '越权改名' });
  lastRenameArgs = null;
  nonAdmin.submitRenameFamily();
  ok('FP-39 非创建者入口不打开且 submit 被拦截不发 RPC',
    nonAdmin.data.renameDraft === '越权改名' && nonAdmin.data.renameError === '仅本家庭创建者可修改家庭名' && lastRenameArgs === null);

  // 空名 / 21 字拦截，不发 RPC
  seedFamilyCtx();
  const p1 = makeFamilyPage();
  p1.setData({ demoMode: false, canRenameFamily: true, familyName: '王小明的家' });
  p1.openRenameFamily();
  p1.onRenameInput({ detail: { value: '   ' } });
  lastRenameArgs = null;
  p1.submitRenameFamily();
  const emptyErr = p1.data.renameError;
  p1.onRenameInput({ detail: { value: new Array(22).join('字') } });
  p1.submitRenameFamily();
  ok('FP-40 空名与超 20 字内联报错且不发 RPC', !!emptyErr && !!p1.data.renameError && lastRenameArgs === null, emptyErr + ' | ' + p1.data.renameError);

  // 正常改名：trim+合并空格、同步页面/ctx/列表、关闭弹层
  seedFamilyCtx();
  const p2 = makeFamilyPage();
  p2.setData({ demoMode: false, canRenameFamily: true, familyName: '王小明的家' });
  p2._epoch = storeFacade.getFamilyEpoch();
  p2.openRenameFamily();
  ok('FP-41 openRenameFamily 预填当前家庭名与字数', p2.data.renameOpen === true && p2.data.renameDraft === '王小明的家' && p2.data.renameDraftCount === 5);
  p2.onRenameInput({ detail: { value: '  张李   之家  ' } });
  await p2.submitRenameFamily();
  await new Promise(function (r) { setTimeout(r, 10); });
  const listAfterRename = storeFacade.getFamilyList() || [];
  ok('FP-42 改名成功：RPC 参数正确、页面/ctx/列表同步、弹层关闭',
    lastRenameArgs && lastRenameArgs.p_family_id === 42 && lastRenameArgs.p_new_name === '张李 之家' &&
    p2.data.familyName === '张李 之家' && p2.data.renameOpen === false &&
    storeFacade.getFamilyContext().familyName === '张李 之家' &&
    (listAfterRename.filter(function (x) { return x.familyId === 42; })[0] || {}).familyName === '张李 之家',
    JSON.stringify({ args: lastRenameArgs, data: p2.data.familyName, ctx: storeFacade.getFamilyContext().familyName }));

  // 切家竞态：请求未回时 epoch 变化，回包不得覆盖当前家名
  seedFamilyCtx();
  const p3 = makeFamilyPage();
  p3.setData({ demoMode: false, canRenameFamily: true, familyName: '王小明的家' });
  p3._epoch = storeFacade.getFamilyEpoch();
  p3.openRenameFamily();
  p3.onRenameInput({ detail: { value: '旧家改名结果' } });
  let releaseDeferred = null;
  rpcResults.rename_family = function (params) {
    return new Promise(function (resolve) { releaseDeferred = function () { resolve({ data: params.p_new_name, error: null }); }; });
  };
  p3.submitRenameFamily();
  await new Promise(function (r) { setTimeout(r, 5); });
  fkeys.bumpEpoch();
  releaseDeferred();
  await new Promise(function (r) { setTimeout(r, 10); });
  ok('FP-43 改名在途切家后旧回包被 epoch 丢弃并关闭弹层', p3.data.familyName === '王小明的家' && p3.data.renameBusy === false && p3.data.renameOpen === false);
  rpcResults.rename_family = function (params) { return { data: params.p_new_name, error: null }; };

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail) process.exitCode = 1;
})().catch(function (e) {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
