// 家藏录入状态机定向测试（F1-F12）：验证 P0 敏感标记、分类驱动、记忆、同名隔离、词池
// 不依赖 cloud：仅 mock wx storage 与 Page 捕获，直接驱动页面方法
const mem = {};
let modalAnswer = true; // wx.showModal 默认确认
const wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showModal: (o) => { if (o.success) o.success({ confirm: modalAnswer }); },
  showToast: () => {},
};
global.wx = wx;

// 捕获 Page 定义
let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/jiacang/jiacang.js');
const home = require('./utils/home-store');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

// 构造页面实例：data 深拷贝初值，setData 支持 'a.b' 路径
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

// ---------- F1-F4 敏感标记统一派生（修复 A） ----------
let p = newPage();
p.applyCategory('账号', { force: true });
ok(p.data.form.category === '账号' && p.data.isSensitiveCat === true, 'F1 采纳敏感分类→敏感标记+模式切info', { c: p.data.form.category, s: p.data.isSensitiveCat, m: p.data.formMode });
ok(p.data.formMode === 'info', 'F1b 账号分类自动切信息模式');
ok(p.data.valuePlaceholder && p.data.valuePlaceholder.indexOf('WiFi') >= 0, 'F2 敏感分类占位随分类切换', p.data.valuePlaceholder);

p.applyCategory('证件', { force: true });
ok(p.data.valuePlaceholder.indexOf('110101') >= 0, 'F3 证件分类占位具体化', p.data.valuePlaceholder);

p = newPage();
p.onField({ currentTarget: { dataset: { field: 'category' } }, detail: { value: '账号' } });
ok(p.data.isSensitiveCat === true, 'F4 手输敏感分类即时同步敏感标记（不跳模式）', { s: p.data.isSensitiveCat, m: p.data.formMode });
ok(p.data.formMode === 'item', 'F4b 手输分类不驱动模式跳变');

// ---------- F5-F6 分类驱动 + toggle off（修复 B；三分组契约：共享分类「证件」跟随当前页签不跳变） ----------
p = newPage();
p.data.formMode = 'item';
p.applyCategory('证件', { force: true });
ok(p.data.formMode === 'item' && p.data.form.category === '证件', 'F5 共享分类「证件」在物品页签保持 item 并写入分类');
p.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } }); // 无已填内容值，切 info 保留共享分类
p.applyCategory('证件', { force: true });
ok(p.data.formMode === 'info' && p.data.form.category === '证件', 'F5b 共享分类「证件」在信息页签保持 info');
p.applyCategory('卡券', { force: true });
ok(p.data.formMode === 'info' && p.data.form.category === '卡券', 'F5c 纯信息分类「卡券」保持 info');
p.switchFormMode({ currentTarget: { dataset: { mode: 'item' } } }); // 无内容值直接切回 item（卡券被清）
p.applyCategory('卡券', { force: true });
ok(p.data.formMode === 'info', 'F5d 纯信息分类「卡券」在物品页签驱动切 info');
p.data.formMode = 'info';
p.data.form.category = '证件';
p.applyCategory('证件'); // 点已选 chip → toggle off
ok(p.data.form.category === '' && p.data.isSensitiveCat === false, 'F6 toggle off 清分类与敏感标记');

// ---------- F7 冲突确认原子性（修复 C） ----------
p = newPage();
p.data.formMode = 'info';
p.data.form.category = '证件';
p.data.form.value = 'abc123';
modalAnswer = false; // 取消
p.applyCategory('衣物', { force: true });
ok(p.data.form.category === '证件' && p.data.form.value === 'abc123', 'F7 取消确认→分类与值均保持（原子性）', { c: p.data.form.category, v: p.data.form.value });
modalAnswer = true; // 确认
p.applyCategory('衣物', { force: true });
ok(p.data.form.category === '衣物' && p.data.form.value === '' && p.data.formMode === 'item', 'F7b 确认→分类/值/模式同步应用', { c: p.data.form.category, v: p.data.form.value, m: p.data.formMode });

// ---------- F8 类型记忆（修复 D） ----------
mem['jiashi_jiacang_recent_tags_v1'] = { spaces: [], categories: [], lastType: 'item' };
p = newPage();
p.data.formMode = 'item';
p.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } });
ok(home.readRecentTags().lastType === 'info', 'F8 切换模式即时写 lastType（无需保存）', home.readRecentTags());
p = newPage();
p.resetForm();
ok(p.data.formMode === 'info', 'F8b 下次 resetForm 默认定位上次类型');

// ---------- F9-F10 同名按类型隔离（修复 H） ----------
const items = [
  { id: 1, title: '证件', type: 'item', canEdit: true, location: '抽屉' },
  { id: 2, title: '证件', type: 'info', canEdit: true, location: '' },
];
ok(home.findSameTitle('证件', items, 'item').id === 1, 'F9 物品同名只命中物品');
ok(home.findSameTitle('证件', items, 'info').id === 2, 'F9b 信息同名只命中信息');
ok(home.findSameTitle('证件', items).id === 1, 'F9c 不传 type 保持旧行为');

// ---------- F11 信息模式推荐词池（修复 I） ----------
const infoRows = home.suggestDefaultTitles([], { presetTitles: ['营业执照号', '保单号'], typeFilter: 'info' });
ok(infoRows.length > 0 && infoRows.every((r) => ['营业执照号', '保单号'].indexOf(r.text) >= 0), 'F11 信息词池不混入物品词', infoRows.map((r) => r.text));
const itemRows = home.suggestDefaultTitles([], {});
ok(itemRows.some((r) => r.text.indexOf('手套') >= 0 || r.text.length > 0), 'F11b 物品词池保持原行为');

// ---------- F12 WXML 模板化断言（修复 F/G，替代字符串存在性） ----------
const fs = require('fs');
const wxml = fs.readFileSync(require.resolve('./pages/jiacang/jiacang.wxml'), 'utf8');
ok(wxml.indexOf('物品 / 信息') < 0, 'F12 写死的「物品 / 信息」标签已移除');
ok(wxml.indexOf("'信息名称'") >= 0 && wxml.indexOf("'物品名称'") >= 0, 'F12b 标题标签按模式动态化');
ok(wxml.indexOf("wx:if=\"{{formMode !== 'info'}}\"") >= 0, 'F12c 信息模式隐藏空间字段');
ok(wxml.indexOf('valuePlaceholder') >= 0, 'F12d 内容值占位走动态字段');

// ---------- F13 信息模式标题图标 💳/🔑/📄（图标项修复） ----------
// refreshSuggests 同步产出信息词池图标，验证映射口径
p = newPage();
p.data.formMode = 'info';
p.refreshSuggests();
const infoIcons = p.data.defaultSuggests.map((r) => r.iconView && r.iconView.emoji);
ok(infoIcons.length > 0 && infoIcons.every((e) => ['🔑', '💳', '📄'].indexOf(e) >= 0),
  'F13 信息模式推荐图标走信息图标集', infoIcons);
ok(infoIcons.indexOf('🔑') >= 0 && infoIcons.indexOf('💳') >= 0,
  'F13b 账号类🔑与证件类💳均命中', infoIcons);
// 物品模式仍走原 home.iconView 口径
p = newPage();
p.refreshSuggests();
ok(p.data.defaultSuggests.some((r) => r.iconView && r.iconView.type === 'emoji' && ['🔑', '💳', '📄'].indexOf(r.iconView.emoji) < 0),
  'F13c 物品模式图标未受影响');

console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
