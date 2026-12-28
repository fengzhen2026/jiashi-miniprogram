// 家藏归属与可见范围 P0 定向测试（B1-B12）
// 验证：三轴分离、不自动提权、显式确认、归属徽标/筛选、文案合并、迁移脚本边界
const fs = require('fs');
const path = require('path');
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showModal: () => {},
  showToast: () => {},
};

let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/jiacang/jiacang.js');
const home = require('./utils/home-store');

// 注入成员查询桩（真实 cloud-store.listMembers 契约：id/name/role/isMe）
const cloudPath = require.resolve('./utils/cloud-store');
const members = [
  { id: 'u1', name: '爸爸', role: '管理员', isMe: true },
  { id: 'u2', name: '朵朵', role: '孩子', isMe: false },
  { id: 'u3', name: '弟弟', role: '孩子', isMe: false },
];
require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: { listMembers: () => Promise.resolve(members) } };

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

function newPage() {
  const p = Object.create(pageDef);
  p.data = JSON.parse(JSON.stringify(pageDef.data));
  p.setData = function (patch) {
    Object.keys(patch).forEach((k) => {
      const v = patch[k];
      if (k.indexOf('.') < 0) { p.data[k] = v; return; }
      const seg = k.split('.'); let cur = p.data;
      for (let i = 0; i < seg.length - 1; i++) { cur = cur[seg[i]] = cur[seg[i]] || {}; }
      cur[seg[seg.length - 1]] = v;
    });
  };
  p.data.all = [];
  p.data.formMode = 'item';
  return p;
}

// ---------- B1-B2 初始态与文案合并 ----------
let p = newPage();
ok(p.data.form.belongTo === '' && p.data.form.visibility === 'only_me', 'B1 默认归属自己且仅自己可见（零提权）');
ok(p.data.visibilityOptions.length === 2 && p.data.visibilityOptions[1].label === '家人可见', 'B2 可见档位收敛为「仅自己 / 家人可见」', p.data.visibilityOptions);
ok(p.data.visibilityOptions.some((o) => o.label === '核心家人' || o.label === '全家可见') === false, 'B2b 录入选项无旧误导文案');

// ---------- B3-B6 成员加载与显式确认（不自动提权） ----------
p.loadMembersBestEffort();
setTimeout(function () {
  ok(p.data.meId === 'u1' && p.data.belongNameMap['u2'] === '朵朵', 'B3 成员加载含 ID 与显示名映射', p.data.belongNameMap);
  ok(p.data.belongChips.length === 4 && p.data.belongChips[1].label === '朵朵' && p.data.belongChips[3].value === 'family', 'B3b 归属选项=自己/孩子/全家共用，孩子置顶', p.data.belongChips);

  p.onBelong({ currentTarget: { dataset: { id: 'u2', value: 'u2' } } });
  ok(p.data.form.belongTo === 'u2' && p.data.form.visibility === 'only_me', 'B4 归属选朵朵不改 visibility（防静默提权）', p.data.form);
  ok(p.data.belongConfirmVisible === true && p.data.belongConfirmTitle.indexOf('朵朵') >= 0, 'B4b 出现显式确认条且含目标名', p.data.belongConfirmTitle);

  p.onBelongVisibility({ currentTarget: { dataset: { key: 'core_family' } } });
  ok(p.data.form.visibility === 'core_family' && p.data.belongConfirmVisible === false, 'B5 显式点选「家人可见」后才提权并关闭确认条');

  p.onBelong({ currentTarget: { dataset: { id: 'self', value: 'u1' } } });
  ok(p.data.form.belongTo === 'u1' && p.data.belongConfirmVisible === false, 'B6 归属选自己不弹确认条');

  p.onBelong({ currentTarget: { dataset: { id: 'family', value: 'family' } } });
  ok(p.data.form.belongTo === 'family' && p.data.belongConfirmTitle.indexOf('全家共用') >= 0, 'B6b 归属选全家共用弹确认条');

  // ---------- B7-B8 归属徽标与筛选 ----------
  const origStore = home.createStore;
  home.createStore = () => ({ search: (kw, list) => ({ data: list }) });
  p.data.all = [
    { id: 1, title: '轮滑鞋', location: '阳台柜', ownerId: 'u1', ownerName: '爸爸', belongTo: 'u2', visibility: 'core_family', space: '阳台', type: 'item' },
    { id: 2, title: '手套', ownerId: 'u1', ownerName: '爸爸', belongTo: '', visibility: 'only_me', space: '玄关', type: 'item' },
    { id: 3, title: '自行车', ownerId: 'u1', ownerName: '爸爸', belongTo: 'family', visibility: 'core_family', space: '阳台', type: 'item' },
    { id: 4, title: '旧物', ownerId: 'u1', ownerName: '爸爸', belongTo: 'u9', visibility: 'only_me', space: '储物间', type: 'item' },
  ];
  p.applyView();
  ok(p.data.items[0].belongLabel === '朵朵的' && p.data.items[1].belongLabel === '' && p.data.items[2].belongLabel === '全家共用' && p.data.items[3].belongLabel === '已离开成员', 'B7 归属徽标：他人/自己/共用/悬空四类正确', p.data.items.map((x) => x.belongLabel));
  ok(p.data.items[0].visibilityLabel === '家人可见', 'B7b 列表可见文案已合并');

  p.switchBelong({ currentTarget: { dataset: { belong: 'u2' } } });
  ok(p.data.items.length === 1 && p.data.items[0].id === 1, 'B8 按孩子筛选仅返回该孩子条目', p.data.items.length);
  p.switchBelong({ currentTarget: { dataset: { belong: 'self' } } });
  ok(p.data.items.length === 1 && p.data.items[0].id === 2, 'B8b 按自己筛选含空归属历史行');
  p.switchBelong({ currentTarget: { dataset: { belong: 'family' } } });
  ok(p.data.items.length === 1 && p.data.items[0].id === 3, 'B8c 按全家共用筛选');

  // ---------- B9 编辑态归一与 payload ----------
  p.openEdit({ currentTarget: { dataset: { id: 1 } } });
  ok(p.data.form.belongTo === 'u2' && p.data.editBelongTo === 'u2', 'B9 编辑载入归属');
  p.data.all[0].visibility = 'family';
  p.openEdit({ currentTarget: { dataset: { id: 1 } } });
  ok(p.data.form.visibility === 'core_family', 'B9b 历史 family 档位编辑时归一为家人可见');

  let captured = null;
  home.createStore = () => ({
    update: (id, payload) => { captured = payload; return Promise.resolve({ data: null, error: null }); },
    create: () => Promise.resolve({ data: null, error: null }),
  });
  p.submitEditor();
  ok(captured && captured.belongTo === 'u2' && captured.belongFromName === '朵朵', 'B10 提交携带归属与显示名快照', captured && { b: captured.belongTo, f: captured.belongFromName, t: captured.belongToName });
  home.createStore = origStore;

  // ---------- B11-B12 文案收口与迁移边界 ----------
  const root = __dirname;
  const files = ['pages/family/family.wxml', 'pages/mine/mine.js', 'pages/detail/detail.js', 'utils/home-store.js', 'pages/jiacang/jiacang.js', 'pages/jiacang/jiacang.wxml'];
  const stale = files.filter((f) => /核心家人|全家可见/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  ok(stale.length === 0, 'B11 家藏/家庭/我的/详情文案已全部收口', stale);
  const sql = fs.readFileSync(path.join(root, 'scripts/migrate_home_belong_to.sql'), 'utf8');
  ok(/ADD COLUMN IF NOT EXISTS belong_to text/.test(sql) && !/CREATE POLICY|DROP POLICY/.test(sql), 'B12 迁移脚本仅加列加索引，不改 RLS');

  // ---------- B13-B14 成员拉取失败降级：归属 UI 不得整体消失 ----------
  const pEmpty = newPage();
  require.cache[cloudPath].exports = { listMembers: () => Promise.resolve([]) };
  pEmpty.loadMembersBestEffort();
  setTimeout(function () {
    ok(pEmpty.data.belongChips.length === 2 && pEmpty.data.belongChips[0].label === '自己' && pEmpty.data.belongChips[1].value === 'family', 'B13 无成员时降级为基础归属选项', pEmpty.data.belongChips);
    const pReject = newPage();
    require.cache[cloudPath].exports = { listMembers: () => Promise.reject(new Error('offline')) };
    pReject.loadMembersBestEffort();
    setTimeout(function () {
      ok(pReject.data.belongChips.length === 2, 'B14 成员查询异步失败同样降级', pReject.data.belongChips);
      require.cache[cloudPath].exports = { listMembers: () => Promise.resolve(members) };

      // ---------- B15 悬空归属编辑态提示与重选 ----------
      p.data.belongNameMap = { u1: '爸爸', u2: '朵朵' };
      p.data.all.push({ id: 99, title: '旧物', location: '储物间', ownerId: 'u1', belongTo: 'u9', visibility: 'only_me', space: '储物间', type: 'item' });
      p.openEdit({ currentTarget: { dataset: { id: 99 } } });
      ok(p.data.belongOrphan === true, 'B15 悬空归属编辑态提示重选');
      p.onBelong({ currentTarget: { dataset: { id: 'self', value: 'u1' } } });
      ok(p.data.belongOrphan === false && p.data.form.belongTo === 'u1', 'B15b 重选归属后清除提示');
      ok(p._belongTouched === true, 'B16 显式选归属留痕，供同名更新判定');
      p.resetForm();
      ok(p._belongTouched === false, 'B16b 重置表单清除归属显式选择标记');

      console.log('RESULT  pass=' + pass + ' fail=' + fail);
      process.exit(fail ? 1 : 0);
    }, 20);
  }, 20);
}, 20);
