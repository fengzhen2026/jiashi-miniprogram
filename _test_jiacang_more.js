// 家记「更多」推荐词面板与分类/敏感派生统一回归：M1-M15
// 运行：node _test_jiacang_more.js
// 重点：不污染 defaultSuggests（列表页共用）、分组全覆盖、R1 不套用到全量、6 处复位防幽灵展开
// 运行目录无关：脚本内使用相对路径读取 pages/，固定到脚本所在目录（2026-12-31 全量回归修复）
process.chdir(__dirname);
const fs = require('fs');
const mem = {};
let modalAnswer = true;
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showModal: (o) => { if (o.success) o.success({ confirm: modalAnswer }); },
  showToast: () => {},
};

let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/jiacang/jiacang.js');
const home = require('./utils/home-store');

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
  p.load = function () {}; // 屏蔽保存后云端 reload
  return p;
}

function ev(g, i) { return { currentTarget: { dataset: g !== undefined ? { g: g, i: i } : { index: i } } }; }
function fieldEv(field, value) { return { currentTarget: { dataset: { field: field } }, detail: { value: value } }; }
function flattenTexts(groups) {
  const out = [];
  groups.forEach((g) => g.items.forEach((s) => out.push(s.text)));
  return out;
}

(async function run() {
  // ---------- M1 物品分组全覆盖、无重复、无池外幽灵词 ----------
  const p1 = newPage();
  p1.data.editorOpen = true;
  p1.refreshSuggests();
  p1.toggleMoreSuggests();
  const itemWords = flattenTexts(p1.data.moreGroups);
  const expectedPool = [];
  home.TITLE_PRESETS.forEach((w) => { if (expectedPool.indexOf(w) < 0) expectedPool.push(w); });
  Object.keys(home._seasonWords).forEach((k) => home._seasonWords[k].forEach((w) => {
    if (expectedPool.indexOf(w) < 0) expectedPool.push(w);
  }));
  ['玩具', '绘本', '尿不湿', '奶瓶'].forEach((w) => { if (expectedPool.indexOf(w) < 0) expectedPool.push(w); });
  ok(p1.data.moreOpen === true && p1.data.moreGroups.length === 6, 'M1a 物品展开为 6 个分组', p1.data.moreGroups.map((g) => g.label));
  ok(new Set(itemWords).size === itemWords.length, 'M1b 物品分组内无重复词', itemWords.length);
  const missing = expectedPool.filter((w) => itemWords.indexOf(w) < 0);
  const extra = itemWords.filter((w) => expectedPool.indexOf(w) < 0);
  ok(missing.length === 0 && extra.length === 0, 'M1c 物品分组与全量词池精确相等（含季节/儿童补充词）', { missing: missing, extra: extra });

  // ---------- M2 展开不污染 defaultSuggests / 列表页契约 ----------
  ok(p1.data.defaultSuggests.length === 5, 'M2a 展开更多后 defaultSuggests 仍为 Top5', p1.data.defaultSuggests.length);
  ok(home.suggestDefaultTitles([], { month: 12 }).length === 5, 'M2b 底层打分函数默认 5 条契约不变');

  // ---------- M3 图标白名单（防高版本 emoji） ----------
  const badIcons = [];
  p1.data.moreGroups.forEach((g) => g.items.forEach((s) => {
    if (s.iconView.type === 'emoji' && home._iconAllowed.indexOf(s.iconView.emoji) < 0) badIcons.push(s.text + ':' + s.iconView.emoji);
  }));
  ok(badIcons.length === 0, 'M3 展开全部物品图标均在白名单', badIcons);

  // ---------- M4 「更多」不套 R1（30 天已录词在更多里仍可点，Top5 仍排除） ----------
  const p4 = newPage();
  p4.data.all = [{ title: '围巾', updatedAt: new Date().toISOString(), canEdit: true, type: 'item' }];
  p4.refreshSuggests();
  p4.toggleMoreSuggests();
  ok(p4.data.defaultSuggests.every((s) => s.text !== '围巾'), 'M4a Top5 仍排除 30 天内已录「围巾」');
  ok(flattenTexts(p4.data.moreGroups).indexOf('围巾') >= 0, 'M4b 「更多」全量池仍包含「围巾」可再次填写');

  // ---------- M5 信息模式按 L1-L4 分组、图标走信息三色集 ----------
  const p5 = newPage();
  p5.data.formMode = 'info';
  p5.refreshSuggests();
  p5.toggleMoreSuggests();
  const infoTexts = flattenTexts(p5.data.moreGroups);
  const infoLabels = p5.data.moreGroups.map((g) => g.label);
  ok(JSON.stringify(infoLabels) === JSON.stringify(['家家常用', '多数家庭常用', '按场景需要', '小众专用']), 'M5a 信息模式按 L1-L4 四档分组', infoLabels);
  ok(infoTexts.length === 27 && infoTexts.indexOf('冬季手套') < 0, 'M5b 信息全量 27 词且不混物品词', infoTexts.length);
  const infoBadIcon = [];
  p5.data.moreGroups.forEach((g) => g.items.forEach((s) => {
    if (['🔑', '💳', '📄'].indexOf(s.iconView.emoji) < 0) infoBadIcon.push(s.text + ':' + s.iconView.emoji);
  }));
  ok(infoBadIcon.length === 0, 'M5c 信息展开图标全部为 🔑/💳/📄', infoBadIcon);

  // ---------- M6 展开/收起切换 ----------
  p5.toggleMoreSuggests();
  ok(p5.data.moreOpen === false, 'M6 再次点击「更多」收起面板');

  // ---------- M7 点词回填（跨组 g/i 索引） ----------
  const p7 = newPage();
  p7.data.editorOpen = true;
  p7.refreshSuggests();
  p7.toggleMoreSuggests();
  p7.pickMoreSuggestion(ev(1, 2)); // 第 2 组「证件卡片」第 3 个 = 户口本
  ok(p7.data.form.title === '户口本' && p7.data.moreOpen === false && p7.data.defaultSuggests.length === 0, 'M7a 物品点词回填标题并收起面板', p7.data.form.title);
  ok(p7.data.titleIcon && p7.data.titleIcon.emoji === home.iconView('户口本', '').emoji, 'M7b 点词后标题图标与 iconView 口径一致', p7.data.titleIcon);

  const p7i = newPage();
  p7i.data.formMode = 'info';
  p7i.data.editorOpen = true;
  p7i.refreshSuggests();
  p7i.toggleMoreSuggests();
  const expectedIcon1 = p7i.data.moreGroups[1].items[0].iconView.emoji; // 驾驶证号列表内图标
  p7i.pickMoreSuggestion(ev(1, 0)); // L2 第 1 个 = 驾驶证号
  ok(p7i.data.form.title === '驾驶证号' && p7i.data.formMode === 'info' && p7i.data.titleIcon.emoji === '💳' && expectedIcon1 === '💳' && p7i.data.moreOpen === false, 'M7c 信息点词回填「驾驶证号」→ 💳、模式保持 info 且与列表一致', { t: p7i.data.form.title, ic: p7i.data.titleIcon });
  // 确定性图标校验：身份证号→💳
  const idIdx = p7i.data.moreGroups[0].items.map((s) => s.text).indexOf('身份证号');
  p7i.pickMoreSuggestion(ev(0, idIdx));
  ok(p7i.data.form.title === '身份证号' && p7i.data.titleIcon.emoji === '💳', 'M7c2 「身份证号」回填且图标 💳', p7i.data.titleIcon);
  // 信息敏感分类联动（如 WiFi 密码 → 账号 → 敏感标记/红线占位）
  p7i.data.form.title = '';
  p7i.refreshSuggests();
  p7i.toggleMoreSuggests();
  const g0 = p7i.data.moreGroups[0].items.map((s) => s.text).indexOf('WiFi 密码');
  p7i.pickMoreSuggestion(ev(0, g0));
  ok(p7i.data.form.title === 'WiFi 密码' && p7i.data.titleIcon.emoji === '🔑', 'M7d 信息敏感词「WiFi 密码」回填且图标为 🔑', p7i.data.titleIcon);

  // ---------- M8 复位路径全覆盖（防幽灵展开） ----------
  // R-a 输入任意字符立即收起（不等防抖）
  let p8 = newPage();
  p8.toggleMoreSuggests();
  p8.onField(fieldEv('title', '围'));
  ok(p8.data.moreOpen === false, 'M8a 输入标题立即收起「更多」');
  // R-b 点词 → 清空标题 → 防抖恢复 Top5 后 moreOpen 仍为 false（不自动弹回）
  p8 = newPage();
  p8.refreshSuggests();
  p8.toggleMoreSuggests();
  p8.pickDefaultSuggestion(ev(undefined, 0));
  p8.onField(fieldEv('title', ''));
  await new Promise((r) => setTimeout(r, 220));
  ok(p8.data.moreOpen === false && p8.data.defaultSuggests.length === 5, 'M8b 清空标题恢复 Top5 时不幽灵展开', { mo: p8.data.moreOpen, n: p8.data.defaultSuggests.length });
  // R-c closeEditor
  p8.toggleMoreSuggests();
  p8.closeEditor();
  ok(p8.data.moreOpen === false, 'M8c closeEditor 复位 moreOpen');
  // R-d 切换模式（switchFormMode → _afterModeChange → _refreshByMode）
  p8 = newPage();
  p8.toggleMoreSuggests();
  p8.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } });
  ok(p8.data.formMode === 'info' && p8.data.moreOpen === false, 'M8d 切换物品/信息模式后收起');
  p8.toggleMoreSuggests();
  ok(flattenTexts(p8.data.moreGroups).indexOf('围巾') < 0 && p8.data.moreGroups.length === 4, 'M8e 切模式后重新展开为新词池（无跨模式残留）');
  // R-e 分类驱动模式切换（applyCategory 走 _refreshByMode）
  p8 = newPage();
  p8.data.formMode = 'info';
  p8.data.form.category = '账号';
  p8.toggleMoreSuggests();
  p8.applyCategory('衣物', { force: true });
  ok(p8.data.formMode === 'item' && p8.data.moreOpen === false, 'M8f 分类驱动切回物品模式时收起面板');
  // R-f resetForm / openEditor / openEdit
  p8.toggleMoreSuggests();
  p8.resetForm();
  ok(p8.data.moreOpen === false, 'M8g resetForm 复位');
  p8.toggleMoreSuggests();
  const beforeBadIdTitle = p8.data.form.title;
  p8.openEdit({ currentTarget: { dataset: { id: 99 } } }); // id 不存在提前 return，不污染当前表单
  ok(p8.data.moreOpen === true && p8.data.form.title === beforeBadIdTitle, 'M8h openEdit 陌生 id 提前返回不破坏现场');
  p8.data.all = [{ id: 1, title: '手套', type: 'item', location: '抽屉', space: '卧室', visibility: 'only_me' }];
  p8.openEdit({ currentTarget: { dataset: { id: 1 } } });
  ok(p8.data.moreOpen === false, 'M8i openEdit 真实条目复位');
  // R-g 保存成功 _afterSave
  p8.data.form.title = '手套';
  p8.toggleMoreSuggests();
  p8.data.moreOpen = true;
  p8._afterSave({ data: { id: 2 } }, { space: '其他', category: '', type: 'item', visibility: 'only_me' });
  ok(p8.data.moreOpen === false && p8.data.editorOpen === false, 'M8j 保存成功后复位 moreOpen 并关闭弹层');

  // ---------- M9 列表页推荐行点击原行为不受影响（仍 5 条、不开 moreOpen） ----------
  const p9 = newPage();
  p9.data.all = [];
  p9.refreshSuggests();
  p9.pickDefaultSuggestion(ev(undefined, 0));
  ok(p9.data.editorOpen === true && p9.data.form.title.length > 0 && p9.data.moreOpen === false, 'M9 列表页推荐 chip 点击仍自动开弹层填词且不带展开态');

  // ---------- M10 WXML / WXSS 静态契约 ----------
  const wxml = fs.readFileSync(require.resolve('./pages/jiacang/jiacang.wxml'), 'utf8');
  const wxss = fs.readFileSync(require.resolve('./pages/jiacang/jiacang.wxss'), 'utf8');
  const recBlock = wxml.slice(wxml.indexOf('class="recommend-row"'), wxml.indexOf('class="recommend-row"') + 600);
  ok(recBlock.indexOf('toggleMoreSuggests') < 0 && recBlock.indexOf('chip-more') < 0, 'M10a 列表页推荐行不出现「更多」入口');
  ok(wxml.indexOf('catchtap="toggleMoreSuggests"') >= 0 && wxml.indexOf('catchtap="pickMoreSuggestion"') >= 0, 'M10b 弹层内「更多」与词条均用 catchtap 防冒泡');
  ok(wxml.indexOf('bindtap="toggleMoreSuggests"') < 0, 'M10c 无 bindtap 冒泡误绑');
  ok(wxml.indexOf('{{moreHint}}') >= 0 && wxml.indexOf('以上是常见示例，找不到可直接在上方输入') >= 0, 'M10d 引导语与「非穷举」底部提示已接线');
  ok(p1.data.moreHint.indexOf('也可直接输入任意名称') >= 0, 'M10e 引导语明确告知可自由输入', p1.data.moreHint);
  ok(/\.more-scroll\s*\{\s*max-height:/.test(wxss), 'M10f 展开面板限高滚动（防双层滚动撑破弹层）');

  // ---------- M11 信息词 cat 显式分类与敏感本地保护（防 guessCategory 漏判/错分） ----------
  const EXPECTED_INFO_CATS = {
    'WiFi 密码': '账号', '常用邮箱': '账号', '宽带账号': '账号', '手机号': '账号', '对公账户': '账号',
    'WiFi 名称': '文件',
    '身份证号': '证件', '社保卡号': '证件', '医保卡号': '证件', '驾驶证号': '证件', '房产证': '证件',
    '护照号': '证件', '出生证明': '证件', '疫苗本': '证件', '营业执照号': '证件', '统一社会信用代码': '证件', '车牌号': '证件',
    '视频会员': '卡券', '电商会员': '卡券', '超市购物卡': '卡券', '公交卡': '卡券', '加油卡': '卡券',
    'ETC 卡': '卡券', '充电卡': '卡券', '健身卡': '卡券', '体检卡': '卡券', '礼品卡': '卡券',
  };
  const p11 = newPage();
  p11.data.formMode = 'info';
  p11.data.all = [];
  p11.refreshSuggests();
  p11.toggleMoreSuggests();
  const allMoreItems = [];
  p11.data.moreGroups.forEach((g) => g.items.forEach((s) => allMoreItems.push(s)));
  ok(allMoreItems.length === 27 && allMoreItems.every((s) => s.cat && home.isInfoCategory(s.cat) && s.cat === EXPECTED_INFO_CATS[s.text]),
    'M11a 27 个信息词全部带合法 cat 且与期望映射完全一致', allMoreItems.filter((s) => s.cat !== EXPECTED_INFO_CATS[s.text]).map((s) => s.text + ':' + s.cat));
  ok(p11.data.moreGroups.length === 4 && !p11.data.moreGroups.some((g) => g.items.some((s) => s.text === 'WiFi 名称' && s.cat === '账号')),
    'M11b WiFi 名称不在敏感账号分类中', p11.data.formMode);

  // 「更多」点 WiFi 密码 → 直接写入账号分类 + isSensitiveCat=true + 无残留 categorySuggestion
  p11.openEditor(); // 默认可能 item，显式设 info 并刷新
  p11.data.formMode = 'info';
  p11.refreshSuggests();
  p11.toggleMoreSuggests();
  const pwdIdx = p11.data.moreGroups[0].items.map((s) => s.text).indexOf('WiFi 密码');
  p11.pickMoreSuggestion(ev(0, pwdIdx));
  ok(p11.data.form.title === 'WiFi 密码' && p11.data.form.category === '账号' && p11.data.isSensitiveCat === true &&
    p11.data.categorySuggestion === '' && p11.data.formMode === 'info' && p11.data.secretShared === false,
    'M11c 点「WiFi 密码」直接应用账号分类并开启敏感保护', { cat: p11.data.form.category, sens: p11.data.isSensitiveCat });

  // 保存落库验证 secretLocal=true（值不上云）；开启共享后 secretLocal=false
  const savedPayloads = [];
  const origCreateStore = home.createStore;
  home.createStore = () => ({
    create: (pl) => { savedPayloads.push(pl); return Promise.resolve({ data: Object.assign({ id: 1001 }, pl), error: null }); },
    update: (id, pl) => Promise.resolve({ data: Object.assign({ id }, pl), error: null }),
  });
  home.setLastType('info');
  const p11s = newPage();
  p11s.openEditor();
  p11s.data.formMode = 'info';
  p11s.refreshSuggests();
  p11s.toggleMoreSuggests();
  const pwdIdx2 = p11s.data.moreGroups[0].items.map((s) => s.text).indexOf('WiFi 密码');
  p11s.pickMoreSuggestion(ev(0, pwdIdx2));
  p11s.onValueInput({ detail: { value: 'my-wifi-pass' } });
  await new Promise((r) => setTimeout(r, 20));
  p11s.submitEditor();
  await new Promise((r) => setTimeout(r, 40));
  ok(savedPayloads.length === 1 && savedPayloads[0].category === '账号' && savedPayloads[0].secretLocal === true,
    'M11d 「WiFi 密码」默认保存 payload.secretLocal=true（密码不随云端行明文上云）', savedPayloads[0] && { c: savedPayloads[0].category, sl: savedPayloads[0].secretLocal });

  // Top5 入口（pickDefaultSuggestion）同样生效，通过构造包含 WiFi 密码的 defaultSuggests 验证
  p11s.openEditor();
  p11s.data.formMode = 'info';
  p11s.data.defaultSuggests = [{ text: 'WiFi 密码', iconView: { type: 'emoji', emoji: '🔑' } }];
  p11s.data.editorOpen = true;
  p11s.pickDefaultSuggestion(ev(undefined, 0));
  ok(p11s.data.form.category === '账号' && p11s.data.isSensitiveCat === true && p11s.data.categorySuggestion === '',
    'M11e Top5 推荐入口 pickDefaultSuggestion 同样直接应用 cat', p11s.data.form.category);

  // WiFi 名称 → 「文件」非敏感；手机号 → 「账号」不产生「数码」推荐、不清空已填值
  home.setLastType('info');
  p11s.openEditor();
  p11s.data.formMode = 'info';
  p11s.refreshSuggests();
  p11s.toggleMoreSuggests();
  let wifiNamePos = null, phonePos = null;
  p11s.data.moreGroups.forEach((g, gi) => g.items.forEach((s, ii) => {
    if (s.text === 'WiFi 名称') wifiNamePos = [gi, ii];
    if (s.text === '手机号') phonePos = [gi, ii];
  }));
  p11s.pickMoreSuggestion(ev(wifiNamePos[0], wifiNamePos[1]));
  ok(p11s.data.form.category === '文件' && p11s.data.isSensitiveCat === false && p11s.data.formMode === 'info' && p11s.data.categorySuggestion === '',
    'M11f 「WiFi 名称」归非敏感「文件」类且不跳模式、不启用 secretLocal', { c: p11s.data.form.category, s: p11s.data.isSensitiveCat, m: p11s.data.formMode });

  p11s.pickMoreSuggestion(ev(phonePos[0], phonePos[1]));
  p11s.onValueInput({ detail: { value: '13800000000' } });
  ok(p11s.data.form.category === '账号' && p11s.data.categorySuggestion === '' && p11s.data.formMode === 'info',
    'M11g 「手机号」直接归账号，不再出现「数码」推荐', { c: p11s.data.form.category, sugg: p11s.data.categorySuggestion });
  p11s.applyCategory('账号', { force: true });
  ok(p11s.data.form.value === '13800000000' && p11s.data.formMode === 'info', 'M11h 「手机号」重复应用分类不清空已填号码、不切物品模式');

  home.createStore = origCreateStore;

  // ---------- M12 物品词显式 cat：直接写分类且不跳信息模式 ----------
  const p12 = newPage();
  p12.data.formMode = 'item';
  p12.data.all = [];
  p12._refreshByMode(); // 确保 categoryOptions 为物品白名单
  p12.toggleMoreSuggests();
  const itemMoreItems = [];
  p12.data.moreGroups.forEach((g) => g.items.forEach((s) => itemMoreItems.push(s)));
  ok(itemMoreItems.length === 45 && itemMoreItems.every((s) => s.cat && p12.data.categoryOptions.indexOf(s.cat) >= 0 && s.cat !== '账号' && s.cat !== '卡券' && s.cat !== '合同' && s.cat !== '健康'),
    'M12a 物品 45 词全部带 cat 且均属于物品模式可见分类 chip（不含信息专属 4 类）',
    itemMoreItems.filter((s) => p12.data.categoryOptions.indexOf(s.cat) < 0).map((s) => s.text + ':' + s.cat));
  const itemCatOf = {};
  itemMoreItems.forEach((s) => { itemCatOf[s.text] = s.cat; });
  ok(itemCatOf['电池'] === '数码' && itemCatOf['手电筒'] === '工具' && itemCatOf['钥匙'] === '工具' &&
    itemCatOf['保温杯'] === '其他' && itemCatOf['奶瓶'] === '儿童' && itemCatOf['雨伞'] === '户外' && itemCatOf['绘本'] === '书籍',
    'M12b 原 guessCategory 为空或跨组的物品词已补齐合理归属', itemCatOf['电池']);

  home.setLastType('item');
  p12.openEditor();
  p12.toggleMoreSuggests();
  // 在物品 moreGroups 找到 身份证 / 羽绒服 / 电池 的位置
  const posOf = (page, name) => { let r = null; page.data.moreGroups.forEach((g, gi) => g.items.forEach((s, ii) => { if (s.text === name) r = [gi, ii]; })); return r; };
  p12.pickMoreSuggestion(ev(...posOf(p12, '羽绒服')));
  ok(p12.data.form.title === '羽绒服' && p12.data.form.category === '衣物' && p12.data.formMode === 'item' &&
    p12.data.categorySuggestion === '' && p12.data.isSensitiveCat === false && p12.data.moreOpen === false,
    'M12c 物品「更多」点羽绒服直接写入衣物分类且保持 item 模式', { c: p12.data.form.category, m: p12.data.formMode });

  p12.pickMoreSuggestion(ev(...posOf(p12, '身份证')));
  ok(p12.data.form.title === '身份证' && p12.data.form.category === '证件' && p12.data.formMode === 'item' &&
    p12.data.categorySuggestion === '' && p12.data.categoryOptions.indexOf('证件') >= 0,
    'M12d 物品「身份证」写入共享「证件」分类且保持物品页签、chip 可见高亮', { c: p12.data.form.category, m: p12.data.formMode });

  // Top5 入口物品词同样直接写分类（构造 defaultSuggests）
  p12.openEditor();
  p12.data.formMode = 'item';
  p12.data.editorOpen = true;
  p12.data.defaultSuggests = [{ text: '电池', iconView: home.iconView('电池', '') }];
  p12.pickDefaultSuggestion(ev(undefined, 0));
  ok(p12.data.form.title === '电池' && p12.data.form.category === '数码' && p12.data.formMode === 'item' && p12.data.categorySuggestion === '',
    'M12e 物品 Top5 点「电池」直接写入数码分类', { c: p12.data.form.category, m: p12.data.formMode });

  // 物品端到端落库 type='item' 且带分类，位置保留
  const itemSaved = [];
  home.createStore = () => ({
    create: (pl) => { itemSaved.push(pl); return Promise.resolve({ data: Object.assign({ id: 2001 }, pl), error: null }); },
  });
  home.setLastType('item');
  const p12s = newPage();
  p12s.openEditor();
  p12s.data.formMode = 'item';
  p12s.refreshSuggests();
  p12s.toggleMoreSuggests();
  p12s.pickMoreSuggestion(ev(...posOf(p12s, '奶瓶')));
  p12s.onField(fieldEv('location', '婴儿房床头柜'));
  await new Promise((r) => setTimeout(r, 20));
  p12s.submitEditor();
  await new Promise((r) => setTimeout(r, 40));
  ok(itemSaved.length === 1 && itemSaved[0].type === 'item' && itemSaved[0].category === '儿童' && itemSaved[0].location === '婴儿房床头柜',
    'M12f 物品点词保存落库 type=item、category=儿童、location 保留', itemSaved[0] && { t: itemSaved[0].type, c: itemSaved[0].category, loc: itemSaved[0].location });
  home.createStore = origCreateStore;

  // ---------- M13 三分组全集 / 信息固定7 chips / 手输推断 / 密码硬兜底 / 联想隔离 / 错配拦截 / 说明文案 ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // M13a 物品 chips 含 13 个固定项（含共享证件/文件/票据），不含信息专属 4 项
  const p13 = newPage();
  p13.data.formMode = 'item'; p13._refreshByMode();
  const itemChips = p13.data.categoryOptions;
  ok(['衣物','药品','工具','书籍','数码','食品','清洁','儿童','户外','证件','文件','票据','其他'].every((c) => itemChips.indexOf(c) >= 0) &&
    ['账号','卡券','合同','健康'].every((c) => itemChips.indexOf(c) < 0),
    'M13a 物品分类 chip 含 13 个固定项（含共享3）且不含信息专属4', itemChips);

  // M13b 信息 chips 固定完整 7 个（即使 vocab 里从未保存过卡券/合同/健康）
  delete mem['jiashi_jiacang_custom_vocab_v1'];
  p13.data.formMode = 'info'; p13._refreshByMode();
  ok(p13.data.categoryOptions.length === 7 && ['证件','账号','票据','文件','卡券','合同','健康'].every((c) => p13.data.categoryOptions.indexOf(c) >= 0),
    'M13b 信息分类 chip 固定完整 7 个（补齐卡券/合同/健康）', p13.data.categoryOptions);

  // M13c 共享分类在信息页签选「票据/文件」保持 info；切回物品时保留共享分类「证件」不被误清
  p13.data.form.category = '证件';
  p13.switchFormMode({ currentTarget: { dataset: { mode: 'item' } } });
  ok(p13.data.formMode === 'item' && p13.data.form.category === '证件', 'M13c 信息→物品手动切换保留共享分类「证件」');
  p13.data.form.category = '卡券';
  p13.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } });
  p13.switchFormMode({ currentTarget: { dataset: { mode: 'item' } } });
  ok(p13.data.formMode === 'item' && p13.data.form.category === '', 'M13d 信息→物品手动切换清空纯信息分类「卡券」');
  p13.data.formMode = 'info'; p13.data.form.category = '';
  p13.applyCategory('文件', { force: true });
  ok(p13.data.formMode === 'info' && p13.data.form.category === '文件', 'M13e 信息页签点共享分类「文件」保持 info');

  // M13f 物品手输原空值词推断 + CATEGORY_RULES 关键词扩展
  ok(home.guessCategory('五号电池') === '数码' && home.guessCategory('车钥匙') === '工具' &&
    home.guessCategory('手电筒') === '工具' && home.guessCategory('婴儿奶瓶') === '儿童',
    'M13f 物品 CATEGORY_RULES 补词生效（五号电池→数码、车钥匙→工具、奶瓶→儿童）');

  // M13g 信息模式手输标题推断走信息规则（不弹「点此采用」乱推荐数码/证件）
  const p13i = newPage();
  p13i.data.formMode = 'info'; p13i.data.form.category = '';
  p13i.onField(fieldEv('title', 'WiFi 密码'));
  await sleep(180);
  ok(p13i.data.categorySuggestion === '账号' && p13i.data.isSensitiveCat === true, 'M13g 手输「WiFi 密码」推荐账号分类且即时显示共享开关', p13i.data.categorySuggestion);
  p13i.applyCategorySuggestion();
  ok(p13i.data.form.category === '账号' && p13i.data.formMode === 'info' && p13i.data.categorySuggestion === '', 'M13h 采用推荐后写入账号、保持 info、清推荐条');
  p13i.onField(fieldEv('title', '房屋租赁合同'));
  await sleep(180);
  ok(p13i.data.categorySuggestion === '合同', 'M13i 手输「房屋租赁合同」推「合同」而非物品规则的「证件」', p13i.data.categorySuggestion);
  p13i.onField(fieldEv('title', '超市发票'));
  await sleep(180);
  ok(p13i.data.categorySuggestion === '票据', 'M13j 手输「超市发票」推「票据」而非物品规则的「文件」', p13i.data.categorySuggestion);

  // M13k 密码标题硬兜底：不选分类直接保存 → secretLocal=true 且界面有共享开关；勾选共享后才上云
  const secSaved = [];
  home.createStore = () => ({ create: (pl) => { secSaved.push(pl); return Promise.resolve({ data: Object.assign({ id: 9001 }, pl), error: null }); } });
  home.setLastType('info');
  const pSec = newPage(); pSec.openEditor();
  pSec.onField(fieldEv('title', '门禁密码'));
  await sleep(180);
  pSec.onValueInput({ detail: { value: 'door8899' } });
  pSec.submitEditor();
  await sleep(30);
  ok(secSaved.length === 1 && secSaved[0].secretLocal === true && secSaved[0].type === 'info' && secSaved[0].value === 'door8899',
    'M13k 手输密码未选分类直接保存：payload secretLocal=true（底层云端置空、写本机 secret）', secSaved[0] && { s: secSaved[0].secretLocal });

  home.setLastType('info');
  const pSec2 = newPage(); pSec2.openEditor();
  pSec2.onField(fieldEv('title', '门禁密码'));
  await sleep(180);
  pSec2.onValueInput({ detail: { value: 'door8899' } });
  pSec2.toggleSecretShared(); // 显式开启共享给家人
  pSec2.submitEditor();
  await sleep(30);
  ok(secSaved.length === 2 && secSaved[1].secretLocal === false && secSaved[1].category === '', 'M13l 用户显式勾选「共享给家人」后允许 value 上云');

  // M13m 联想按模式隔离 + 跨类型 history 防御不污染位置/模式
  home.setLastType('info');
  const pL = newPage(); pL.openEditor();
  pL.data.all = [
    { id: 11, title: '身份证', type: 'item', category: '证件', location: '玄关抽屉', space: '玄关' },
    { id: 12, title: '身份证号', type: 'info', category: '证件', value: '110101', location: '', space: '' },
  ];
  pL.onField(fieldEv('title', '身份证'));
  await sleep(180);
  ok(pL.data.titleSuggestions.length > 0 && pL.data.titleSuggestions.every((s) => !s.item || s.item.type === 'info'),
    'M13m 信息页签输入「身份证」联想只出信息记录/信息词，不混物品「身份证」', pL.data.titleSuggestions.map((s) => s.text));
  const sugIdx = pL.data.titleSuggestions.findIndex((s) => s.text === '身份证号');
  if (sugIdx >= 0) pL.pickTitleSuggestion(ev(undefined, sugIdx));
  ok(pL.data.formMode === 'info' && pL.data.form.title === '身份证号' && pL.data.form.location === '' && pL.data.form.category === '证件',
    'M13n 信息页签点历史联想「身份证号」保持 info、预填分类且不串位置', { m: pL.data.formMode, l: pL.data.form.location, c: pL.data.form.category });

  // 防御性：即使跨类型 history 被塞入 titleSuggestions，点击也不带物品位置、不切模式
  pL.data.titleSuggestions = [{ text: '身份证', source: 'history', item: { id: 11, type: 'item', title: '身份证', category: '衣物', location: '玄关抽屉' } }];
  pL.pickTitleSuggestion(ev(undefined, 0));
  ok(pL.data.formMode === 'info' && pL.data.form.location === '', 'M13o 跨类型历史联想防御：不带入物品位置、不跳物品模式');

  // M13p 手输分类跨模板脏组合拦截（item+账号、info+衣物 不落库）
  const blockSaved = [];
  home.createStore = () => ({ create: (pl) => { blockSaved.push(pl); return Promise.resolve({ data: pl, error: null }); } });
  const pB1 = newPage(); pB1.data.formMode = 'item'; pB1.data.form.title = '测试物'; pB1.data.form.location = '抽屉';
  pB1.onField(fieldEv('category', '账号'));
  pB1.submitEditor(); await sleep(20);
  const pB2 = newPage(); pB2.data.formMode = 'info'; pB2.data.form.title = '测试信息';
  pB2.onField(fieldEv('category', '衣物'));
  pB2.submitEditor(); await sleep(20);
  ok(blockSaved.length === 0, 'M13p 手输跨模式预设分类被 submitEditor 拦截（不落畸形数据）', blockSaved);
  home.createStore = origCreateStore;

  // M13q-r 说明文案默认单行 + 点击展开/收起 + 状态复位
  const wxmlText = fs.readFileSync('pages/jiacang/jiacang.wxml', 'utf8');
  const styleText = fs.readFileSync('pages/jiacang/jiacang.wxss', 'utf8');
  ok(wxmlText.indexOf('记录物品存放位置，可点推荐词或自由输入') >= 0 &&
    wxmlText.indexOf('记录证件、账号等信息 · 不记支付/银行卡密码') >= 0 &&
    wxmlText.indexOf('catchtap="toggleModeHint"') >= 0 &&
    styleText.indexOf('white-space: nowrap') >= 0,
    'M13q 物品/信息说明文案默认单行精简且带 nowrap 防折行');
  const pH = newPage();
  ok(pH.data.modeHintOpen === false, 'M13r0 说明默认收起（单行）');
  pH.toggleModeHint();
  ok(pH.data.modeHintOpen === true, 'M13r1 点击「详情」展开完整说明');
  pH.data.editorOpen = true;
  pH.closeEditor();
  ok(pH.data.modeHintOpen === false, 'M13r2 关闭弹层收回说明为单行');
  pH.toggleModeHint();
  pH.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } });
  ok(pH.data.formMode === 'info' && pH.data.modeHintOpen === false, 'M13r3 切换物品/信息页签收回说明为单行');

  // M14 标题清空同步清空分类（物品/信息、立即生效且防抖后不回填）
  home.setLastType('item');
  const pC1 = newPage();
  pC1.openEditor();
  pC1.refreshSuggests();
  pC1.toggleMoreSuggests();
  pC1.pickMoreSuggestion(ev(0, 5)); // 羽绒服 → 衣物
  pC1.onField(fieldEv('location', '玄关第二层'));
  ok(pC1.data.form.category === '衣物', 'M14a 前置：点「羽绒服」已写入衣物分类', pC1.data.form.category);
  pC1.onField(fieldEv('title', ''));
  ok(pC1.data.form.title === '' && pC1.data.form.category === '' && pC1.data.categorySuggestion === '' &&
    pC1.data.form.location === '玄关第二层',
    'M14b 清空物品名称立即清空分类与推荐分类，且不误清已填位置', { c: pC1.data.form.category, l: pC1.data.form.location });
  await new Promise((r) => setTimeout(r, 220));
  ok(pC1.data.form.category === '' && pC1.data.categorySuggestion === '' && pC1.data.defaultSuggests.length === 5,
    'M14c 150ms 防抖回调后分类仍为空且 Top5 正常恢复');

  home.setLastType('info');
  const pC2 = newPage();
  pC2.openEditor();
  pC2.refreshSuggests();
  pC2.toggleMoreSuggests();
  let wifiPos = null;
  pC2.data.moreGroups.forEach((g, gi) => g.items.forEach((s, ii) => { if (s.text === 'WiFi 密码') wifiPos = [gi, ii]; }));
  pC2.pickMoreSuggestion(ev(wifiPos[0], wifiPos[1]));
  ok(pC2.data.form.category === '账号' && pC2.data.isSensitiveCat === true, 'M14d 前置：信息「WiFi 密码」分类为账号且敏感标记开启');
  pC2.onField(fieldEv('title', '   '));
  ok(pC2.data.form.category === '' && pC2.data.isSensitiveCat === false, 'M14e 纯空格清空同样视为清空分类并重置敏感开关');

  const pC3 = newPage();
  pC3.applyCategory('工具', { force: true });
  pC3.onField(fieldEv('title', '螺丝'));
  ok(pC3.data.form.category === '工具', 'M14f 标题未清空（仅删部分字）时保留当前分类不误清');

  // ==================== M15 分类派生统一与本地私密保护锁 ====================
  const origStoreFactory = home.createStore;
  const cloudRows = [];
  function applyRow(row, p) {
    row.title = p.title; row.category = p.category; row.type = p.type;
    row.value = p.type === 'info' ? (p.secretLocal ? '' : home._norm(p.value)) : '';
    home.setSecretValue(row.id, p.type === 'info' && p.secretLocal ? home._norm(p.value) : '');
  }
  home.createStore = () => ({
    create: (p) => { const row = { id: 900 + cloudRows.length }; applyRow(row, p); cloudRows.push(row); return Promise.resolve({ data: row, error: null }); },
    update: (id, p) => { const row = cloudRows.find((r) => r.id === id); if (row) applyRow(row, p); return Promise.resolve({ data: row || null, error: row ? null : { message: 'nf' } }); },
  });

  // N1：编辑本机 secret 值记录，改分类+改标题去掉密码字样，未显式共享前绝不上云；显式勾选共享后正常上云
  cloudRows.push({ id: 900, title: 'WiFi 密码', category: '账号', type: 'info', value: '' });
  home.setSecretValue(900, 'LocalOnly-Pass-888');
  const pN = newPage();
  pN.data.all = [{ id: 900, title: 'WiFi 密码', category: '账号', type: 'info', location: '', space: '其他', value: '', visibility: 'only_me', expireAt: '' }];
  pN.openEdit({ currentTarget: { dataset: { id: 900 } } });
  ok(pN.data.localSecretLock === true && pN.data.isSensitiveCat === true && pN.data.secretShared === false && pN.data.form.value === 'LocalOnly-Pass-888',
    'M15a1 编辑本地 secret 值自动上保护锁且共享开关可见未勾', { lock: pN.data.localSecretLock, sens: pN.data.isSensitiveCat });
  pN.applyCategory('票据', { force: true });
  pN.onField(fieldEv('title', '路由器编号'));
  ok(pN.data.form.category === '票据' && pN.data.localSecretLock === true && pN.data.isSensitiveCat === true && pN.data.secretShared === false,
    'M15a2 改非敏感分类且删掉标题密码字样后保护锁仍生效、开关不隐藏');
  pN.submitEditor();
  await sleep(30);
  ok(cloudRows[0].value === '' && home.getSecretValue(900) === 'LocalOnly-Pass-888' && cloudRows[0].category === '票据' && cloudRows[0].title === '路由器编号',
    'M15a3 保存后云端 value 仍为空、本机 secret 原值未丢且分类标题已更新', cloudRows[0]);
  pN.openEdit({ currentTarget: { dataset: { id: 900 } } });
  pN.toggleSecretShared();
  ok(pN.data.secretShared === true && pN.data.localSecretLock === false, 'M15a4 用户显式勾选共享后保护锁解除');
  pN.submitEditor();
  await sleep(30);
  ok(cloudRows[0].value === 'LocalOnly-Pass-888' && home.getSecretValue(900) === '',
    'M15a5 显式共享保存后值上云且本机残留 secret 已清理', cloudRows[0]);
  home.createStore = origStoreFactory;

  // #1 不变量：开关隐藏时 secretShared 强制为 false（点分类与手输分类两路）
  home.setLastType('info');
  const pB = newPage(); pB.openEditor();
  pB.applyCategory('账号', { force: true });
  pB.toggleSecretShared();
  pB.applyCategory('卡券', { force: true });
  ok(pB.data.isSensitiveCat === false && pB.data.secretShared === false,
    'M15b1 勾选共享后改选非敏感分类「卡券」开关隐藏且 secretShared 同步清零');
  pB.applyCategory('账号', { force: true });
  pB.toggleSecretShared();
  pB.onField(fieldEv('title', '普通便签'));
  pB.onField(fieldEv('category', '票据'));
  ok(pB.data.isSensitiveCat === false && pB.data.secretShared === false,
    'M15b2 勾选共享后手输改成非敏感分类开关隐藏且 secretShared 清零');

  // #2 手输分类清空/带空格与 openEdit 老密码标题
  const pC = newPage(); pC.openEditor();
  pC.onField(fieldEv('title', 'WiFi 密码'));
  pC.onField(fieldEv('category', ''));
  ok(pC.data.form.category === '' && pC.data.isSensitiveCat === true, 'M15c1 密码标题下手输清空分类仍保留共享开关可见');
  pC.onField(fieldEv('category', ' 证件 '));
  ok(pC.data.valuePlaceholder.indexOf('110101') >= 0, 'M15c2 手输分类带首尾空格时占位按归一化分类匹配');
  const pC4 = newPage();
  pC4.data.all = [{ id: 77, title: '门禁密码', category: '', type: 'info', location: '', space: '其他', value: 'cloudVal123', visibility: 'only_me', expireAt: '' }];
  pC4.openEdit({ currentTarget: { dataset: { id: 77 } } });
  ok(pC4.data.isSensitiveCat === true, 'M15c3 openEdit 无分类但标题含密码的历史云端记录同样显示共享开关');

  // 值清空时保护锁自然释放
  pC.onValueInput({ detail: { value: 'tempSecret' } });
  ok(pC.data.localSecretLock === true, 'M15c4 密码标题下输入非空内容值后进入本地保护锁状态');
  pC.applyCategory('票据', { force: true });
  pC.onValueInput({ detail: { value: '' } });
  ok(pC.data.localSecretLock === false, 'M15c5 内容值被主动清空后本地保护锁释放');

  // #3 closeEditor / openEdit 清 categorySuggestion + 150ms 过期回调拦截
  const pD = newPage(); pD.openEditor();
  pD.data.categorySuggestion = '衣物';
  pD.closeEditor();
  ok(pD.data.categorySuggestion === '', 'M15d1 closeEditor 清空 categorySuggestion');
  pD.data.categorySuggestion = '数码';
  pD.data.all = [{ id: 78, title: '扳手', category: '工具', type: 'item', location: '工具箱', space: '其他', value: '', visibility: 'only_me' }];
  pD.openEdit({ currentTarget: { dataset: { id: 78 } } });
  ok(pD.data.categorySuggestion === '', 'M15d2 openEdit 清空上次残留 categorySuggestion');
  pD.openEditor();
  pD.onField(fieldEv('title', '羽绒'));
  pD.data.form.title = '外部已改写标题'; // 模拟 150ms 内标题被其他入口改写
  await sleep(220);
  ok(pD.data.categorySuggestion === '', 'M15d3 150ms 防抖回调发现标题已变时丢弃过期 categorySuggestion', pD.data.categorySuggestion);

  // #4 切页签清分类时同步刷新 valuePlaceholder
  home.setLastType('info');
  const pE = newPage(); pE.openEditor();
  pE.applyCategory('账号', { force: true });
  pE.switchFormMode({ currentTarget: { dataset: { mode: 'item' } } });
  pE.switchFormMode({ currentTarget: { dataset: { mode: 'info' } } });
  ok(pE.data.form.category === '' && pE.data.valuePlaceholder === '如：保单号 / 车牌号 / 证件号',
    'M15e 账号切物品清分类再切回信息后占位重置为默认通用文案', pE.data.valuePlaceholder);

  // #5 联想历史无分类：保留已选分类 + 刷新旧推荐横条
  const pF = newPage(); pF.openEditor();
  pF.applyCategory('工具', { force: true });
  pF.data.categorySuggestion = '数码';
  pF.data.titleSuggestions = [{ text: '旧杂物', source: 'history', item: { id: 61, type: 'item', title: '旧杂物', category: '', location: '杂物间柜' } }];
  pF.pickTitleSuggestion({ currentTarget: { dataset: { index: 0 } } });
  ok(pF.data.form.title === '旧杂物' && pF.data.form.category === '工具' && pF.data.categorySuggestion === '' && pF.data.form.location === '杂物间柜',
    'M15f 历史联想无分类时保留当前已选分类并清掉旧推荐横条', { c: pF.data.form.category, s: pF.data.categorySuggestion });

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('EXCEPTION', e); process.exit(1); });
