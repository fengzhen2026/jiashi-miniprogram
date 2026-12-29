// 家序 · 阶段 1 跨家只读搜索专项测试（纯内存桩，不触网）
// 覆盖验收 #6（说明条随全部视图隐藏）、#9（跨家命中+来源标签）、#10（私密标签互斥）、#11（只读+切家处理）
const fs = require('fs');
const path = require('path');

const mem = {};
const wxCalls = { modals: [], toasts: [], relaunch: [] };
let modalConfirm = true;
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showModal(o) { wxCalls.modals.push(o); if (o.success) o.success({ confirm: modalConfirm }); },
  showToast(o) { wxCalls.toasts.push(o.title); },
  reLaunch(o) { wxCalls.relaunch.push(o.url); },
  navigateTo() {}, switchTab() {}, setClipboardData() {},
};
function inject(relWithExt, mock) {
  const p = path.resolve(__dirname, relWithExt);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}

let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/jiacang/jiacang.js');
const home = require('./utils/home-store');
const fkeys = require('./utils/family-keys');
const realStore = home.createStore();

let switchFamilyCalls = [];
let storeSwitchResult = { data: { familyId: 2 }, error: null };
inject('utils/store.js', { switchFamily: (fid) => { switchFamilyCalls.push(fid); return Promise.resolve(storeSwitchResult); } });
inject('utils/cloud-store.js', { listMembers: () => Promise.resolve([{ id: 'u1', name: '我', isMe: true }]) });

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function newPage() {
  const p = Object.create(pageDef);
  p.data = JSON.parse(JSON.stringify(pageDef.data));
  p.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach((k) => { this.data[k] = patch[k]; });
    if (typeof cb === 'function') cb();
  };
  return p;
}

const curShared = { id: 11, title: '遥控器', familyId: 1, visibility: 'family', space: '客厅', location: '茶几抽屉', type: 'item', ownerId: 'u1', canEdit: true };
const curPrivate = { id: 12, title: '护照原件', familyId: null, visibility: 'only_me', space: '储物间', location: '保险柜', type: 'item', ownerId: 'u1', canEdit: true };
const bShared = { id: 21, title: '备用钥匙', familyId: 2, visibility: 'family', space: '玄关', location: '鞋柜上层', type: 'item', ownerId: 'u1', belongTo: 'member_b_child', canEdit: true };
const bOther = { id: 22, title: '门后挂钩备用绳', familyId: 2, visibility: 'core_family', space: '玄关', location: '门后挂钩', type: 'item', ownerId: 'u2', belongTo: 'member_b_other', canEdit: false };

(async function () {
  let listArgs = [], noArgListCalls = 0;
  let fakeStore = {
    search: (kw, items, olds) => realStore.search(kw, items, olds),
    list: (opts) => {
      listArgs.push(opts);
      if (opts && opts.familyId) return Promise.resolve({ data: [curShared, curPrivate], error: null });
      noArgListCalls++;
      return Promise.resolve({ data: [curShared, curPrivate, bShared, bOther], error: null });
    },
    listOld: () => Promise.resolve({ data: [], error: null }),
    update: () => Promise.resolve({ data: {}, error: null }),
    remove: () => Promise.resolve({ data: {}, error: null }),
  };
  home.createStore = () => fakeStore;

  mem[fkeys.FAMILY_KEY] = { familyId: 1, familyName: '我们的小家', meId: 'u1' };
  mem[fkeys.FAMILY_LIST_KEY] = [
    { familyId: 1, familyName: '我们的小家', meId: 'u1' },
    { familyId: 2, familyName: '爸妈的家', meId: 'u1' },
  ];
  fkeys.bumpEpoch(); // 模拟本会话切过家

  // ---------- 1. 默认当前家视图与说明条 ----------
  let p = newPage();
  p.load();
  await wait(20);
  ok('CS-01 默认「当前家」作用域且按 familyId 拉取', p.data.scope === 'current' && p.data.multiFamily === true && listArgs[0] && listArgs[0].familyId === 1, listArgs[0]);
  ok('CS-02 当前家只含本家共享+本人私密（遥控器+护照，无备用钥匙）', p.data.all.length === 2 && p.data.all.some((x) => x.id === 11) && p.data.all.some((x) => x.id === 12) && !p.data.all.some((x) => x.id === 21), p.data.all.map((x) => x.title));
  ok('CS-03 ≥2 家且本会话切过家：说明条在当前家视图显示', p.data.privateNotice === true && p.data.privateNoticeEligible === true);

  p.onKeyword({ detail: { value: '备用钥匙' } });
  ok('CS-04 「当前家」搜「备用钥匙」0 命中且提示可切「全部」', p.data.items.length === 0 && /「全部」跨家查找/.test(p.data.filterDesc), p.data.filterDesc);

  // ---------- 2. 切到「全部（本人可见）」 ----------
  p.switchScope({ currentTarget: { dataset: { scope: 'all' } } });
  await wait(20);
  ok('CS-05 切「全部」后命中 B 家备用钥匙并带来源标签', p.data.scope === 'all' && p.data.items.length === 1 && p.data.items[0].title === '备用钥匙' && p.data.items[0].sourceLabel === '来源：爸妈的家', p.data.items.map((x) => ({ t: x.title, s: x.sourceLabel })));
  ok('CS-06 「全部」视图说明条隐藏', p.data.privateNotice === false);
  ok('CS-07 他家共享行强制只读（即使创建者本人 canEdit=true 也压成 false）', p.data.items[0].crossFamily === true && p.data.items[0].canEdit === false);
  ok('CS-08 他家归属成员 ID 不在本家映射时不误标「已离开成员」', p.data.items[0].belongLabel === '', p.data.items[0].belongLabel);
  ok('CS-09 「全部」视图不显示录入推荐行', p.data.showRecommend === false);

  // 来回切换不重复拉全量
  p.switchScope({ currentTarget: { dataset: { scope: 'current' } } });
  p.switchScope({ currentTarget: { dataset: { scope: 'all' } } });
  await wait(10);
  ok('CS-10 来回切换复用缓存，无参 list() 只调 1 次', noArgListCalls === 1, noArgListCalls);

  // ---------- 3. 私密小标与来源标签互斥 ----------
  p.clearKeyword();
  const privRow = p.data.items.filter((x) => x.id === 12)[0];
  const ownSharedRow = p.data.items.filter((x) => x.id === 11)[0];
  ok('CS-11 私密行仅显示「🔒 仅自己」，sourceLabel 为空且本家私密仍可编辑',
    privRow && privRow.private === true && privRow.visibilityLabel === '🔒 仅自己' && privRow.sourceLabel === '' && privRow.crossFamily === false && privRow.canEdit === true, privRow);
  ok('CS-12 本家共享行在「全部」视图不叠来源标签', ownSharedRow && ownSharedRow.sourceLabel === '' && ownSharedRow.crossFamily === false && ownSharedRow.canEdit === true);

  // ---------- 4. 写入口跨家防误写 ----------
  wxCalls.modals = [];
  let writeTouched = 0;
  fakeStore.remove = () => { writeTouched++; return Promise.resolve({ error: null }); };
  fakeStore.update = () => { writeTouched++; return Promise.resolve({ error: null }); };
  p.openEdit({ currentTarget: { dataset: { id: 21 } } });
  p.removeItem({ currentTarget: { dataset: { id: 21 } } });
  p.markVerified({ currentTarget: { dataset: { id: 21 } } });
  p.openReorg();
  ok('CS-13 跨家行 openEdit/remove/markVerified/openReorg 全部拦截不发写请求',
    p.data.editorOpen !== true && p.data.reorgOpen !== true && writeTouched === 0 && wxCalls.modals.length === 0, { ed: p.data.editorOpen, re: p.data.reorgOpen, writeTouched: writeTouched, modals: wxCalls.modals.length });

  // ---------- 5. 只读详情弹层与「切到该家庭再处理」 ----------
  p.onItemCardTap({ currentTarget: { dataset: { id: 11 } } });
  ok('CS-14 点本家卡片不弹跨家只读层', p.data.roDetailOpen === false);
  p.onItemCardTap({ currentTarget: { dataset: { id: 21 } } });
  ok('CS-15 点他家卡片打开只读详情层并显示来源家庭名', p.data.roDetailOpen === true && p.data.roItem && p.data.roItem.sourceName === '爸妈的家');

  // 取消切家不执行
  modalConfirm = false;
  switchFamilyCalls = [];
  p.switchToItemFamily();
  await wait(10);
  ok('CS-16 点「先不切」取消切家', switchFamilyCalls.length === 0 && p.data.roDetailOpen === true);

  // 确认切家 -> switchFamily(2) + reLaunch 家藏页
  modalConfirm = true;
  wxCalls.relaunch = [];
  p.switchToItemFamily();
  await wait(20);
  ok('CS-17 确认后切换 familyId=2 并重开家藏页、关闭只读层',
    switchFamilyCalls.length === 1 && switchFamilyCalls[0] === 2 && wxCalls.relaunch[0] === '/pages/jiacang/jiacang' && p.data.roDetailOpen === false,
    { calls: switchFamilyCalls, relaunch: wxCalls.relaunch });

  // 只读层内查看变更历史（只读入口保留）
  let histId = null;
  p.roDetailOpen = true;
  p.data.roDetailOpen = true;
  p.data.roItem = p.data.items[0];
  p.openHistory = (e) => { histId = e.currentTarget.dataset.id; };
  p.openRoHistory();
  ok('CS-18 只读详情层可打开变更历史并关闭自身', p.data.roDetailOpen === false && histId !== null);

  // ---------- 6. 单家庭不显示切换器 / 关闭说明条不复活 / 竞态 ----------
  mem[fkeys.FAMILY_LIST_KEY] = [{ familyId: 1, familyName: '我们的小家', meId: 'u1' }];
  const pSingle = newPage();
  pSingle.load();
  await wait(20);
  pSingle.switchScope({ currentTarget: { dataset: { scope: 'all' } } });
  ok('CS-19 单家庭 multiFamily=false 且禁止切到「全部」', pSingle.data.multiFamily === false && pSingle.data.scope === 'current');

  mem[fkeys.FAMILY_LIST_KEY] = [
    { familyId: 1, familyName: '我们的小家', meId: 'u1' },
    { familyId: 2, familyName: '爸妈的家', meId: 'u1' },
  ];
  const pNotice = newPage();
  pNotice.load();
  await wait(20);
  pNotice.dismissPrivateNotice();
  pNotice.switchScope({ currentTarget: { dataset: { scope: 'all' } } });
  await wait(20);
  pNotice.switchScope({ currentTarget: { dataset: { scope: 'current' } } });
  ok('CS-20 关闭说明条后切作用域往返不再复活', pNotice.data.privateNotice === false && pNotice.data.privateNoticeEligible === false);

  // 慢回「全部」时切回「当前家」：慢回包被 _scopeReq 丢弃
  let releaseAll = null;
  fakeStore = Object.assign({}, fakeStore, {
    list: (opts) => {
      if (opts && opts.familyId) return Promise.resolve({ data: [curShared], error: null });
      return new Promise((r) => { releaseAll = () => r({ data: [curShared, bShared], error: null }); });
    },
  });
  const pRace = newPage();
  pRace.load();
  await wait(10);
  pRace.applyScope('all');
  await wait(5);
  pRace.applyScope('current');
  releaseAll();
  await wait(10);
  ok('CS-21 慢回的「全部」响应在切回「当前家」后被丢弃，不串作用域', pRace.data.scope === 'current' && pRace.data.all.length === 1 && pRace.data.all[0].id === 11, pRace.data.all);

  // ---------- 7. 静态模板约束 ----------
  const wxml = fs.readFileSync(path.resolve(__dirname, 'pages/jiacang/jiacang.wxml'), 'utf8');
  ok('CS-22 WXML 含搜索栏内作用域切换、来源标签行、跨家隐藏 ⋯ 菜单与隐藏批量整理',
    /data-scope="current"/.test(wxml) && /data-scope="all"/.test(wxml) && /\{\{item\.sourceLabel\}\}/.test(wxml)
      && /wx:if="\{\{!item\.crossFamily\}\}" class="more-wrap"/.test(wxml) && /wx:if="\{\{scope !== 'all'\}\}" class="fab fab-secondary"/.test(wxml));

  console.log('\nCROSS SEARCH 专项：' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('异常', e); process.exit(1); });
