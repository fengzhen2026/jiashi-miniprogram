// 家序 · 保障档案贯通（到期提醒挂关联查看入口）定向测试（纯本地，不触网）
// 覆盖：archive-expire 入口 URL / 行与抽屉动作 / WXML 接线；
//      jiacang ?focus 深链解析与一次消费（可编辑→修改弹层、仅可查看→只读详情、未命中→提示）；
//      jiacang 只读弹层同家共享泛化（隐藏切家按钮/来源行）；detail 到期待办「关联记录」入口
// 运行：node _test_archive_expire_view.js

const fs = require('fs');
const mem = {};
let toasts = [];
let navs = [];
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  getSystemInfoSync: () => ({ platform: 'ios', SDKVersion: '3.18.2' }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop' } }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  canIUse: () => true,
  request: (opt) => { setTimeout(() => { if (opt && opt.fail) opt.fail({ errMsg: 'offline' }); if (opt && opt.complete) opt.complete({}); }, 0); },
  login: (o) => { if (o && o.success) o.success({ code: 'mock' }); },
  showToast: (o) => { toasts.push((o && o.title) || ''); },
  showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
  navigateTo: (o) => { navs.push(o && o.url); },
  switchTab: () => {}, navigateBack: () => {}, redirectTo: () => {},
};
let captured = null;
global.Page = (opts) => { captured = opts; };
global.getCurrentPages = () => [];

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, name) { ok(a === b, name, { got: a, want: b }); }

function setPath(obj, key, val) {
  const parts = String(key).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}
function newPage(def) {
  const p = Object.create(def);
  p.data = JSON.parse(JSON.stringify(def.data || {}));
  p.setData = function (d) {
    const self = this;
    Object.keys(d || {}).forEach(function (k) {
      if (k.indexOf('.') >= 0) setPath(self.data, k, d[k]);
      else self.data[k] = d[k];
    });
  };
  return p;
}
function loadPage(rel) {
  captured = null;
  delete require.cache[require.resolve(rel)];
  require(rel);
  return captured;
}

// ===== A. archive-expire：focusUrl / goRecord / goRecordFromSheet / WXML =====
{
  const mod = require('./pages/archive-expire/archive-expire.js');
  eq(mod.focusUrl(12), '/pages/jiacang/jiacang?focus=12', 'A1 focusUrl 数字 id');
  eq(mod.focusUrl('7'), '/pages/jiacang/jiacang?focus=7', 'A2 focusUrl 字符串 id');
  eq(mod.focusUrl('a b'), '/pages/jiacang/jiacang?focus=a%20b', 'A3 focusUrl 编码');
  ok(mod.focusUrl('') === '' && mod.focusUrl(null) === '' && mod.focusUrl(undefined) === '', 'A4 空 id 不生成 URL');

  const def = mod && captured ? captured : null;
  const p = newPage(loadPage('./pages/archive-expire/archive-expire.js'));
  navs = [];
  p.goRecord({ currentTarget: { dataset: { id: 12 } } });
  eq(navs[navs.length - 1], '/pages/jiacang/jiacang?focus=12', 'A5 goRecord 跳家记定位');
  navs = [];
  p.goRecord({ currentTarget: { dataset: {} } });
  eq(navs.length, 0, 'A6 goRecord 空 id 不跳');

  // 抽屉入口：先关抽屉再跳
  p.setData({ sheetVisible: true, sheet: { id: 34, title: '车险保单' } });
  navs = [];
  p.goRecordFromSheet();
  ok(p.data.sheetVisible === false && p.data.sheet === null, 'A7 goRecordFromSheet 先关抽屉');
  eq(navs[navs.length - 1], '/pages/jiacang/jiacang?focus=34', 'A8 goRecordFromSheet 跳对应记录');
  navs = [];
  p.setData({ sheetVisible: true, sheet: null });
  p.goRecordFromSheet();
  eq(navs.length, 0, 'A9 无 sheet 时不跳');

  const wxml = fs.readFileSync('pages/archive-expire/archive-expire.wxml', 'utf8');
  const wxss = fs.readFileSync('pages/archive-expire/archive-expire.wxss', 'utf8');
  ok(wxml.indexOf('bindtap="openRemind"') >= 0 && wxml.indexOf('catchtap="goRecord"') >= 0 && wxml.indexOf('data-id="{{item.id}}"') >= 0,
    'A10 WXML：整行 openRemind 保留 + catchtap goRecord 入口');
  ok(wxml.indexOf('查看记录 ›') >= 0 && wxml.indexOf('class="ex-side"') >= 0, 'A11 WXML：行右侧查看记录胶囊');
  ok(wxml.indexOf('catchtap="goRecordFromSheet"') >= 0 && wxml.indexOf('查看这条记录（去家记） ›') >= 0, 'A12 WXML：抽屉内查看这条记录入口');
  ok(wxss.indexOf('.ex-side') >= 0 && wxss.indexOf('.ex-link') >= 0 && wxss.indexOf('.ex-record-link') >= 0, 'A13 WXSS：入口样式已加');
}

// ===== B. jiacang：onLoad 解析 focus + _consumeFocus 一次消费 =====
{
  const def = loadPage('./pages/jiacang/jiacang.js');
  // onLoad 解析（resetForm 桩掉，只验证参数处理）
  const p0 = newPage(def);
  p0.resetForm = () => {};
  p0.onLoad({ focus: '12' });
  eq(p0._focusId, '12', 'B1 onLoad 解析 focus');
  const p1 = newPage(def);
  p1.resetForm = () => {};
  p1.onLoad({ focus: 'a%20b' });
  eq(p1._focusId, 'a b', 'B2 onLoad decodeURIComponent focus');
  const p2 = newPage(def);
  p2.resetForm = () => {};
  p2.onLoad({});
  ok(p2._focusId === undefined, 'B3 无 focus 参数不设 _focusId');

  // 可编辑命中 → openEdit（修改弹层）
  const p3 = newPage(def);
  let editArg = null;
  p3.openEdit = (e) => { editArg = e; p3.data.editorOpen = true; };
  p3._focusId = '12';
  p3.data.all = [{ id: 12, title: '车险保单', type: 'info', canEdit: true, familyId: null }];
  p3.data.items = [{ id: 12, title: '车险保单', crossFamily: false, canEdit: true }];
  p3._consumeFocus();
  ok(editArg && String(editArg.currentTarget.dataset.id) === '12', 'B4 可编辑命中 → openEdit');
  ok(p3._focusId === null, 'B5 消费后清空 _focusId');

  // 仅可查看命中（家人共享）→ 只读详情弹层
  const p4 = newPage(def);
  p4.openEdit = () => { throw new Error('不应打开修改弹层'); };
  p4._focusId = '21';
  p4.data.all = [{ id: 21, title: '老婆的医保卡', type: 'info', canEdit: false, familyId: null }];
  p4.data.items = [{ id: 21, title: '老婆的医保卡', canEdit: false, crossFamily: false, isInfo: true, expire: { label: '还剩 3 天' } }];
  p4._consumeFocus();
  ok(p4.data.roDetailOpen === true && p4.data.roItem && p4.data.roItem.id === 21, 'B6 仅可查看命中 → 只读详情弹层');
  eq(p4._focusId, null, 'B7 只读路径也清空 _focusId');

  // 未命中 → toast，不开弹层
  const p5 = newPage(def);
  let edit5 = 0;
  p5.openEdit = () => { edit5++; };
  p5._focusId = '99';
  p5.data.all = [{ id: 12, canEdit: true }];
  p5.data.items = [];
  toasts = [];
  p5._consumeFocus();
  ok(edit5 === 0 && p5.data.roDetailOpen !== true && toasts[toasts.length - 1] === '没找到这条记录，可能已删除或不在当前家',
    'B8 未命中 → toast 留在列表', toasts);
  eq(p5._focusId, null, 'B9 未命中清空 _focusId');

  // 幂等：二次调用不再触发
  const p6 = newPage(def);
  let edit6 = 0;
  p6.openEdit = () => { edit6++; };
  p6._focusId = '12';
  p6.data.all = [{ id: 12, canEdit: true }];
  p6.data.items = [];
  p6._consumeFocus();
  p6._consumeFocus();
  eq(edit6, 1, 'B10 二次调用不重复弹层（一次消费）');

  // 跨家条目即使 canEdit=true 也不进修改弹层（走只读）
  mem['jiashi_family_ctx_v1'] = { familyId: 7, meId: 'me1', meName: '我' };
  const p7 = newPage(def);
  let edit7 = 0;
  p7.openEdit = () => { edit7++; };
  p7._focusId = '33';
  p7.data.all = [{ id: 33, canEdit: true, familyId: 999 }];
  p7.data.items = [{ id: 33, canEdit: true, crossFamily: true }];
  p7._consumeFocus();
  ok(edit7 === 0 && p7.data.roDetailOpen === true && p7.data.roItem.id === 33, 'B11 跨家条目走只读（不进修改）');
  delete mem['jiashi_family_ctx_v1'];

  // load() 中 focus 前置重置筛选，且顺序在 applyView 之后调 _consumeFocus
  const js = fs.readFileSync('pages/jiacang/jiacang.js', 'utf8');
  ok(js.indexOf("if (self._focusId) {") >= 0 && js.indexOf("activeSpace: 'all', activeBelong: 'all', keyword: '', scope: 'current'") >= 0,
    'B12 load 中带 focus 时重置筛选与作用域');
  ok(js.indexOf("self._consumeFocus();") > js.indexOf('self.applyView();'), 'B13 _consumeFocus 在 applyView 之后调用');

  // 只读弹层模板：来源行/切家按钮仅跨家显示；同家共享只读提示
  const jw = fs.readFileSync('pages/jiacang/jiacang.wxml', 'utf8');
  ok(jw.indexOf('wx:if="{{roItem.crossFamily}}" class="source-row"') >= 0, 'B14 只读弹层来源行仅跨家显示');
  ok(jw.indexOf('wx:if="{{roItem.crossFamily}}" class="btn btn-primary ro-switch-btn"') >= 0, 'B15 只读弹层「切到该家庭再处理」仅跨家显示');
  ok(jw.indexOf('这条由家人创建，你只能查看；需要修改或删除请联系创建者。') >= 0, 'B16 同家共享只读提示文案');
}

// ===== C. detail：到期待办「关联记录 · 查看家记原件」 =====
{
  const def = loadPage('./pages/detail/detail.js');
  ok(!!def && typeof def.goArchiveRecord === 'function', 'C1 detail.goArchiveRecord 已定义');
  const p = newPage(def);
  navs = [];
  p.setData({ task: { id: 't1', kind: 'expire', sourceId: '12', title: '车险到期' } });
  p.goArchiveRecord();
  eq(navs[navs.length - 1], '/pages/jiacang/jiacang?focus=12', 'C2 到期待办跳家记定位来源记录');
  navs = [];
  p.setData({ task: { id: 't2', kind: 'expire', sourceId: '', title: '无来源' } });
  p.goArchiveRecord();
  eq(navs.length, 0, 'C3 无 sourceId 不跳');
  navs = [];
  p.setData({ task: { id: 't3', kind: 'todo', sourceId: '12' } });
  p.goArchiveRecord();
  eq(navs[navs.length - 1], '/pages/jiacang/jiacang?focus=12', 'C4 方法本身只按 sourceId 跳（模板已限定 kind=expire）');

  const dw = fs.readFileSync('pages/detail/detail.wxml', 'utf8');
  const dws = fs.readFileSync('pages/detail/detail.wxss', 'utf8');
  ok(dw.indexOf("task.kind === 'expire' && task.sourceId") >= 0 && dw.indexOf('bindtap="goArchiveRecord"') >= 0 && dw.indexOf('查看家记原件 ›') >= 0,
    'C5 detail.wxml：仅 kind=expire 且有 sourceId 显示关联记录入口');
  ok(dws.indexOf('.kv .v.link-v') >= 0, 'C6 detail.wxss：关联记录链接样式');
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
if (fail) process.exit(1);
