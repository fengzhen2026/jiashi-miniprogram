// 家序 · 建家表单 v2.4 专项测试（纯内存桩，不触网）
// 覆盖：模板/贴纸光标插入、20 字上限、8 chips 4+4、可编辑行与行内加孩子、
//       去重/排除本人/≤10 软上限/留空零占位、批量生成占位、6 位 3+3 邀请码与连字符兼容。
// 运行：node _test_setup_v24.js
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. 纯函数模块 ----------
const P = require('./utils/setup-preset');
ok('V24-01 8 个 chips 严格 4+4：配偶/孩子/爸爸/妈妈 + 爷爷/奶奶/姥姥/姥爷',
  JSON.stringify(P.CHIPS) === JSON.stringify(['配偶', '孩子', '爸爸', '妈妈', '爷爷', '奶奶', '姥姥', '姥爷']), P.CHIPS);
ok('V24-02 模板与贴纸全带 VS16 双码点（🌸☀️🏠❤️）',
  P.TEMPLATES.indexOf('🌸 小家') !== -1 && P.STICKERS.indexOf('☀️') !== -1 &&
  P.STICKERS_MORE.indexOf('❤️') !== -1 && P.STICKERS.length === 7 && P.STICKERS_MORE.length === 12);
ok('V24-03 cpLen 按码点计（emoji/圆圈数字均算 1）',
  P.cpLen('🌸 小家') === 4 && P.cpLen('①号小窝') === 4 && P.cpLen('👶'.repeat(20)) === 20);
ok('V24-04 模板整体替换且光标落 UTF-16 末尾',
  P.applyTemplate('🌸 小家').familyName === '🌸 小家' && P.applyTemplate('🌸 小家').cursor === '🌸 小家'.length);
const ins = P.insertSticker('我的家', '🌸', 2);
ok('V24-05 贴纸插到光标处，返回光标按 UTF-16 偏移（VS16 双码点）',
  ins.ok && ins.familyName === '我的🌸家' && ins.cursor === 2 + '🌸'.length, ins);
ok('V24-06 光标落在代理对中间时向前对齐到完整码点边界',
  P.normalizeCursor('🌸家', 1) === 0 && P.normalizeCursor('a🌸家', 2) === 1 && P.normalizeCursor('a🌸家', 3) === 3);
const over = P.insertSticker('👶'.repeat(20), '🏠', 0);
ok('V24-07 超 20 码点拒绝且不静默截断',
  !over.ok && over.familyName === '👶'.repeat(20) && /20/.test(over.error), over);
ok('V24-08 恰好 20 码点允许插入',
  P.insertSticker('👶'.repeat(19), '🏠', 19).ok === true);
ok('V24-09 色块首字取最终称呼、颜色按完整称呼 hash',
  P.firstChar('朵朵') === '朵' && P.hashColor('朵朵') !== P.hashColor('朵拉') &&
  P.setRowName([P.makeRow('孩子')], 'r1', '朵朵')[0].badgeChar === '朵');
ok('V24-10 邀请码 6 位展示 3+3，复制语义仍是纯码；8 位存量原样',
  P.formatInviteCode('A7K9M2') === 'A7K-9M2' && P.formatInviteCode('LEG8CODE') === 'LEG8CODE');
ok('V24-11 邀请码兼容连字符/小写/空格与 6/8 位，拒绝 2 位与 7 位',
  P.normalizeInviteCode(' a7k-9m2 ') === 'A7K9M2' &&
  P.isValidInviteCode('a7k-9m2') && P.isValidInviteCode('A7K9M2') &&
  P.isValidInviteCode('LEG8-CODE') && !P.isValidInviteCode('12') && !P.isValidInviteCode('A7K9M2Q'));
ok('V24-12 randomInvite 为 6 位且排除易混字符 O/0/I/1',
  /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(P.randomInvite()));
ok('V24-13 parseInviteNames 去重、排除本人、≤10、拒绝 >12 字',
  JSON.stringify(P.parseInviteNames('爸爸、爸爸、我、妈妈、' + '宝'.repeat(13) + '、朵朵', '我')) ===
  JSON.stringify(['爸爸', '妈妈', '朵朵']));
ok('V24-14 collectNames 合并 chips 行与自由输入并按最终称呼去重',
  JSON.stringify(P.collectNames(
    [Object.assign(P.makeRow('孩子'), { name: '朵朵' }), Object.assign(P.makeRow('配偶'), { name: '爸爸' })],
    '爸爸、豆豆、妈妈', '妈妈')) === JSON.stringify(['朵朵', '爸爸', '豆豆']));

(async function () {
// ---------- 2. 页面交互（内存桩） ----------
const mem = {};
const wxCalls = { toasts: [], clipboard: [], modals: [] };
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast(o) { wxCalls.toasts.push(o); },
  showModal(o) { wxCalls.modals.push(o); if (o.success) o.success({ confirm: true }); },
  setClipboardData(o) { wxCalls.clipboard.push(o.data); if (o.success) o.success(); },
  switchTab() {}, navigateTo() {}, reLaunch() {}, login() {},
};
global.getApp = () => ({ globalData: {} });

function inject(rel, mock) {
  const p = path.resolve(__dirname, rel + '.js');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
}
const calls = { createFamily: [], addGuestMember: [], joinFamily: [] };
inject('utils/cloud-store', {
  getSession: () => Promise.resolve({ data: { user: { id: 'u1' } } }),
  getFamilyContext: () => null,
  restoreFamily: () => Promise.resolve({ data: null, error: { code: 'NO_FAMILY' } }),
  createFamily: (n, c, d) => { calls.createFamily.push([n, c, d]); return Promise.resolve({ data: { familyId: 9, familyName: n, inviteCode: c, meName: d }, error: null }); },
  joinFamily: (c, d) => { calls.joinFamily.push([c, d]); return Promise.resolve({ data: { familyId: 9 }, error: null }); },
  addGuestMember: (n) => { calls.addGuestMember.push(n); return Promise.resolve({ data: { name: n, id: 'guest_' + n, isVirtual: true }, error: null }); },
  getPendingImport: () => [],
  clearPendingImport() {},
  isDemoMode: () => false,
  takeLoginGuard: () => false,
});
inject('utils/store', {
  isDemoMode: () => false,
  isOnboarded: () => true,
  getPendingImport: () => [],
  createFamily: (n, c, d) => calls.createFamily.push([n, c, d]) && Promise.resolve({ data: { familyId: 9, familyName: n, inviteCode: c, meName: d }, error: null }),
  joinFamily: (c, d) => { calls.joinFamily.push([c, d]); return Promise.resolve({ data: { familyId: 9 }, error: null }); },
  addGuestMember: (n) => { calls.addGuestMember.push(n); return Promise.resolve({ data: { name: n, id: 'guest_' + n, isVirtual: true }, error: null }); },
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

const page = makeSetup();
page.onLoad();
ok('V24-15 onLoad 生成 6 位邀请码及 3+3 展示',
  /^[A-Z0-9]{6}$/.test(page.data.inviteCode) &&
  page.data.inviteDisplay === page.data.inviteCode.slice(0, 3) + '-' + page.data.inviteCode.slice(3, 6),
  [page.data.inviteCode, page.data.inviteDisplay]);
page.shuffleInvite();
ok('V24-16 换一个仍为 6 位纯码 + 3+3 展示',
  /^[A-Z0-9]{6}$/.test(page.data.inviteCode) && page.data.inviteDisplay.indexOf('-') === 3);
page.copyInvite();
ok('V24-17 复制写入纯 6 位邀请码（无连字符）',
  wxCalls.clipboard.length === 1 && wxCalls.clipboard[0] === page.data.inviteCode, wxCalls.clipboard);
page.tapTemplate({ currentTarget: { dataset: { value: '🌸 小家' } } });
ok('V24-18 点模板整体替换，光标落 UTF-16 末尾',
  page.data.familyName === '🌸 小家' && page.data.nameCursor === '🌸 小家'.length && page.data.activeTemplate === '🌸 小家');
page.onFamilyName({ detail: { value: '我的家', cursor: 2 } });
page.lockCursor();
page.tapSticker({ currentTarget: { dataset: { value: '🌸' } } });
ok('V24-19 失焦前锁定光标 → 贴纸插入光标处并恢复 focus',
  page.data.familyName === '我的🌸家' && page.data.nameCursor === 2 + '🌸'.length && page.data.nameFocus === true, page.data.familyName);
page.onFamilyName({ detail: { value: '👶'.repeat(20), cursor: 20 } });
page.lockCursor();
page.tapSticker({ currentTarget: { dataset: { value: '🏠' } } });
ok('V24-20 超 20 码点内联报错，家庭名保持不变',
  page.data.familyName === '👶'.repeat(20) && /20/.test(page.data.familyError));
page.toggleStickerMore();
ok('V24-21 「更多 ›」展开贴纸网格', page.data.stickerMoreOpen === true);

page.tapChip({ currentTarget: { dataset: { label: '孩子' } } });
page.tapChip({ currentTarget: { dataset: { label: '配偶' } } });
ok('V24-22 chips 点选生成可编辑行并同步 on 态',
  page.data.presetRows.length === 2 && page.data.chips.filter((c) => c.on).map((c) => c.label).sort().join(',') === '孩子,配偶');
page.addChildRow();
page.onPresetName({ currentTarget: { dataset: { id: page.data.presetRows[2].id } }, detail: { value: '豆豆' } });
ok('V24-23 行内「＋ 再加一个孩子」+ 改小名后色块首字取最终称呼',
  page.data.rowCount === 3 && page.data.presetRows[2].name === '豆豆' && page.data.presetRows[2].badgeChar === '豆');
page.onPresetName({ currentTarget: { dataset: { id: page.data.presetRows[1].id } }, detail: { value: '爸爸' } });
page.removePresetRow({ currentTarget: { dataset: { id: page.data.presetRows[2].id } } });
ok('V24-24 删除行同步取消 chip 选中态',
  page.data.rowCount === 2 && page.data.chips.filter((c) => c.on).map((c) => c.label).sort().join(',') === '孩子,配偶');

calls.addGuestMember.length = 0;
page.setData({ displayName: '妈妈', familyMembersText: '爸爸、爸爸、妈妈、豆豆' });
page.createFamily();
await wait(40);
ok('V24-25 创建后按最终称呼去重/排除本人/合并自由输入，批量建云端占位',
  calls.createFamily.length === 1 && JSON.stringify(calls.addGuestMember) === JSON.stringify(['爸爸', '豆豆']) &&
  page.data.pendingInviteText === '爸爸、豆豆', calls.addGuestMember);

calls.addGuestMember.length = 0;
const emptyPage = makeSetup();
emptyPage.setData({ displayName: '妈妈', familyMembersText: '' });
emptyPage.createFamily();
await wait(30);
ok('V24-26 单亲 / 丁克 / 独居留空 → 零占位、零提示条',
  calls.addGuestMember.length === 0 && emptyPage.data.pendingInviteText === '');

const longPage = makeSetup();
longPage.onLoad();
longPage.setData({ displayName: '妈妈', familyMembersText: '宝'.repeat(13) });
longPage.createFamily();
ok('V24-27 超过 12 码点的称呼前置拒绝（不静默过滤）', /1–12/.test(longPage.data.familyError));

calls.joinFamily.length = 0;
const joinPage = makeSetup();
joinPage.setData({ joinCode: 'a7k-9m2', displayName: '朵朵' });
joinPage.joinFamily();
await wait(20);
ok('V24-28 加入页连字符 6 位码归一化后传纯码给云端',
  calls.joinFamily.length === 1 && calls.joinFamily[0][0] === 'A7K9M2', calls.joinFamily);

// ---------- 3. 静态契约 ----------
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const swxml = read('pages/setup/setup.wxml');
const sjs = read('pages/setup/setup.js');
const swxss = read('pages/setup/setup.wxss');
const jjs = read('pages/join/join.js');
const fjs = read('pages/family/family.js');
const fwxml = read('pages/family/family.wxml');
const sql = read('scripts/migrate_invite_code_6.sql');
ok('V24-29 setup.wxml 保留成员一句话输入与待邀请提示（兼容 AC-10/12）',
  swxml.indexOf('家里还有谁') !== -1 && swxml.indexOf('onFamilyMembers') !== -1 && swxml.indexOf('待邀请：{{pendingInviteText}}') !== -1);
ok('V24-30 模板一行横滑、贴纸横滑+更多、catchtouchstart 锁光标',
  swxml.indexOf('scroll-x="true"') !== -1 && swxml.indexOf('catchtouchstart="lockCursor"') !== -1 &&
  swxml.indexOf('toggleStickerMore') !== -1 && swxml.indexOf('除你之外的家人') !== -1);
ok('V24-31 setup.js 无自选邀请码输入且批量建占位',
  sjs.indexOf('onInviteCode') === -1 && sjs.indexOf('shuffleInvite') !== -1 && sjs.indexOf('store.addGuestMember') !== -1);
ok('V24-32 setup.wxss chips 4 列网格与横滑样式',
  swxss.indexOf('repeat(4, 1fr)') !== -1 && swxss.indexOf('white-space: nowrap') !== -1);
ok('V24-33 join.js 与 family.js 共用邀请码归一化模块',
  jjs.indexOf('preset.normalizeInviteCode') !== -1 && jjs.indexOf('preset.isValidInviteCode') !== -1 &&
  fjs.indexOf('preset.formatInviteCode') !== -1 && fwxml.indexOf('inviteCodeDisplay') !== -1);
ok('V24-34 SQL 6 位生成 + 连字符兼容 + 存量 8 位兼容',
  sql.indexOf('FOR i IN 1..6 LOOP') !== -1 && sql.indexOf("'[-\\s]'") !== -1 && sql.indexOf('{6}') !== -1 && sql.indexOf('{8}') !== -1);
ok('V24-35 云端 3 个邀请码函数与前端正则口径一致',
  /\[A-Z0-9\]\{6\}/.test(sql) && P.isValidInviteCode('A7K9M2') && !P.isValidInviteCode('A7K9M2Q'));

console.log('SETUP V2.4 专项：' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
})().catch(function (e) { console.error(e); process.exit(1); });
