// 虚拟（占位）成员 + 完整版 A 邀请闭环专项测试
// 覆盖：cloud-store RPC 参数契约与 RLS 规避前提 / store 门面 demo 拒绝 / 收集页虚拟标识与弹层与分享与 onShow 刷新 /
//       pages/join/join 落地页边界与同名认领防错并 / family 页计数分离与合并移除。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const appDir = __dirname;
const realAi = require('./utils/ai');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name); }
  else {
    fail += 1;
    console.log('FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 全局 wx 与 setData 模拟 ----------
const storage = {};
const wxCalls = { toasts: [], modals: [], actionSheets: [], switchTabs: [], clipboard: [], reLaunch: [] };
let modalResponder = null;
let actionSheetResponder = null;
const wxBase = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  showToast: (o) => { wxCalls.toasts.push(o && o.title); },
  showModal: (o) => {
    wxCalls.modals.push(o);
    if (modalResponder) {
      const r = modalResponder(o);
      if (r !== undefined && o && o.success) o.success(r);
    }
  },
  showActionSheet: (o) => {
    wxCalls.actionSheets.push(o);
    if (actionSheetResponder) {
      const r = actionSheetResponder(o);
      if (r !== undefined && o && o.success) o.success(r);
    }
  },
  setClipboardData: (o) => { wxCalls.clipboard.push(o && o.data); if (o && o.success) o.success(); },
  switchTab: (o) => { wxCalls.switchTabs.push(o && o.url); },
  navigateTo: () => {},
  redirectTo: () => {},
  reLaunch: (o) => { wxCalls.reLaunch.push(o && o.url); },
  login: (o) => { if (o && o.success) o.success({ code: 'wx_code_test' }); },
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wx_test_appid' } }),
  request: (o) => { if (o && o.fail) o.fail(new Error('test offline')); },
  showLoading: () => {},
  hideLoading: () => {},
};
global.wx = wxBase;

function makePage(def) {
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)) });
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => {
      if (k.indexOf('.') !== -1) {
        const parts = k.split('.');
        let o = p.data;
        for (let i = 0; i < parts.length - 1; i += 1) {
          const seg = parts[i];
          const m = seg.match(/^(.*)\[(\d+)\]$/);
          if (m) o = o[m[1]][Number(m[2])];
          else o = o[seg];
        }
        const last = parts[parts.length - 1];
        const m = last.match(/^(.*)\[(\d+)\]$/);
        if (m) o[m[1]][Number(m[2])] = patch[k];
        else o[last] = patch[k];
      } else {
        p.data[k] = patch[k];
      }
    });
    if (cb) cb();
  };
  return p;
}

function loadFresh(relPath) {
  const full = require.resolve(path.join(appDir, relPath));
  delete require.cache[full];
  let captured = null;
  const prevPage = global.Page;
  global.Page = (d) => { captured = d; };
  require(full);
  global.Page = prevPage;
  return captured;
}

// ---------- 可控桩注册表 ----------
const backend = {
  session: { user: { id: 'u1', name: '我' } },
  familyRows: [],
  rpcCalls: [],
  rpcImpl: null,
  queries: [],
  queryImpl: null,
};
let facadeStub = null; // 页面用 ../../utils/store 桩
let cloudAuthStub = { signInWithWechat: () => Promise.resolve({ data: backend.session, error: null }) };

const cloudBackend = {
  auth: {
    getSession: () => Promise.resolve({ data: backend.session, error: null }),
    signInWithWechat: (c, a) => cloudAuthStub.signInWithWechat(c, a),
  },
  database: {
    rpc: (name, params) => {
      backend.rpcCalls.push({ name, params });
      return backend.rpcImpl ? backend.rpcImpl(name, params) : Promise.resolve({ data: null, error: { message: 'unstubbed rpc ' + name } });
    },
    from: (table) => {
      const q = { table, cols: '', conds: [], limitN: null };
      const chain = {
        select(c) { q.cols = c; return chain; },
        eq(k, v) { q.conds.push([k, v]); return chain; },
        limit(n) { q.limitN = n; return chain; },
        insert(row) { q.inserted = row; return chain; },
        update(row) { q.updated = row; return chain; },
        then(res, rej) {
          backend.queries.push(q);
          return Promise.resolve(backend.queryImpl ? backend.queryImpl(q) : { data: [], error: null }).then(res, rej);
        },
      };
      return chain;
    },
  },
};

const origLoad = Module._load;
Module._load = function (req, parent) {
  const pf = (parent && parent.filename) || '';
  if (req === './cloud' && /cloud-store\.js$/.test(pf)) return { cloud: cloudBackend };
  if (req === './avatar' && /cloud-store\.js$/.test(pf)) return { toDataUrl: () => Promise.resolve('') };
  if (req === './avatar-cache' && /cloud-store\.js$/.test(pf)) {
    return { resolve: () => Promise.resolve({}), signOne: () => Promise.resolve('') };
  }
  if (req === '../../utils/store' && facadeStub && /pages[\\/]/.test(pf)) return facadeStub;
  if (req === '../../utils/push') {
    return { requestAuth: () => Promise.resolve(false), syncTaskPlans: () => Promise.resolve() };
  }
  if (req === '../../utils/llm-engine') {
    return { shouldRefine: () => false, refine: (base) => Promise.resolve(Object.assign({}, base)) };
  }
  if (req === '../../utils/p2-client') {
    return { getDraft: () => Promise.resolve(null), confirmDraft: () => Promise.resolve({}) };
  }
  if (req === '../../utils/cloud' && /pages[\\/]/.test(pf)) return { cloud: { auth: { signInWithWechat: (c, a) => cloudAuthStub.signInWithWechat(c, a) } } };
  return origLoad.apply(this, arguments);
};

(async function run() {
  // ==================== A. cloud-store 数据层契约 ====================
  Object.keys(storage).forEach((k) => delete storage[k]);
  backend.session = { user: { id: 'u1', name: '我' } };
  backend.familyRows = [
    { id: 11, family_id: 7, owner_id: 'wx:u1', display_name: '我', role: 'admin', member_kind: 'user', avatar_key: '' },
    { id: 12, family_id: 7, owner_id: 'wx:u2', display_name: '妈妈', role: 'member', member_kind: 'user', avatar_key: '' },
    { id: 13, family_id: 7, owner_id: 'guest_0123456789abcdef0123456789abcdef', display_name: '小宝', role: 'member', member_kind: 'guest', avatar_key: '' },
    { id: 14, family_id: 7, owner_id: 'guest_legacyfakeid000000000000001', display_name: '爷爷', role: 'member', member_kind: 'user', avatar_key: '' },
  ];
  storage.jiashi_family_ctx_v1 = { familyId: 7, familyName: '测试家', meId: 'u1', meName: '我', inviteCode: 'A7K9M2QX' };
  backend.queryImpl = (q) => {
    if (q.table === 'family_members' && !q.inserted) return { data: backend.familyRows, error: null };
    if (q.table === 'tasks') return { data: [{ id: 101 }, { id: 102 }, { id: 103 }], error: null };
    return { data: [], error: null };
  };
  backend.rpcImpl = (name) => {
    if (name === 'add_guest_member') return Promise.resolve({ data: { id: 88, ownerId: 'guest_deadbeef0123456789abcdef012345', name: '外婆', isVirtual: true }, error: null });
    if (name === 'remove_guest_member') return Promise.resolve({ data: { removed: true, tasksReleased: 2 }, error: null });
    if (name === 'claim_guest_member') return Promise.resolve({ data: { claimed: true, movedTasks: 3, targetOwnerId: 'wx:u1' }, error: null });
    if (name === 'get_invite_info') return Promise.resolve({ data: { valid: true, familyId: 7, familyName: '测试家', inviterName: '我' }, error: null });
    return Promise.resolve({ data: null, error: null });
  };

  const cs = require(path.join(appDir, 'utils', 'cloud-store.js'));
  const members = await cs.listMembers();
  ok(members.length === 4 && members[0].isVirtual === false && members[2].isVirtual === true, 'CS-01 listMembers 按 member_kind 映射 isVirtual', members.map((m) => [m.name, m.isVirtual]));
  ok(members[2].memberRowId === 13 && members[2].id.indexOf('guest_') === 0 && members[2].isMe === false, 'CS-02 虚拟成员 memberRowId=行主键、id=owner_id、isMe=false');
  ok(typeof cs.isVirtualOwnerId === 'function' && cs.isVirtualOwnerId('guest_abc') === true && cs.isVirtualOwnerId('wx:abc') === false && cs.isVirtualOwnerId('') === false, 'CS-03 isVirtualOwnerId 纯函数前缀判定');

  backend.rpcCalls.length = 0;
  const addR = await cs.addGuestMember('  外婆  ');
  ok(backend.rpcCalls[0].name === 'add_guest_member' && backend.rpcCalls[0].params.p_name === '外婆' && Number(backend.rpcCalls[0].params.p_family_id) === 7, 'CS-04 addGuestMember 调 RPC 参数 trim 且带 familyId', backend.rpcCalls[0]);
  ok(addR.data && addR.data.id === 'guest_deadbeef0123456789abcdef012345' && addR.data.memberRowId === 88 && addR.data.isVirtual === true, 'CS-05 addGuestMember 返回映射 memberRowId 与 owner_id');
  backend.rpcCalls.length = 0;
  const emptyR = await cs.addGuestMember('   ');
  ok(emptyR.error && backend.rpcCalls.length === 0, 'CS-06 空称呼前端拦截不发 RPC');

  await cs.removeGuestMember(13);
  await cs.claimGuestMember(13, 'wx:u2');
  await cs.claimGuestMember(13);
  ok(backend.rpcCalls.some((c) => c.name === 'remove_guest_member' && c.params.p_member_id === 13), 'CS-07 removeGuestMember 传数字行主键');
  const claims = backend.rpcCalls.filter((c) => c.name === 'claim_guest_member');
  ok(claims[0].params.p_target_owner_id === 'wx:u2' && !Object.prototype.hasOwnProperty.call(claims[1].params, 'p_target_owner_id'), 'CS-08 claimGuestMember 指定目标传参、缺省不带 key 走服务端 auth.uid()');

  // 无家庭上下文时 getInviteInfo 仍可用（被邀请人未入家庭）
  storage.jiashi_family_ctx_v1 = { familyId: 0, meId: '' };
  backend.rpcCalls.length = 0;
  const invR = await cs.getInviteInfo('a7k9m2qx');
  ok(invR.data && invR.data.valid === true && backend.rpcCalls[0].params.p_invite === 'A7K9M2QX', 'CS-09 getInviteInfo 无家庭上下文仍可调且邀请码转大写', backend.rpcCalls[0]);

  // 恢复上下文测 countAssigneeTasks
  storage.jiashi_family_ctx_v1 = { familyId: 7, meId: 'u1', meName: '我' };
  const cntR = await cs.countAssigneeTasks('guest_0123456789abcdef0123456789abcdef');
  const tq = backend.queries.filter((q) => q.table === 'tasks').pop();
  ok(cntR.data === 3 && tq.conds.some((c) => c[0] === 'assignee_id' && String(c[1]).indexOf('guest_') === 0), 'CS-10 countAssigneeTasks 按 assignee_id 计数');

  // ==================== A2. 门面 demo 拒绝 ====================
  facadeStub = null;
  const csPath = require.resolve(path.join(appDir, 'utils', 'cloud-store.js'));
  delete require.cache[csPath];
  // 通过真实 local-store 切 demo 模式验证门面
  const localStore = require(path.join(appDir, 'utils', 'local-store.js'));
  localStore.setMode('demo');
  const realFacade = require(path.join(appDir, 'utils', 'store.js'));
  const dR1 = await realFacade.addGuestMember('测试');
  const dR2 = await realFacade.getInviteInfo('ABC12345');
  ok(dR1.error && dR1.error.code === 'DEMO_MODE' && dR2.error && dR2.error.code === 'DEMO_MODE', 'FAC-GUEST-01 门面演示模式拒绝建占位/查邀请', dR1.error);
  localStore.setMode('live');

  // ==================== B. 收集页占位交互 ====================
  const calls = { taskCreate: [], addedNames: [] };
  const colState = {
    demo: false,
    members: [
      { id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' },
    ],
    listMembersImpl: null,
  };
  facadeStub = {
    isDemoMode: () => colState.demo,
    getFamilyContext: () => ({ familyId: '7', meId: 'wx:u1', meName: '我', inviteCode: 'A7K9M2QX' }),
    getSession: () => Promise.resolve({ user: { id: 'wx:u1' } }),
    getCity: () => null,
    setCity: () => {},
    getInviteCode: () => Promise.resolve('A7K9M2QX'),
    listMembers: () => colState.listMembersImpl ? colState.listMembersImpl() : Promise.resolve(colState.members.map((m) => Object.assign({}, m))),
    listMembersDetail: () => colState.listMembersImpl ? colState.listMembersImpl().then((data) => ({ data, error: null })) : Promise.resolve({ data: colState.members.map((m) => Object.assign({}, m)), error: null }),
    listMemory: () => Promise.resolve([]),
    findSimilar: () => [],
    createTaskStore: () => ({
      list: () => Promise.resolve({ data: [] }),
      create: (p) => { calls.taskCreate.push(p); return Promise.resolve({ data: { id: 't_new_1' } }); },
    }),
    addGuestMember: (name) => {
      calls.addedNames.push(name);
      const g = { id: 'guest_new999', name, isVirtual: true, memberRowId: 99, color: '#137a54' };
      colState.members.push(g);
      return Promise.resolve({ data: { id: g.id, name, isVirtual: true, memberRowId: 99 }, error: null });
    },
    isVirtualOwnerId: (id) => String(id || '').indexOf('guest_') === 0,
    guardError: () => {},
    markGuideDone: () => {},
  };

  const collectDef = loadFresh('pages/collect/collect.js');
  async function makeCollect(raw) {
    const p = makePage(collectDef);
    p.onLoad({});
    await wait(30);
    p.onShow(); // 对齐真实生命周期：onLoad 后紧跟首次 onShow（标记 _enteredOnce）
    await wait(5);
    if (raw) {
      p.data.rawText = raw;
      p._applyDraft(realAi.parseText(raw, p.aiCtx || {}));
    }
    return p;
  }

  // B1 初始含 + 添加家人 chip 静态检查
  const colWxml = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxml'), 'utf8');
  const colWxss = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxss'), 'utf8');
  ok(colWxml.indexOf('bindtap="openMemberSheet"') !== -1 && colWxml.indexOf('open-type="share"') !== -1 && colWxml.indexOf('owner-pending-tag') !== -1 && colWxml.indexOf('wx:key="id"') !== -1, 'CO-01 wxml 含添加家人 chip、分享按钮、待加入徽标与稳定 key');
  ok(colWxss.indexOf('.owner-chip.guest') !== -1 && colWxss.indexOf('dashed') !== -1 && colWxss.indexOf('.owner-result.warn') !== -1 && colWxss.indexOf('width: 100% !important') !== -1, 'CO-02 wxss 定义虚线占位 chip、琥珀说明样式与按钮整行铺满规则');

  // B2 点选已有虚拟成员（先建一个孩子占位）
  colState.members = [
    { id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' },
    { id: 'guest_mom0001', name: '妈妈', isVirtual: true, memberRowId: 21, color: '#d92d20' },
    { id: 'wx:u2', name: '爸爸', isVirtual: false, memberRowId: 22, color: '#137a54' },
  ];
  let p = await makeCollect('明天下午去接孩子放学');
  ok(p.data.ownerMembers.length === 3 && p.data.ownerMembers[1].isVirtual === true && p.data.ownerMembers[2].isVirtual === false, 'CO-03 ownerMembers 带 isVirtual 标记');
  p.onOwnerChipTap({ currentTarget: { dataset: { idx: 1 } } });
  await wait(5);
  ok(p.data.assigneeVirtual === true && p.data.draft.assigneeId === 'guest_mom0001' && p.data.draft.viewType === 'wait_other', 'CO-04 选中虚拟 chip 写入 guest assigneeId 与 wait_other');
  ok(p.data.ownerResultText.indexOf('（未加入）') !== -1 && p.data.ownerResultText.indexOf('由你跟进提醒') !== -1 && p.data.ownerResultText.indexOf('需对方接下') === -1, 'CO-05 虚拟成员说明文案不误导「对方接下」', p.data.ownerResultText);
  ok(p.data.saveButtonText === '确认创建（给妈妈）', 'CO-06 虚拟成员主按钮文案「确认创建（给妈妈）」', p.data.saveButtonText);
  ok(wx.getStorageSync(p._ownerMemoryKey()) === '妈妈', 'CO-07 手动点虚拟成员同样写入归属记忆');

  // 先切回真实「爸爸」验证常规口径恢复（放在 confirmSave 前，避免成功后草稿已清空点不动 chip）
  p.onOwnerChipTap({ currentTarget: { dataset: { idx: 2 } } });
  await wait(5);
  ok(p.data.assigneeVirtual === false && p.data.ownerResultText.indexOf('需对方接下') !== -1 && p.data.saveButtonText === '确认创建（派给 爸爸）', 'CO-10 切回已加入微信成员恢复原有口径');

  // 再切回虚拟「妈妈」测真实保存落库
  p.onOwnerChipTap({ currentTarget: { dataset: { idx: 1 } } });
  await wait(5);
  p.confirmSave();
  await wait(10);
  const created = calls.taskCreate[calls.taskCreate.length - 1];
  ok(created && created.assigneeId === 'guest_mom0001' && created.assignee === '妈妈' && created.viewType === 'wait_other' && created.state === 'pending', 'CO-08 保存虚拟归属落库参数正确且不触发 unknown 拦截', created);
  ok(!wxCalls.modals.some((m) => m.title === '负责人不在家庭成员中'), 'CO-09 虚拟成员属于合法家庭成员，不误弹负责人不在成员中');

  // B3 弹层添加占位并自动选中
  colState.members = [{ id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' }];
  p = await makeCollect('周六上午买画笔');
  p.openMemberSheet();
  await wait(5);
  ok(p.data.memberSheetOpen === true, 'CO-11 openMemberSheet 打开半屏弹层且不改 draft');
  p.onGuestQuickTap({ currentTarget: { dataset: { name: '小宝' } } });
  ok(p.data.guestName === '小宝', 'CO-12 快捷称呼一键填入');
  p.submitGuestMember();
  await wait(20);
  ok(calls.addedNames.indexOf('小宝') !== -1 && p.data.memberSheetOpen === false && p.data.guestSubmitting === false, 'CO-13 提交建占位成功后关闭弹层');
  ok(p.data.memberIds.indexOf('guest_new999') !== -1 && p.data.draft.assigneeId === 'guest_new999' && p.data.assigneeVirtual === true && p.data.assigneeIndex === p.data.memberIds.indexOf('guest_new999'), 'CO-14 新建占位后自动刷新 chips 并选中派活', { ids: p.data.memberIds, a: p.data.draft.assigneeId });

  // 空称呼与超长校验
  calls.addedNames.length = 0;
  p.openMemberSheet();
  p.data.guestName = '   ';
  p.submitGuestMember();
  ok(calls.addedNames.length === 0, 'CO-15 空称呼不发 addGuestMember');
  p.data.guestName = '一二三四五六七八九十十一十二三';
  p.submitGuestMember();
  ok(calls.addedNames.length === 0, 'CO-16 超 12 字称呼前端拦截');
  p.closeMemberSheet();

  // B4 分享参数编码
  p.guestName = '';
  p.setData({ guestName: '妈妈', inviteCodeText: 'A7K9M2QX' });
  const share = p.onShareAppMessage();
  ok(share.title === '邀请你加入家庭协作，共同跟进家事安排' && share.path.indexOf('/pages/join/join?inviteCode=A7K9M2QX') === 0 && share.path.indexOf('suggest=%E5%A6%88%E5%A6%88') !== -1, 'CO-17 onShareAppMessage path 带 inviteCode 与 encode 后的 suggest', share);
  p.setData({ guestName: '' });
  ok(p.onShareAppMessage().path === '/pages/join/join?inviteCode=A7K9M2QX', 'CO-18 无 suggest 时 path 不带多余参数');

  // B5 onShow 二次进入静默刷新：不覆盖手动选择且重定位索引
  p = await makeCollect('周日下午整理书包');
  // 手动选「我」之外的成员后模拟外部成员顺序变化
  colState.listMembersImpl = () => Promise.resolve([
    { id: 'wx:new0', name: '姑姑', color: '#111' },
    { id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' },
    { id: 'guest_new999', name: '小宝', isVirtual: true, memberRowId: 99 },
  ]);
  await p._refreshMembersOnly();
  await wait(5);
  const targetIdx = p.data.memberNames.indexOf('小宝');
  p.onOwnerChipTap({ currentTarget: { dataset: { idx: targetIdx } } });
  await wait(5);
  // 外部顺序再次变化（把小宝挪到 index 0），同时 draft 中故意保留旧的 assigneeId 也应重定位到最新 index
  colState.listMembersImpl = () => Promise.resolve([
    { id: 'guest_new999', name: '小宝', isVirtual: true, memberRowId: 99 },
    { id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' },
    { id: 'wx:new0', name: '姑姑', color: '#111' },
  ]);
  p.onShow();
  await wait(15);
  ok(p.data.draft.assignee === '小宝' && p.data.assigneeIndex === 0 && p.data.draft.assigneeId === 'guest_new999' && p.data.assigneeVirtual === true, 'CO-19 onShow 成员重排静默刷新不丢手动派单且重定位索引', { a: p.data.draft.assignee, idx: p.data.assigneeIndex });

  // B6 虚拟负责人已被别处删除：标 assigneeUnknown 防止保存失效 ID
  colState.listMembersImpl = () => Promise.resolve([
    { id: 'wx:u1', name: '我', isMe: true, color: '#3157d5' },
  ]);
  await p._refreshMembersOnly();
  await wait(5);
  ok(p.data.draft.assigneeUnknown === true, 'CO-20 原虚拟成员已被删除/合并时阻止保存失效 assigneeId');

  // B7 演示模式不开添加家人弹层
  colState.demo = true;
  colState.listMembersImpl = null;
  p = await makeCollect('明天交水电费');
  p.openMemberSheet();
  ok(p.data.memberSheetOpen === false, 'CO-21 演示模式不弹真实成员添加层');
  colState.demo = false;

  // ==================== C. pages/join/join 落地页 ====================
  const jCalls = { getInviteInfo: [], joinFamily: [], claim: [], setMode: [], countTasks: [] };
  const jState = {
    restoreResult: { data: null, error: { code: 'NO_FAMILY' } },
    members: [],
    claimConfirm: true,
    inviteError: null,
  };
  facadeStub = {
    isDemoMode: () => false,
    setMode: (m) => { jCalls.setMode.push(m); },
    markOnboarded: () => {},
    getInviteInfo: (code) => {
      jCalls.getInviteInfo.push(code);
      if (jState.inviteError) return Promise.resolve({ data: null, error: jState.inviteError });
      return Promise.resolve({ data: { valid: true, familyId: 7, familyName: '豆豆家', inviterName: '爸爸' }, error: null });
    },
    restoreFamily: () => Promise.resolve(jState.restoreResult),
    joinFamily: (code, who) => {
      jCalls.joinFamily.push([code, who]);
      if (jState.joinErr) return Promise.resolve({ data: null, error: { message: jState.joinErr } });
      return Promise.resolve({ data: { familyId: 7, familyName: '豆豆家' }, error: null });
    },
    listMembers: () => Promise.resolve(jState.members),
    countAssigneeTasks: (aid) => { jCalls.countTasks.push(aid); return Promise.resolve({ data: 3, error: null }); },
    claimGuestMember: (rowId, target) => { jCalls.claim.push([rowId, target]); return Promise.resolve({ data: { claimed: true, movedTasks: 3 }, error: null }); },
  };
  const joinDef = loadFresh('pages/join/join.js');
  const initJoinCalls = () => {
    wxCalls.modals.length = 0; wxCalls.switchTabs.length = 0;
    Object.keys(jCalls).forEach((k) => { jCalls[k].length = 0; });
    jState.restoreResult = { data: null, error: { code: 'NO_FAMILY' } };
    jState.members = []; jState.joinErr = ''; jState.inviteError = null; jState.claimConfirm = true;
    modalResponder = null;
  };

  // JN-01 正常预填 + 进入 join 视图
  initJoinCalls();
  let jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'a7k9m2qx', suggest: '%E5%A6%88%E5%A6%88' });
  await wait(10);
  ok(jCalls.getInviteInfo[0] === 'A7K9M2QX' && jp.data.view === 'join' && jp.data.displayName === '妈妈' && jp.data.familyName === '豆豆家' && jp.data.inviterName === '爸爸', 'JN-01 邀请码转大写、suggest 解码预填、显示家庭名与邀请人', { view: jp.data.view, name: jp.data.displayName });

  // JN-02 非法邀请码不调 RPC
  initJoinCalls();
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: '12' });
  await wait(5);
  ok(jp.data.view === 'invalid' && jCalls.getInviteInfo.length === 0, 'JN-02 非法邀请码拦截不发 RPC');

  // JN-03 无邀请码参数也不白屏
  initJoinCalls();
  jp = makePage(joinDef);
  jp.onLoad({});
  ok(jp.data.view === 'invalid', 'JN-03 空参数安全落 invalid 态');

  // JN-04 已在本家庭
  initJoinCalls();
  jState.restoreResult = { data: { familyId: 7, familyName: '豆豆家' }, error: null };
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX' });
  await wait(10);
  ok(jp.data.view === 'alreadyInThis', 'JN-04 已是本家庭成员显示「你已在该家庭中」');

  // JN-05 已在其他家庭：多家庭下改为「追加并切换」，不再拦截
  initJoinCalls();
  jState.restoreResult = { data: { familyId: 99, familyName: '隔壁老张家' }, error: null };
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX' });
  await wait(10);
  ok(jp.data.view === 'join' && jp.data.addingAnother === true && jp.data.currentFamilyName === '隔壁老张家', 'JN-05 已在其他家庭转为追加并切换确认（原拦截已解除）', jp.data);
  jp.submitJoin();
  await wait(5);
  ok(jCalls.joinFamily.length === 1, 'JN-13 追加新家庭可执行 joinFamily', jCalls.joinFamily);

  // JN-14 restoreFamily 返回 families 列表含目标家庭 → alreadyInThis（防重复加入）
  initJoinCalls();
  jp = makePage(joinDef);
  facadeStub.restoreFamily = () => Promise.resolve({
    data: null, error: { code: 'NEED_FAMILY_SELECT' },
    families: [
      { familyId: 7, familyName: '豆豆家' },
      { familyId: 99, familyName: '隔壁老张家' },
    ],
  });
  jp.onLoad({ inviteCode: 'A7K9M2QX' });
  await wait(10);
  ok(jp.data.view === 'alreadyInThis', 'JN-14 多家庭列表命中目标家庭时提示已加入');
  facadeStub.restoreFamily = () => Promise.resolve(jState.restoreResult);

  // JN-06 未登录态展示微信登录按钮视图
  initJoinCalls();
  jState.inviteError = { code: 'NO_SESSION', message: '请先登录' };
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX' });
  await wait(5);
  ok(jp.data.view === 'loginError', 'JN-06 NO_SESSION 落 loginError 视图');

  // JN-07 同名占位认领确认：count=3 写进弹窗、确认后调 claim(行主键, null) 并回首页
  initJoinCalls();
  jState.members = [
    { id: 'wx:u1', name: '爸爸', isVirtual: false },
    { id: 'guest_mom', name: '妈妈', isVirtual: true, memberRowId: 55 },
  ];
  modalResponder = () => ({ confirm: true });
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'a7k9m2qx', suggest: '妈妈' });
  await wait(10);
  jp.submitJoin();
  await wait(15);
  ok(jCalls.claim.length === 1 && jCalls.claim[0][0] === 55 && jCalls.claim[0][1] === null, 'JN-07 同名占位认领调 claimGuestMember(行主键, null)', jCalls.claim);
  ok(wxCalls.modals.some((m) => m.title === '认领名下任务' && m.content.indexOf('3 件事') !== -1), 'JN-08 认领弹窗明确任务数 N=3');
  ok(wxCalls.switchTabs.indexOf('/pages/index/index') !== -1, 'JN-09 认领后 switchTab 回首页');

  // JN-08 不同名占位绝不自动认领（防错并把爸爸的任务并给老婆）
  initJoinCalls();
  jState.members = [
    { id: 'guest_dad', name: '爸爸', isVirtual: true, memberRowId: 56 },
    { id: 'guest_baby', name: '宝宝', isVirtual: true, memberRowId: 57 },
  ];
  modalResponder = () => ({ confirm: true });
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX', suggest: '老婆' });
  await wait(10);
  jp.setData({ displayName: '老婆' });
  jp.submitJoin();
  await wait(15);
  ok(jCalls.claim.length === 0 && wxCalls.modals.filter((m) => m.title === '认领名下任务').length === 0 && wxCalls.switchTabs.indexOf('/pages/index/index') !== -1, 'JN-10 无同名占位时直接回首页，不错并他人占位任务');

  // JN-09 用户点「暂不」仍正常回首页且不 claim
  initJoinCalls();
  jState.members = [{ id: 'guest_mom', name: '妈妈', isVirtual: true, memberRowId: 55 }];
  modalResponder = () => ({ confirm: false, cancel: true });
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX', suggest: '妈妈' });
  await wait(10);
  jp.submitJoin();
  await wait(15);
  ok(jCalls.claim.length === 0 && wxCalls.switchTabs.indexOf('/pages/index/index') !== -1, 'JN-11 认领弹窗选「暂不」跳过认领正常进首页');

  // JN-10 joinFamily 失败展示 errorMsg
  initJoinCalls();
  jState.joinErr = '邀请码无效';
  jp = makePage(joinDef);
  jp.onLoad({ inviteCode: 'A7K9M2QX' });
  await wait(10);
  jp.setData({ displayName: '爸爸' });
  jp.submitJoin();
  await wait(10);
  ok(jp.data.busy === false && jp.data.errorMsg === '邀请码无效' && jCalls.claim.length === 0, 'JN-12 joinFamily 失败不锁死按钮且展示原因');

  // ==================== D. family 页占位管理 ====================
  const fCalls = { claim: [], remove: [] };
  const fMembers = [
    { id: 'wx:u1', name: '我', isMe: true, role: '管理员', memberRowId: 1, color: '#111' },
    { id: 'guest_mom', name: '妈妈', isVirtual: true, isMe: false, role: '成员', memberRowId: 31, color: '#222' },
    { id: 'wx:u2', name: '爸爸', isVirtual: false, isMe: false, role: '成员', memberRowId: 2, color: '#333' },
  ];
  facadeStub = {
    getFamilyContext: () => ({ familyName: '我的家', familyId: 7, inviteCode: 'A7K9M2QX' }),
    isDemoMode: () => false,
    listMembers: () => Promise.resolve(fMembers.map((m) => Object.assign({}, m))),
    listMembersDetail: () => Promise.resolve({ data: fMembers.map((m) => Object.assign({}, m)), error: null }),
    getInviteCode: () => Promise.resolve('A7K9M2QX'),
    claimGuestMember: (rowId, targetId) => { fCalls.claim.push([rowId, targetId]); return Promise.resolve({ data: { claimed: true }, error: null }); },
    removeGuestMember: (rowId) => { fCalls.remove.push(rowId); return Promise.resolve({ data: { removed: true }, error: null }); },
  };
  const famDef = loadFresh('pages/family/family.js');
  const fp = makePage(famDef);
  fp.load();
  await wait(15);
  ok(fp.data.realCount === 2 && fp.data.virtualCount === 1 && fp.data.members.length === 3, 'FM-01 家庭页已加入/待加入计数分离');

  // 点击虚拟成员弹出 4 项管理菜单（修改称呼/邀请/合并/移除），不走旧「不能代替家人」文案
  // 菜单选择按文案定位 tapIndex，避免新增菜单项后固定下标静默失效
  wxCalls.modals.length = 0;
  const tapByLabel = (label) => (o) => {
    const idx = o.itemList.indexOf(label);
    return { tapIndex: idx !== -1 ? idx : 0 };
  };
  actionSheetResponder = (o) => {
    if (o.itemList.indexOf('合并给已加入成员') !== -1) return tapByLabel('合并给已加入成员')(o);
    return { tapIndex: 0 };
  };
  modalResponder = () => ({ confirm: true });
  fp.switchPerspective({ currentTarget: { dataset: { id: 'guest_mom' } } });
  await wait(20);
  ok(wxCalls.actionSheets.length === 2 && wxCalls.actionSheets[0].itemList.length === 4 && wxCalls.actionSheets[0].itemList[0] === '修改称呼' && !wxCalls.modals.some((m) => m.content && String(m.content).indexOf('不能代替家人') !== -1), 'FM-02 点占位成员弹修改称呼/邀请/合并/移除菜单，不走真人拦截文案');
  ok(fCalls.claim.length === 1 && fCalls.claim[0][0] === 31 && fCalls.claim[0][1] === 'wx:u1', 'FM-03 手动合并调 claimGuestMember(占位行主键, 目标真实owner_id)', fCalls.claim);

  // 移除流程
  actionSheetResponder = tapByLabel('移除这个占位');
  fp.removeVirtual(fMembers[1]);
  await wait(15);
  ok(fCalls.remove.indexOf(31) !== -1, 'FM-04 removeVirtual 确认后调 removeGuestMember(行主键)');
  actionSheetResponder = null;
  modalResponder = null;

  // ==================== E. 静态注册与迁移脚本约束 ====================
  const appJson = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8'));
  const joinWxml = fs.readFileSync(path.join(appDir, 'pages', 'join', 'join.wxml'), 'utf8');
  ok(appJson.pages.indexOf('pages/join/join') !== -1, 'ST-01 app.json 注册 pages/join/join');
  ok(appJson.tabBar.list.every((t) => t.pagePath !== 'pages/join/join') && joinWxml.indexOf('邀请') !== -1, 'ST-02 join 页不在 tabBar 且含邀请落地视图');
  const sql = fs.readFileSync(path.join(appDir, 'scripts', 'migrate_guest_members.sql'), 'utf8');
  ok(sql.indexOf('member_kind') !== -1 && sql.indexOf('SECURITY DEFINER') !== -1 && sql.indexOf('belong_to') === -1, 'ST-03 迁移 SQL 不依赖不存在的 home_items.belong_to 列');

  console.log('\nGUEST MEMBER 专项：' + pass + ' passed, ' + fail + ' failed');
  if (fail > 0) process.exit(1);
})().catch((e) => {
  console.error('UNCAUGHT', e);
  process.exit(1);
});
