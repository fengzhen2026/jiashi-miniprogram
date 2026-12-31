// 家序 · 建家页徽章选盘与重名硬拦专项（纯内存桩，不触网）
// 覆盖：色块+19 枚选盘、模板联动徽章、重名亲切文案与一键后缀/换模板、提交硬拦与第 4 参落库。
// 运行：node _test_setup_badge.js
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
global.wx = {
  getStorageSync: () => '', setStorageSync() {}, removeStorageSync() {},
  showToast() {}, showModal() {}, reLaunch() {}, navigateTo() {}, setClipboardData() {},
};
global.getApp = () => ({ globalData: {} });
function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
let known = [
  { familyId: 1, familyName: '我们的家', familyIcon: '🌸', meId: 'u1', role: '管理员' },
  { familyId: 2, familyName: '我们的家 · 2', familyIcon: '', meId: 'u1', role: '成员' },
];
const calls = { createFamily: [], addGuestMember: [] };
let createErr = null;
function createFamily(n, c, d, icon) {
  calls.createFamily.push([n, c, d, icon]);
  return Promise.resolve(createErr
    ? { data: null, error: { message: createErr } }
    : { data: { familyId: 9, familyName: n, inviteCode: c, meName: d, familyIcon: icon || '' }, error: null });
}
inject('utils/cloud-store', {
  getSession: () => Promise.resolve({ data: { user: { id: 'u1' } } }),
  getFamilyContext: () => null,
  restoreFamily: () => Promise.resolve({ data: null, error: { code: 'NO_FAMILY' }, families: known }),
  getFamilyList: () => known,
  createFamily: createFamily,
  joinFamily: () => Promise.resolve({ data: { familyId: 9 }, error: null }),
  addGuestMember: (n) => { calls.addGuestMember.push(n); return Promise.resolve({ data: { name: n, id: 'guest_' + n, isVirtual: true }, error: null }); },
  getPendingImport: () => [], clearPendingImport() {},
  isDemoMode: () => false, takeLoginGuard: () => false,
});
inject('utils/store', {
  isDemoMode: () => false, isOnboarded: () => true,
  getFamilyList: () => known, getPendingImport: () => [],
  createFamily: createFamily,
  joinFamily: () => Promise.resolve({ data: { familyId: 9 }, error: null }),
  addGuestMember: (n) => Promise.resolve({ data: { name: n } }),
});
inject('utils/family-keys', {
  FAMILY_KEY: 'jiashi_family_ctx_v1', FAMILY_LIST_KEY: 'jiashi_family_list_v1',
  readList: () => known, readCtx: () => null, readPending: () => [], writePending() {},
});

let setupDef = null;
global.Page = (def) => { setupDef = def; };
require('./pages/setup/setup.js');
function makeSetup() {
  const inst = Object.assign({}, setupDef);
  inst.data = JSON.parse(JSON.stringify(setupDef.data));
  inst.setData = function (patch) { Object.assign(this.data, patch || {}); };
  return inst;
}
const kit = require('./utils/family-name-kit');

function basePage() {
  const p = makeSetup();
  p.onLoad();
  p.setData({ displayName: '妈妈' });
  return p;
}
(async function () {
  const p = basePage();
  ok('SB-01 徽章选盘 = 色块 + 19 枚白名单，初始色块兜底',
    p.data.badgeOptions.length === 20 && p.data.badgeOptions[0].value === '' &&
    p.data.badgeOptions.slice(1).map((x) => x.value).join('') === kit.ICON_ALLOWED.join('') &&
    p.data.familyIcon === '' && p.data.badgePreview.char === '我' &&
    p.data.badgePreview.color === kit.hashColor('我们的家'), p.data.badgeOptions.length);

  p.tapBadge({ currentTarget: { dataset: { value: '🌸' } } });
  ok('SB-02 选徽章同步 familyIcon 与预览',
    p.data.familyIcon === '🌸' && p.data.badgePreview.icon === '🌸');
  p.tapBadge({ currentTarget: { dataset: { value: '🩺' } } });
  ok('SB-03 非法徽章被前置忽略', p.data.familyIcon === '🌸');
  p.tapBadge({ currentTarget: { dataset: { value: '' } } });
  ok('SB-04 点「色块」复位为空串', p.data.familyIcon === '' && p.data.badgePreview.icon === '');

  p.tapTemplate({ currentTarget: { dataset: { value: '🌸 小家' } } });
  ok('SB-05 模板「🌸 小家」联动预选 🌸',
    p.data.familyName === '🌸 小家' && p.data.familyIcon === '🌸');
  p.tapTemplate({ currentTarget: { dataset: { value: '①号小窝' } } });
  ok('SB-06 模板「①号小窝」联动预选 ①', p.data.familyIcon === '①');
  p.tapTemplate({ currentTarget: { dataset: { value: '我们的家' } } });
  ok('SB-07 无枚举模板不强制清当前徽章', p.data.familyIcon === '①');

  p.tapBadge({ currentTarget: { dataset: { value: '🏠' } } });
  p.lockCursor();
  p.tapSticker({ currentTarget: { dataset: { value: '🌸' } } });
  ok('SB-08 贴纸光标插入后徽章保持、色块预览随名更新',
    p.data.familyIcon === '🏠' && p.data.badgePreview.char === '我' &&
    p.data.badgePreview.color === kit.hashColor(p.data.familyName));

  // 重名
  const q = basePage();
  q.onFamilyBlur();
  ok('SB-09 失焦命中本人同名给出亲切文案 + 最小后缀 + 换模板',
    /你已有一个叫「我们的家」的家啦/.test(q.data.dupHint) &&
    q.data.dupSuggestion === '我们的家 · 3' && q.data.dupTemplate === '①号小窝', q.data.dupTemplate);
  q.onFamilyName({ detail: { value: '我们的家 · 3', cursor: 7 } });
  ok('SB-10 打字中不弹重名且清空旧提示',
    q.data.dupHint === '' && q.data.familyError === '');
  known = known.concat([{ familyId: 3, familyName: '我们的 家', familyIcon: '', meId: 'u1', role: '成员' }]);
  q.onFamilyName({ detail: { value: '  我们的   家  ' } });
  q.onFamilyBlur();
  ok('SB-11 连续空白归一化后同名同样硬拦（防多空格绕过）',
    /我们的 家/.test(q.data.dupHint), q.data.dupHint);
  known = known.filter((x) => x.familyId !== 3);

  const r = basePage();
  r.onFamilyBlur();
  r.applyDupSuggestion();
  ok('SB-12 一键后缀回填且不重复',
    r.data.familyName === '我们的家 · 3' && r.data.dupHint === '' && r.data.familyError === '');
  const r2 = basePage();
  r2.onFamilyBlur();
  r2.applyDupTemplate();
  ok('SB-13 一键换模板并预选对应徽章',
    r2.data.familyName === '①号小窝' && r2.data.familyIcon === '①' && r2.data.dupHint === '', r2.data.familyName);

  calls.createFamily.length = 0;
  const s1 = basePage();
  s1.createFamily();
  await wait(20);
  ok('SB-14 提交时同名硬拦且不调用 createFamily',
    calls.createFamily.length === 0 && /同名/.test(s1.data.familyError), s1.data.familyError);

  calls.createFamily.length = 0;
  const s2 = basePage();
  s2.setData({ familyName: '爸妈的新家', familyIcon: '🎉' });
  s2.createFamily();
  await wait(30);
  ok('SB-15 合法名提交携带徽章第 4 参',
    calls.createFamily.length === 1 && calls.createFamily[0][0] === '爸妈的新家' &&
    calls.createFamily[0][3] === '🎉', calls.createFamily);

  createErr = '你已有一个叫「爸妈的新家」的家，换个名字或加个小后缀吧';
  const s3 = basePage();
  s3.setData({ familyName: '爸妈的新家' });
  s3.createFamily();
  await wait(30);
  ok('SB-16 云端同名错误回显到建家页', /换个名字/.test(s3.data.familyError), s3.data.familyError);
  createErr = null;

  const js = fs.readFileSync(path.join(__dirname, 'pages', 'setup', 'setup.js'), 'utf8');
  const wxml = fs.readFileSync(path.join(__dirname, 'pages', 'setup', 'setup.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(__dirname, 'pages', 'setup', 'setup.wxss'), 'utf8');
  ok('SB-17 建家页引用共享内核 family-name-kit', /require\('\.\.\/\.\.\/utils\/family-name-kit'\)/.test(js));
  ok('SB-18 WXML 含重名盒、徽章预览、20 枚选盘与一键动作',
    /dup-box/.test(wxml) && /badge-preview/.test(wxml) && /badgeOptions/.test(wxml) &&
    /tapBadge/.test(wxml) && /applyDupSuggestion/.test(wxml) && /applyDupTemplate/.test(wxml));
  ok('SB-19 WXSS 含重名与徽章样式', /\.dup-box/.test(wxss) && /\.badge-chip/.test(wxss));

  console.log('\n=== SB 合计 ' + pass + ' PASS / ' + fail + ' FAIL ===');
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
