// 家序 · S3 家庭页改名弹层对齐与徽章全链路渲染专项
// 运行：node _test_family_rename_badge.js

const fs = require('fs');
const path = require('path');

const mem = {};
const toasts = [];
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { toasts.push(o); }, showLoading() {}, hideLoading() {},
  setClipboardData() {}, reLaunch() {}, login() {},
};

function inject(name, mock) {
  const p = path.resolve(__dirname, 'utils', name + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
const dbResults = {};
function fakeQuery(table) {
  const q = {};
  ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'delete'].forEach(function (m) { q[m] = function () { return q; }; });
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

const fkeys = require('./utils/family-keys');
const nameKit = require('./utils/family-name-kit');
const store = require('./utils/store');
const FAMILY_KEY = 'jiashi_family_ctx_v1';
const FAMILY_LIST_KEY = 'jiashi_family_list_v1';

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + label); }
  else { fail++; console.log('FAIL  ' + label + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function seed() {
  mem[FAMILY_KEY] = { familyId: 42, familyName: '王小明的家', familyIcon: '', inviteCode: 'A7K9M2', meId: 'u1', meName: '爸爸', role: '管理员' };
  mem[FAMILY_LIST_KEY] = [
    { familyId: 42, familyName: '王小明的家', familyIcon: '', meId: 'u1', meName: '爸爸', role: '管理员', memberCount: 2 },
    { familyId: 77, familyName: '爸妈的家', familyIcon: '🌸', meId: 'u1', meName: '爸爸', role: '成员', memberCount: 3 },
  ];
}
let pageDef = null;
global.Page = function (def) { pageDef = def; };
require('./pages/family/family.js');
delete global.Page;
function makePage() {
  return Object.assign({}, pageDef, {
    data: JSON.parse(JSON.stringify(pageDef.data)),
    setData(p) { for (const k in p) this.data[k] = p[k]; },
  });
}

(async function () {
  seed();
  const calls = [];
  rpcResults.rename_family = function (p) {
    calls.push({ rpc: 'rename_family', p });
    return { data: p.p_new_name, error: null };
  };
  rpcResults.set_family_icon = function (p) {
    calls.push({ rpc: 'set_family_icon', p });
    return { data: p.p_icon, error: null };
  };

  // ---------- 1. 数据初始化与内核对齐 ----------
  const p0 = makePage();
  ok('RB-01 data 含 4 模板 / 7 常用 + 12 更多贴纸 / 20 枚徽章选盘',
    p0.data.renameTemplates.length === 4 && p0.data.renameStickers.length === 7 &&
    p0.data.renameStickersMore.length === 12 && p0.data.badgeOptions.length === 20);
  ok('RB-02 选盘含「色块」复位且与 ICON_ALLOWED 逐项一致',
    p0.data.badgeOptions[0].value === '' && p0.data.badgeOptions[0].label === '色块' &&
    p0.data.badgeOptions.slice(1).every((x, i) => x.value === nameKit.ICON_ALLOWED[i]));
  const decorated = p0._decorateFamilyList([
    { familyId: 1, familyName: '爸妈的家', familyIcon: '🌸' },
    { familyId: 2, familyName: '我们的家', familyIcon: '' },
  ]);
  ok('RB-03 家庭列表徽章/色块按完整名 hash 派生',
    decorated[0].badgeIcon === '🌸' && decorated[0].badgeChar === '爸' &&
    decorated[1].badgeIcon === '' && decorated[1].badgeChar === '我' &&
    decorated[1].badgeColor === nameKit.hashColor('我们的家'), decorated);

  // ---------- 2. 弹层回显与选盘交互 ----------
  seed();
  const p1 = makePage();
  p1.setData({ canRenameFamily: true, demoMode: false, familyName: '王小明的家', familyIcon: '' });
  p1._epoch = store.getFamilyEpoch() + 1;
  p1.openRenameFamily();
  ok('RB-04 openRenameFamily 回显名称/徽章/预览并同步 epoch',
    p1.data.renameOpen === true && p1.data.renameDraft === '王小明的家' &&
    p1.data.renameDraftCount === 5 && p1.data.renameIcon === '' &&
    p1.data.renameBadgePreview.color === nameKit.hashColor('王小明的家') &&
    p1._epoch === store.getFamilyEpoch());

  p1.onRenameInput({ detail: { value: '🌸 小家', cursor: 3 } });
  ok('RB-05 输入更新码点字数/光标并同步徽章预览',
    p1.data.renameDraftCount === 4 && p1.data.renameBadgePreview.char === '🌸', p1.data);

  p1.tapRenameTemplate({ currentTarget: { dataset: { value: '🌸 小家' } } });
  ok('RB-06 点模板整体替换并预选对应徽章 🌸',
    p1.data.renameDraft === '🌸 小家' && p1.data.renameActiveTemplate === '🌸 小家' && p1.data.renameIcon === '🌸');

  p1.onRenameInput({ detail: { value: '我们的家', cursor: 3 } });
  p1.lockRenameCursor();
  p1.tapRenameSticker({ currentTarget: { dataset: { value: '☀️' } } });
  ok('RB-07 锁光标后贴纸插入到指定位置并恢复 focus',
    p1.data.renameDraft === '我们的☀️家' && p1.data.renameFocus === true && p1.data.renameCursor === 5, p1.data.renameDraft);

  const over20 = new Array(21).join('字');
  p1.onRenameInput({ detail: { value: over20, cursor: 1 } });
  p1.lockRenameCursor();
  p1.tapRenameSticker({ currentTarget: { dataset: { value: '🌸' } } });
  ok('RB-08 贴纸超 20 码点内联报错、不静默截断', /20/.test(p1.data.renameError) && p1.data.renameDraft === over20, p1.data.renameError);

  const beforeMore = p1.data.renameStickerMoreOpen;
  p1.toggleRenameStickerMore();
  ok('RB-09 「更多 ›」切换展开态', p1.data.renameStickerMoreOpen === !beforeMore);

  p1.tapRenameBadge({ currentTarget: { dataset: { value: '🏠' } } });
  const picked = p1.data.renameIcon === '🏠' && p1.data.renameBadgePreview.icon === '🏠';
  p1.tapRenameBadge({ currentTarget: { dataset: { value: '' } } });
  const reset = p1.data.renameIcon === '' && p1.data.renameBadgePreview.icon === '';
  p1.tapRenameBadge({ currentTarget: { dataset: { value: '🩺' } } });
  ok('RB-10 选徽章、点「色块」复位、非法徽章忽略', picked && reset && p1.data.renameIcon === '');

  // ---------- 3. 重名硬拦（排除自身） ----------
  seed();
  const p2 = makePage();
  p2.setData({ canRenameFamily: true, demoMode: false, familyName: '王小明的家', familyIcon: '' });
  p2.openRenameFamily();
  p2.onRenameInput({ detail: { value: '爸妈的家' } });
  p2.onRenameBlur();
  ok('RB-11 失焦命中本人另一家同名硬拦，给一键后缀与换模板',
    /你已有一个叫「爸妈的家」的家啦/.test(p2.data.renameDupHint) &&
    p2.data.renameDupSuggestion === '爸妈的家 · 2' && !!p2.data.renameDupTemplate, p2.data);

  calls.length = 0;
  p2.submitRenameFamily();
  ok('RB-12 重名提交硬拦、不发任何 RPC', calls.length === 0 && !!p2.data.renameDupHint);

  p2.applyRenameDupSuggestion();
  ok('RB-13 一键后缀回填并清空重名提示',
    p2.data.renameDraft === '爸妈的家 · 2' && p2.data.renameDupHint === '' && p2.data.renameDupSuggestion === '');

  p2.onRenameInput({ detail: { value: '爸妈的家' } });
  p2.onRenameBlur();
  p2.applyRenameDupTemplate();
  ok('RB-14 一键换模板回填模板并预选对应徽章',
    p2.data.renameDraft === p2.data.renameActiveTemplate && p2.data.renameDupHint === '',
    { draft: p2.data.renameDraft, tpl: p2.data.renameActiveTemplate });

  // 自身当前名不被判重（种子中 42 号为「我们的家」，与 77 号「爸妈的家」不撞名）
  seed();
  mem[FAMILY_KEY].familyName = '我们的家';
  mem[FAMILY_LIST_KEY][0].familyName = '我们的家';
  const p3 = makePage();
  p3.setData({ canRenameFamily: true, demoMode: false, familyName: '我们的家', familyIcon: '' });
  p3.openRenameFamily();
  p3.tapRenameBadge({ currentTarget: { dataset: { value: '🌸' } } });
  calls.length = 0;
  await p3.submitRenameFamily();
  await wait(10);
  ok('RB-15 重名校验排除自身：仅改自家徽章不被硬拦',
    p3.data.renameDupHint === '' && calls.length === 1 && calls[0].rpc === 'set_family_icon' &&
    calls[0].p.p_icon === '🌸', calls);
  ok('RB-16 仅改徽章走独立 RPC、同步 familyIcon/badgePreview 与 toast',
    p3.data.familyIcon === '🌸' && p3.data.badgePreview.icon === '🌸' &&
    fkeys.readCtx().familyIcon === '🌸' && /徽章/.test(toasts[toasts.length - 1].title));

  // ---------- 4. 改名 + 徽章保存分支 ----------
  seed();
  const p4 = makePage();
  p4.setData({ canRenameFamily: true, demoMode: false, familyName: '王小明的家', familyIcon: '' });
  p4._epoch = store.getFamilyEpoch();
  p4.openRenameFamily();
  p4.onRenameInput({ detail: { value: '  张李   之家  ' } });
  p4.tapRenameBadge({ currentTarget: { dataset: { value: '🏠' } } });
  calls.length = 0;
  await p4.submitRenameFamily();
  await wait(10);
  ok('RB-17 改名带徽章：rename_family + set_family_icon 双 RPC 落库并同步双字段',
    calls.length === 2 && calls[0].rpc === 'rename_family' && calls[0].p.p_new_name === '张李 之家' &&
    calls[1].rpc === 'set_family_icon' && calls[1].p.p_icon === '🏠' &&
    p4.data.familyName === '张李 之家' && p4.data.familyIcon === '🏠' &&
    p4.data.badgePreview.icon === '🏠' && p4.data.familyList[0].badgeIcon === '🏠', calls);

  // 无变更不发 RPC
  seed();
  const p5 = makePage();
  p5.setData({ canRenameFamily: true, demoMode: false, familyName: '王小明的家', familyIcon: '' });
  p5.openRenameFamily();
  calls.length = 0;
  await p5.submitRenameFamily();
  ok('RB-18 名称与徽章均无变化直接关闭弹层、零 RPC', calls.length === 0 && p5.data.renameOpen === false);

  // 在途切家 epoch 竞态
  seed();
  const p6 = makePage();
  p6.setData({ canRenameFamily: true, demoMode: false, familyName: '王小明的家', familyIcon: '' });
  p6._epoch = store.getFamilyEpoch();
  p6.openRenameFamily();
  p6.onRenameInput({ detail: { value: '旧家新名' } });
  let release = null;
  rpcResults.rename_family = function (p) {
    return new Promise(function (resolve) { release = function () { resolve({ data: p.p_new_name, error: null }); }; });
  };
  calls.length = 0;
  p6.submitRenameFamily();
  await wait(5);
  fkeys.bumpEpoch();
  release();
  await wait(10);
  ok('RB-19 改名在途切家后旧回包被 epoch 丢弃并关闭弹层',
    p6.data.familyName === '王小明的家' && p6.data.renameOpen === false && p6.data.renameBusy === false);
  rpcResults.rename_family = function (p) { calls.push({ rpc: 'rename_family', p }); return { data: p.p_new_name, error: null }; };

  // ---------- 5. 静态结构与权限口径（B） ----------
  const fjs = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.js'), 'utf8');
  const fwxml = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.wxml'), 'utf8');
  const fwxss = fs.readFileSync(path.resolve(__dirname, 'pages/family/family.wxss'), 'utf8');
  const sjs = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.js'), 'utf8');
  const swxml = fs.readFileSync(path.resolve(__dirname, 'pages/setup/setup.wxml'), 'utf8');
  const jjs = fs.readFileSync(path.resolve(__dirname, 'pages/jiacang/jiacang.js'), 'utf8');
  const jwxml = fs.readFileSync(path.resolve(__dirname, 'pages/jiacang/jiacang.wxml'), 'utf8');
  ok('RB-20 hero/切家/选家/跨家来源四处均有徽章渲染',
    fwxml.indexOf('hero-badge') !== -1 && fwxml.indexOf('switch-badge') !== -1 &&
    swxml.indexOf('family-pick-badge') !== -1 && jwxml.indexOf('source-tag-icon') !== -1 &&
    jjs.indexOf('out.sourceIcon') !== -1 && sjs.indexOf('_decoratePicker') !== -1);
  ok('RB-21 改名弹层含模板/贴纸更多/光标链/重名盒/徽章选盘与样式',
    fwxml.indexOf('tapRenameTemplate') !== -1 && fwxml.indexOf('toggleRenameStickerMore') !== -1 &&
    fwxml.indexOf('lockRenameCursor') !== -1 && fwxml.indexOf('renameDupHint') !== -1 &&
    fwxml.indexOf('tapRenameBadge') !== -1 && fwxss.indexOf('.badge-preview-mark') !== -1 &&
    fwxss.indexOf('.dup-box') !== -1 && fjs.indexOf('nameKit') !== -1);
  ok('RB-22 权限口径按 B 不动：前端 me.role===管理员、云端 owner 判权',
    fjs.indexOf("me.role === '管理员'") !== -1 && fjs.indexOf('ownerId') === -1);

  console.log('\n=== RB 合计 ' + pass + ' PASS / ' + fail + ' FAIL ===');
  if (fail) process.exitCode = 1;
})();
