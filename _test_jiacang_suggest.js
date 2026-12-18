// 家藏录入推荐定向测试：词库联想 / 旧位置排除 / 可见性锁定 / 词表持久化 / 前缀归并
const path = require('path');
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};

const calls = [];
const user = { id: 'u1', name: '爸爸' };
const tableData = {
  home_items: [
    { id: 1, owner_id: 'u1', title: '手套', location: '玄关柜第二层', space: '玄关', category: '衣物', note: '', visibility: 'only_me', family_id: null, verified_at: null, created_at: '', updated_at: '' },
    { id: 2, owner_id: 'u1', title: '围巾', location: '衣柜上层', space: '卧室', category: '衣物', note: '', visibility: 'core_family', family_id: 42, verified_at: null, created_at: '', updated_at: '' },
    { id: 3, owner_id: 'u2', title: '证件照', location: '书房抽屉', space: '书房', category: '证件', note: '', visibility: 'core_family', family_id: 42, verified_at: null, created_at: '', updated_at: '' },
  ],
  home_item_history: [],
};
let failTable = null;

function chain(table) {
  const q = {
    _where: {}, _order: null,
    select() { calls.push(table + '.select'); return q; },
    eq(k, v) { calls.push(table + '.eq:' + k); q._where[k] = v; return q; },
    order() { calls.push(table + '.order'); return q; },
    insert(rows) {
      calls.push(table + '.insert');
      const arr = Array.isArray(rows) ? rows : [rows];
      const made = arr.map((r, i) => Object.assign({ id: Date.now() + i, owner_id: user.id }, r));
      tableData[table] = tableData[table].concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) { calls.push(table + '.update'); q._updateRow = row; return q; },
    delete() { calls.push(table + '.delete'); q._deleteMode = true; return q; },
    then(onOk, onFail) { return q._final().then(onOk, onFail); },
    _final() {
      if (q._deleteMode) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'fail' } });
        const removed = [];
        tableData[table] = tableData[table].filter((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (hit) removed.push(r); return !hit;
        });
        return Promise.resolve({ data: removed, error: null });
      }
      if (q._updateRow !== undefined) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'fail' } });
        const affected = [];
        tableData[table] = tableData[table].map((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (!hit) return r;
          const nr = Object.assign({}, r, q._updateRow); affected.push(nr); return nr;
        });
        return Promise.resolve({ data: affected, error: null });
      }
      let rows = tableData[table].slice();
      Object.keys(q._where).forEach((k) => { rows = rows.filter((r) => String(r[k]) === String(q._where[k])); });
      return Promise.resolve({ data: rows, error: null });
    },
  };
  return q;
}

const cloudPath = require.resolve('./utils/cloud');
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true,
  exports: {
    cloud: {
      auth: { getSession: () => Promise.resolve({ data: { user }, error: null }) },
      database: { from: (t) => chain(t) },
    },
  },
};

const home = require('./utils/home-store');
const store = home.createStore();
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' | ' + JSON.stringify(extra) : '')); }
}

(async function () {
  const items = (await store.list()).data;
  // 1 词库联想
  let sug = home.suggestTitles('手', items, 5);
  ok('词库联想命中手套', sug.some((x) => x.text === '手套'), sug.map((x) => x.text));
  ok('联想上限5条', sug.length <= 5, sug.length);
  // 2 历史带出
  const hit = home.suggestTitles('手套', items, 5).find((x) => x.source === 'history');
  ok('历史联想带 item 引用', !!(hit && hit.item && hit.item.location === '玄关柜第二层'), hit);
  // 3 旧位置排除：联想只读当前 location 数组
  ok('联想不读旧位置索引', home.suggestLocations('阳台', items, 5).length === 0, '阳台为旧位置');
  ok('当前位置可联想', home.suggestLocations('玄关', items, 5).some((x) => x.text === '玄关柜第二层'));
  // 4 同名检测
  const same = home.findSameTitle('手套', items);
  ok('同名命中自己可编辑', !!same && same.canEdit === true && same.id === 1, same);
  const other = home.findSameTitle('证件照', items);
  ok('他人同名不可编辑', !!other && other.canEdit === false, other);
  ok('非同名返回null', home.findSameTitle('不存在的东西', items) === null);
  // 5 可见性锁定更新
  const before = tableData.home_items.find((x) => x.id === 2);
  ok('更新前为core_family', before.visibility === 'core_family', before.visibility);
  const locked = await store.updateLocked(2, { title: '围巾', location: '衣柜第二层', visibility: 'only_me' });
  ok('锁定更新成功', !locked.error, locked.error);
  const after = tableData.home_items.find((x) => x.id === 2);
  ok('可见性未被降级', after.visibility === 'core_family', after.visibility);
  ok('family_id 未被改写', after.family_id === 42, after.family_id);
  ok('位置已更新', after.location === '衣柜第二层', after.location);
  // 6 自定义词表
  const r1 = home.addCustomVocab('space', '杂物间');
  ok('自定义空间写入', r1.data.includes('杂物间') && r1.error === null, r1);
  const r2 = home.addCustomVocab('space', '杂物间');
  ok('重复添加幂等', r2.exists === true, r2);
  ok('词表不含条目内容', !JSON.stringify(mem['jiashi_jiacang_custom_vocab_v1']).includes('手套'), mem['jiashi_jiacang_custom_vocab_v1']);
  ok('录入与整理共用词表', home.allSpaces().includes('杂物间') && home.allSpaces().includes('玄关'));
  // 7 前缀归并
  home.addCustomVocab('space', '客厅柜子');
  const active = '客厅';
  const hitPrefix = home.allSpaces().filter((x) => x === active || x.indexOf(active) === 0);
  ok('前缀归并命中客厅柜子', hitPrefix.includes('客厅柜子'), hitPrefix);
  // 8 推断
  ok('分类推断手套→衣物', home.guessCategory('冬季手套') === '衣物', home.guessCategory('冬季手套'));
  ok('分类推断证件照→证件', home.guessCategory('证件照') === '证件', home.guessCategory('证件照'));
  ok('空间推断含玄关', home.guessSpace('玄关柜第二层') === '玄关', home.guessSpace('玄关柜第二层'));
  ok('无法推断返回空', home.guessSpace('某个地方') === '', home.guessSpace('某个地方'));
  // 9 savedName 与截断一致性（修复「存截断名、选全名」分裂）
  const long = home.addCustomVocab('space', '一二三四五六七八九十甲乙丙');
  ok('savedName 截断为12字', long.savedName === '一二三四五六七八九十甲乙' && long.data.includes(long.savedName), long.savedName);
  ok('词表存截断名而非全名',
    mem['jiashi_jiacang_custom_vocab_v1'].spaces.includes('一二三四五六七八九十甲乙')
    && !mem['jiashi_jiacang_custom_vocab_v1'].spaces.includes('一二三四五六七八九十甲乙丙'),
    mem['jiashi_jiacang_custom_vocab_v1'].spaces);
  // 10 词表 ∪ 条目实际空间（兜底淘汰与换设备词表丢失）
  const merged = home.withUsedSpaces(home.allSpaces(), items);
  ok('合并保留内置与词表空间', merged.includes('玄关') && merged.includes('杂物间'), merged);
  ok('合并兜底词表外的实际空间', merged.includes('书房'), merged);
  ok('合并不产生重复项', new Set(merged).size === merged.length, merged);
  // 11 词表 30 上限淘汰后，被条目使用的空间仍出现在合并列表
  for (let i = 0; i < 32; i++) home.addCustomVocab('space', '淘汰测试' + i);
  const afterTrim = home.withUsedSpaces(home.allSpaces(), items);
  ok('淘汰后被使用空间仍可用', afterTrim.includes('玄关') && afterTrim.includes('书房') && afterTrim.includes('卧室'), afterTrim.length);

  // ---------- T1~T10 图标与智能推荐 ----------
  // T1 最长词优先
  ok('T1 证件照命中📇而非💳', home.iconFor('证件照') === '📇', home.iconFor('证件照'));
  ok('T1 手电筒命中🔦', home.iconFor('手电筒') === '🔦', home.iconFor('手电筒'));
  ok('T1 手套命中🧤（冬季手套同理）', home.iconFor('冬季手套') === '🧤', home.iconFor('冬季手套'));
  // T2 三级兜底
  ok('T2 分类兜底', home.iconFor('未知东西', '衣物') === '👕', home.iconFor('未知东西', '衣物'));
  ok('T2 默认📦', home.iconFor('未知东西') === '📦', home.iconFor('未知东西'));
  // T3 emoji 白名单（防未来误加高版本 emoji）
  let badIcon = '';
  home._iconRules.forEach(function (r) { if (home._iconWhitelist.indexOf(r[1]) < 0) badIcon = r[1]; });
  Object.keys(home._iconByCategory).forEach(function (k) { if (home._iconWhitelist.indexOf(home._iconByCategory[k]) < 0) badIcon = home._iconByCategory[k]; });
  if (home._iconWhitelist.indexOf('📦') < 0) badIcon = '📦';
  ok('T3 图标全部在白名单内', badIcon === '', badIcon);
  // T4 季节加权
  const decRec = home.suggestDefaultTitles([], { month: 12 });
  ok('T4 12月冬季词进前5', decRec.some(function (r) { return home._seasonWords.winter.indexOf(r.text) >= 0; }), decRec.map(function (r) { return r.text; }));
  const julRec = home.suggestDefaultTitles([], { month: 7 });
  ok('T4 7月无冬季词', !julRec.some(function (r) { return home._seasonWords.winter.indexOf(r.text) >= 0; }), julRec.map(function (r) { return r.text; }));
  // T5 30 天内已录的同名条目不推（R1）
  const rec5 = home.suggestDefaultTitles([{ title: '手套', updatedAt: new Date().toISOString(), canEdit: true }], { month: 12 });
  ok('T5 近期已录「手套」不推', !rec5.some(function (r) { return r.text === '手套'; }), rec5.map(function (r) { return r.text; }));
  // T6 历史加权 + owner 优先（同族两词、同为旧记录、都吃季节+族内分，仅 owner 加权不同）
  const rec6 = home.suggestDefaultTitles([
    { title: '口罩', updatedAt: '2026-01-01T00:00:00Z', canEdit: true },
    { title: '帽子', updatedAt: '2026-01-01T00:00:00Z', canEdit: false },
  ], { month: 12 });
  ok('T6 自己录的排在家人共享之前', rec6[0].text === '口罩' && rec6[1].text === '帽子', rec6.map(function (r) { return r.text + ':' + r.score; }));
  // T7 族内补全：已录身份证 → 户口本进前5
  const rec7 = home.suggestDefaultTitles([{ title: '身份证', updatedAt: '2026-01-01T00:00:00Z', canEdit: true }], { month: 12 });
  ok('T7 户口本进入前5', rec7.some(function (r) { return r.text === '户口本'; }), rec7.map(function (r) { return r.text; }));
  // T8 members 降级：空数组不报错、仍有推荐
  const rec8 = home.suggestDefaultTitles([], { month: 12, members: [] });
  ok('T8 members=[] 正常返回', Array.isArray(rec8) && rec8.length > 0, rec8.length);
  // T9 冷启动：无历史无成员也有 5 条
  const rec9 = home.suggestDefaultTitles([], { month: 12, members: [] });
  ok('T9 冷启动返回5条且首条为冬季词', rec9.length === 5 && home._seasonWords.winter.indexOf(rec9[0].text) >= 0, rec9.map(function (r) { return r.text; }));
  // T10 上限与去重
  const rec10 = home.suggestDefaultTitles([], { month: 12 });
  ok('T10 ≤5 条且无重复', rec10.length <= 5 && new Set(rec10.map(function (r) { return r.text; })).size === rec10.length, rec10.length);

  // ---------- T11~T13 最近使用优先（需求 #15） ----------
  const ord1 = home.orderByRecent(['玄关', '客厅', '卧室', '书房'], ['卧室', '书房']);
  ok('T11 最近使用置前且保持 MRU 顺序', JSON.stringify(ord1) === JSON.stringify(['卧室', '书房', '玄关', '客厅']), ord1);
  const ord2 = home.orderByRecent(['玄关', '客厅'], ['杂物间']);
  ok('T12 词表外的 recent 不产生幽灵项', JSON.stringify(ord2) === JSON.stringify(['玄关', '客厅']), ord2);
  const t1 = home.touchRecentTags('储物间', '工具');
  ok('T13 touch 写入 MRU 置顶', t1.spaces[0] === '储物间' && t1.categories[0] === '工具', t1);
  const t2 = home.touchRecentTags('储物间', '药品');
  ok('T13 重复使用去重并保持置顶', t2.spaces[0] === '储物间' && t2.spaces.filter(function (x) { return x === '储物间'; }).length === 1 && t2.categories[0] === '药品' && t2.categories.indexOf('工具') > 0, t2);
  ok('T13 readRecentTags 持久化一致', home.readRecentTags().spaces[0] === '储物间', home.readRecentTags());

  // ---------- T14~T19 图标补全与首字兜底（v1.1） ----------
  // T14 分类兜底全覆盖（其他类走首字色块，不强制 emoji）
  const noCatIcon = home.CATEGORY_PRESETS.filter(function (c) { return c !== '其他' && home.iconFor('', c) === '📦'; });
  ok('T14 14 类内置分类除「其他」外全部有图标', noCatIcon.length === 0, noCatIcon);
  ok('T14 账号/票据分类命中', home.iconFor('', '账号') === '🔐' && home.iconFor('', '票据') === '🧾', home.iconFor('', '账号') + '/' + home.iconFor('', '票据'));

  // T15 内置推荐词 100% 有图标（回归奶粉/尿不湿）
  const noPresetIcon = home.TITLE_PRESETS.filter(function (t) { return home.iconFor(t) === '📦'; });
  ok('T15 42 个内置词全部命中图标', noPresetIcon.length === 0, noPresetIcon);
  ok('T15 奶粉/尿不湿有图标', home.iconFor('奶粉') === '🍼' && home.iconFor('尿不湿') === '👶', home.iconFor('奶粉') + '/' + home.iconFor('尿不湿'));

  // T16 同义词走原词表路径（共享 emoji）+ 最长词优先不被破坏
  ok('T16 发票→🧾 棉袄→🧥 充电线→🔌', home.iconFor('发票') === '🧾' && home.iconFor('棉袄') === '🧥' && home.iconFor('充电线') === '🔌', home.iconFor('发票') + '/' + home.iconFor('棉袄') + '/' + home.iconFor('充电线'));
  ok('T16 证件照仍命中📇（最长词优先未被同义词破坏）', home.iconFor('证件照') === '📇', home.iconFor('证件照'));

  // T17 首字兜底 + hash 取完整标题（同首字不同色）
  const iv1 = home.iconView('艾灸盒');
  ok('T17 未命中词返回 initial 首字色块', iv1.type === 'initial' && iv1.char === '艾' && /^#[0-9a-f]{6}$/i.test(iv1.bg), JSON.stringify(iv1));
  ok('T17 同首字不同标题颜色不同（hash 取完整标题）', home.iconView('发票').bg !== home.iconView('发夹').bg, home.iconView('发票').bg + '/' + home.iconView('发夹').bg);
  const iv2 = home.iconView('发票');
  ok('T17 同一标题两次调用颜色一致', iv2.bg === home.iconView('发票').bg && iv2.fg === home.iconView('发票').fg, iv2.bg);
  const colorSet = {};
  for (let i = 0; i < 60; i++) colorSet[home.iconView('未知物品' + i).bg] = 1;
  ok('T17 颜色分布覆盖多色', Object.keys(colorSet).length >= 4, Object.keys(colorSet).length);
  ok('T17 命中词返回 emoji', home.iconView('手套').type === 'emoji' && home.iconView('手套').emoji === '🧤', JSON.stringify(home.iconView('手套')));

  // T18 白名单守卫真实生效（非自证式）+ 违规字符已替换
  const allowed = home._iconAllowed;
  const badEmoji = home._iconRules.filter(function (r) { return allowed.indexOf(r[1]) < 0; })
    .concat(Object.keys(home._iconByCategory).map(function (k) { return home._iconByCategory[k]; }).filter(function (e) { return allowed.indexOf(e) < 0; }));
  ok('T18 所有图标 emoji 均在硬编码 EMOJI_ALLOWED 内', badEmoji.length === 0, badEmoji);
  ok('T18 既有违规字符已替换（🩺🩹 不在规则中）', !home._iconRules.some(function (r) { return ['🩺', '🩹'].indexOf(r[1]) >= 0; }), '');
  const HIGH = [[0x1F90C,0x1F90F],[0x1F971,0x1F972],[0x1F978,0x1F97A],[0x1F9A2,0x1F9A9],[0x1F9B5,0x1F9BD],[0x1F9CB,0x1F9CB],[0x1F9D4,0x1F9D5],[0x1FA70,0x1FAFF]];
  const highRisk = allowed.filter(function (e) { const cp = e.codePointAt(0); return HIGH.some(function (r) { return cp >= r[0] && cp <= r[1]; }); });
  ok('T18 白名单无 Emoji 12.0+ 高危字符', highRisk.length === 0, highRisk);

  // T19 退化路径
  ok('T19 空标题+空分类不崩返回「物」字色块', home.iconView('', '').char === '物' && home.iconView('', '').type === 'initial', JSON.stringify(home.iconView('', '')));
  ok('T19 空标题+未知分类退化到分类首字', home.iconView('', '古董珍藏').char === '古', home.iconView('', '古董珍藏').char);
  ok('T19 多词无命中标题取首字', home.iconView('奇怪 物件 收纳').char === '奇', home.iconView('奇怪 物件 收纳').char);

  // ---------- T20 空间图标专属映射（2026-12-18） ----------
  const spaceMap = home._spaceIconMap;
  ok('T20 9 个内置空间各有专属 emoji', home.SPACES.every(function (s) {
    const v = home.spaceIconView(s);
    return v.type === 'emoji' && v.emoji && Object.values(spaceMap).indexOf(v.emoji) >= 0;
  }), home.SPACES.map(function (s) { return s + home.spaceIconView(s).emoji; }).join(' '));
  ok('T20 9 个空间图标互不相同', new Set(home.SPACES.map(function (s) { return home.spaceIconView(s).emoji; })).size === 9, home.SPACES.length);
  ok('T20 用户点选定稿 4 个映射', home.spaceIconView('书房').emoji === '📖' && home.spaceIconView('厨房').emoji === '🍽️' && home.spaceIconView('卫生间').emoji === '🛁' && home.spaceIconView('阳台').emoji === '🌇', home.SPACES.map(function (s) { return s + home.spaceIconView(s).emoji; }).join(' '));
  ok('T20 文本默认 emoji 均带 VS16（彩色渲染）', home.spaceIconView('玄关').emoji === '🚪️' && home.spaceIconView('客厅').emoji === '🛋️' && home.spaceIconView('卧室').emoji === '🛏️' && home.spaceIconView('储物间').emoji === '🗄️' && home.spaceIconView('其他').emoji === '🗂️', home.SPACES.map(function (s) { return s + home.spaceIconView(s).emoji; }).join(' '));
  ok('T20 其他=分类夹🗂️（替代定位针）', home.spaceIconView('其他').emoji === '🗂️', home.spaceIconView('其他').emoji);
  ok('T20 自定义空间含关键词命中对应图标', home.spaceIconView('大厨房').emoji === spaceMap['厨房'] && home.spaceIconView('主卧室').emoji === spaceMap['卧室'], home.spaceIconView('大厨房').emoji);
  ok('T20 自定义空间无命中走首字色块', home.spaceIconView('杂物间').type === 'initial' && home.spaceIconView('杂物间').char === '杂', JSON.stringify(home.spaceIconView('杂物间')));
  ok('T20 空间图标全部在白名单内', Object.values(spaceMap).every(function (e) { return home._iconAllowed.indexOf(e) >= 0; }), Object.values(spaceMap).filter(function (e) { return home._iconAllowed.indexOf(e) < 0; }));
  ok('T20 分类 iconView 返回对象（弃用字符串🏷️）', home.iconView('', '未知分类').type === 'initial' && home.iconView('', '账号').type === 'emoji', JSON.stringify(home.iconView('', '未知分类')));
  ok('T20 空空间名退化到「其他」', home.spaceIconView('').emoji === spaceMap['其他'], home.spaceIconView('').emoji);

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('EXCEPTION', e); process.exit(1); });
