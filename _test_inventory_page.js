// 家序 · 家庭盘点页（P0-②）定向测试（纯本地，不触网）
// 覆盖：按人视图渲染（chips/摘要/分区计数/空间 chips 页内过滤/上下文筛选）
//      按位置视图（totals/空间卡片含空空间）· 空间详细页（分布条/归属 chips/分组）
//      跨视图跳转（空间→按人带空间上下文 / 分段与成员本机记忆 / 家记跳转 URL）
// 运行：node _test_inventory_page.js

const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  showToast: () => {}, showModal: () => {}, hideLoading: () => {},
  navigateTo: (o) => { global.__lastNav = o && o.url; },
  stopPullDownRefresh: () => {},
};
const pagesStub = {};
global.Page = (opts) => { pagesStub._last = opts; };
global.getCurrentPages = () => [];

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}

const pi = require('./utils/person-index');
const home = require('./utils/home-store');
const pageMod = require('./pages/inventory/inventory.js');

const VIEW_KEY = 'jiashi_inventory_view_v1';
const MEMBER_KEY = 'jiashi_inventory_member_v1';

// ---------- 页面实例桩：真实方法 + setData 合并 ----------
function makePage() {
  const inst = Object.create(pagesStub._last);
  inst.data = JSON.parse(JSON.stringify(pagesStub._last.data));
  inst.setData = function (patch) {
    for (const k in patch) inst.data[k] = patch[k];
  };
  return inst;
}

// ---------- 夹具 ----------
const MEMBERS = [
  { id: 'me1', name: '爸爸', color: '#3b6fe0', role: '管理员', isMe: true, isVirtual: false, nameFirst: '爸' },
  { id: 'm2', name: '女儿', color: '#e0a92e', role: '成员', isMe: false, isVirtual: false, nameFirst: '女' },
];
const HOME = [
  { id: 'h1', type: 'item', title: '数学练习册', space: '书房', location: '书桌第二层', category: '书籍', belongTo: 'm2', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
  { id: 'h2', type: 'item', title: '工具箱', space: '书房', location: '书架顶层', category: '工具', belongTo: '', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
  { id: 'h3', type: 'info', title: '保险单', space: '卧室', location: '抽屉', category: '证件', belongTo: 'm2', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
  { id: 'h4', type: 'item', title: '私人日记', space: '卧室', location: '枕头下', category: '', belongTo: 'me1', visibility: 'only_me', ownerId: 'me1', deletedAt: 0 },
  { id: 'h5', type: 'item', title: '已删的伞', space: '玄关', location: '', category: '衣物', belongTo: 'm2', visibility: 'family', ownerId: 'me2x', deletedAt: 1 },
];
const GIFTS = [
  { id: 'g1', giver: '二姨', giftDate: '2026-01-28', belongTo: 'm2', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
  { id: 'g2', giver: '爷爷', giftDate: '2026-01-28', belongTo: 'm2', visibility: 'only_me', ownerId: 'me1', deletedAt: 0 }, // 我录入仅自己 → 可见
];
const LOTTERIES = [
  { id: 'l1', title: '京牌摇号', drawDate: '2026-02-26', status: 'pending', statusLabel: '待摇号', belongTo: '', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
];
const SCHEDULES = [
  { id: 's1', childName: '女儿', subject: '美术课', weekdayLabel: '周六', periodLabel: '09:00', room: 'A302', teacher: '王老师', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
];
const BILLS = [
  { id: 'b1', title: '宽带续费', billTypeLabel: '订阅', nextDate: '2026-01-15', statusLabel: '待缴', visibility: 'family', ownerId: 'me2x', deletedAt: 0 },
];
const TASKS = [
  { id: 't1', title: '带女儿看牙', kind: 'general', state: 'active', assigneeId: 'm2', dueAt: new Date('2026-01-10').getTime(), deletedAt: 0 },
  { id: 't2', title: '女儿的生日', kind: 'birthday', state: 'active', assigneeId: '', meta: { relation: '女儿' }, dueAt: new Date('2026-03-01').getTime(), deletedAt: 0 },
  { id: 't3', title: '已完成的活', kind: 'general', state: 'done', assigneeId: 'm2', deletedAt: 0 },
];

function buildIndex(page) {
  page._index = pi.buildInventoryIndex({
    meId: 'me1', members: MEMBERS,
    homeItems: HOME, gifts: GIFTS, lotteries: LOTTERIES,
    schedules: SCHEDULES, bills: BILLS, tasks: TASKS,
  });
  page._members = MEMBERS;
  page._meId = 'me1';
  return page._index;
}

// ================= A. 按人视图 =================
console.log('--- A. 按人视图渲染 ---');
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '' });
  p._renderPerson();

  const d = p.data;
  ok(d.personChips.length === 3, '成员 chips = 2 人 + 全家共有（已离开无条目不露）', d.personChips.map(c => c.id));
  const chipM2 = d.personChips.filter(c => c.id === 'm2')[0];
  ok(chipM2 && chipM2.n === 6, '女儿 chip 计数 = 物品1+信息1+档案4（g1+g2+s1+生日t2）', chipM2);
  ok(d.activeName === '女儿', 'activeName');
  ok(d.secCounts.item === 1 && d.secCounts.info === 1, '女儿 物品1/信息1', d.secCounts);
  ok(d.secCounts.archive === 4 && d.pArchives.length === 4, '女儿 档案 4（g1+g2+s1+生日t2）', d.secCounts);
  ok(d.secCounts.task === 1 && d.pTasks.length === 1, '女儿 负责待办 1（t1；t3 done 不计）', d.secCounts);
  ok(d.pTasks[0].route.indexOf('/pages/detail/detail?id=') === 0, '待办条目路由 detail?id=');
  const archCourse = d.pArchives.filter(x => x.id === 's1')[0];
  ok(archCourse && archCourse.matchedByName === true, '课表 s1 名字弱匹配归女儿组且带标注', archCourse);
  const archG1 = d.pArchives.filter(x => x.id === 'g1')[0];
  ok(archG1 && archG1.kindLabel === '礼薄', '礼薄 kindLabel');
  const archT2 = d.pArchives.filter(x => x.id === 't2')[0];
  ok(archT2 && archT2.kindLabel === '重要日子' && archT2.title === '女儿的生日', '生日条目进档案区');
  ok(d.summaryText.indexOf('属于 女儿') === 0 && d.summaryText.indexOf('物品 1') > 0 && d.summaryText.indexOf('档案 4') > 0, '摘要文案含分项', d.summaryText);
  ok(d.itemSpaceChips.length === 1 && d.itemSpaceChips[0].space === '书房' && d.itemSpaceChips[0].n === 1, '女儿物品空间 chips = 书房 1', d.itemSpaceChips);
  ok(d.pItems[0].sub.indexOf('书房') === 0 && d.pItems[0].sub.indexOf('书桌第二层') > 0, '物品副文案=空间·细位', d.pItems[0].sub);
  ok(mem[MEMBER_KEY] === 'm2', '成员选择已写本机记忆');
}

// 全家共有组
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: pi.FAMILY_ID, ctxSpace: '' });
  p._renderPerson();
  const d = p.data;
  ok(d.secCounts.item === 1 && d.secCounts.info === 0, '全家组：物品1(h2) 信息0', d.secCounts);
  ok(d.secCounts.archive === 2, '全家组：档案2（摇号 l1 + 账单 b1）', d.secCounts);
  ok(d.summaryText.indexOf('全家共有') === 0, '全家摘要文案', d.summaryText);
}

// 仅自己可见
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'me1', ctxSpace: '' });
  p._renderPerson();
  const d = p.data;
  ok(d.secCounts.item === 1 && d.pItems.some(x => x.id === 'h4'), '本人组：only_me 物品可见（h4）', d.secCounts);
  const chipMe = d.personChips.filter(c => c.id === 'me1')[0];
  ok(chipMe && chipMe.n === 1, '爸爸 chip = 仅 h4（g2 归女儿、t2 按名字归女儿）', chipMe);
}

// 上下文空间筛选（从空间详细页带 space 进入）
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '书房' });
  p._renderPerson();
  const d = p.data;
  ok(d.secCounts.item === 1 && d.pItems[0].id === 'h1', 'ctxSpace=书房：女儿物品只剩 h1', d.secCounts);
  ok(d.secCounts.info === 0, 'ctxSpace：女儿信息区 0（h3 在卧室）');
  ok(d.pArchives.length === 0 && d.secCounts.archive === 0, 'ctxSpace：档案区隐藏');
  ok(d.summaryText.indexOf('已按「书房」筛选') === 0, 'ctx 摘要文案', d.summaryText);
  const chip = d.itemSpaceChips.filter(c => c.space === '书房')[0];
  ok(chip && chip.active === true, '书房 chip 高亮');
}

// 空间 chips 就地过滤（按人视图）
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '' });
  p._renderPerson();
  p.pickSpaceChip({ currentTarget: { dataset: { space: '书房' } } });
  ok(p.data.ctxSpace === '书房' && p.data.secCounts.info === 0, '点书房 chip → ctx 筛选生效');
  p.pickSpaceChip({ currentTarget: { dataset: { space: '书房' } } });
  ok(p.data.ctxSpace === '' && p.data.secCounts.info === 1, '再点同 chip → 取消过滤，信息恢复 1');
}

// ================= B. 按位置视图 =================
console.log('--- B. 按位置视图渲染 ---');
{
  const p = makePage();
  buildIndex(p);
  p.setData({ view: 'space' });
  p._renderSpaces();
  const d = p.data;
  ok(d.totals.item === 3 && d.totals.info === 1, 'totals 物品3（h1+h2+h4；h5 软删排除）信息1', d.totals);
  ok(d.totals.archive === 6, 'totals 档案6 = g1+g2+l1+s1+b1+生日t2', d.totals);
  const sf = d.spaceCards.filter(c => c.space === '书房')[0];
  ok(sf && sf.count === 2 && sf.empty === false, '书房卡 count=2（h1+h2）', sf);
  ok(sf.ownerText.indexOf('女儿') >= 0, '书房卡 ownerText 含女儿');
  const wr = d.spaceCards.filter(c => c.space === '卧室')[0];
  ok(wr && wr.count === 2, '卧室卡 count=2（h3+h4）', wr);
  const empt = d.spaceCards.filter(c => c.empty === true);
  ok(empt.length > 0 && empt.every(c => c.count === 0), '词表空空间弱化显示（厨房/卫生间/阳台等）');
  ok(d.spaceCards[0].count >= d.spaceCards[d.spaceCards.length - 1].count, '空间卡按件数降序');
}

// ================= C. 空间详细页 =================
console.log('--- C. 空间详细页 ---');
{
  const p = makePage();
  buildIndex(p);
  p.openSpaceByName('书房');
  const d = p.data;
  ok(p.data.spaceOpen === true && d.d.space === '书房', '打开书房详细页');
  ok(d.d.count === 2 && d.d.itemN === 2 && d.d.infoN === 0, '书房头部计数', { c: d.d.count, i: d.d.itemN, f: d.d.infoN });
  ok(d.d.distSegs.length === 2, '书房分布 2 组（女儿+全家）', d.d.distSegs);
  const pctSum = d.d.distSegs.reduce((s, x) => s + x.pct, 0);
  ok(pctSum >= 99 && pctSum <= 101, '分布条 pct 合计≈100', pctSum);
  ok(d.d.chips.length === 3 && d.d.chips[0].id === 'all' && d.d.chips[0].n === 2, '归属 chips = 全部 + 2 组');
  ok(d.d.itemGroups.length === 2, '物品按归属分组 2 组');
  const grpM2 = d.d.itemGroups.filter(g => g.id === 'm2')[0];
  const grpFam = d.d.itemGroups.filter(g => g.id === pi.FAMILY_ID)[0];
  ok(grpM2 && grpM2.entries.length === 1 && grpM2.entries[0].id === 'h1', '女儿组含 h1');
  ok(grpFam && grpFam.entries.length === 1 && grpFam.entries[0].id === 'h2', '全家组含 h2');
  ok(grpM2.clickable === true && grpFam.clickable === false, '分组可点性：成员可点 / 全家不可点');
  ok(grpM2.color === '#e0a92e', '分组头像色 = 成员色');
  ok(d.d.itemGroups.every(g => g.entries.every(e => e.sub.indexOf('书房') < 0 || e.sub.length > 2)), '条目副文案保留细位');
}

// 归属 chips 就地过滤
{
  const p = makePage();
  buildIndex(p);
  p.openSpaceByName('书房');
  p.pickDetailGroup({ currentTarget: { dataset: { id: 'm2' } } });
  ok(p.data.d.itemGroups.length === 1 && p.data.d.itemGroups[0].id === 'm2', '点女儿 chip → 只剩女儿组');
  ok(p.data.d.chips.filter(c => c.id === 'm2')[0].active === true, '女儿 chip 高亮');
  p.pickDetailGroup({ currentTarget: { dataset: { id: 'all' } } });
  ok(p.data.d.itemGroups.length === 2, '点全部 → 恢复 2 组');
}

// ================= D. 跨视图跳转与记忆 =================
console.log('--- D. 跨视图跳转与记忆 ---');
{
  const p = makePage();
  buildIndex(p);
  p.setData({ view: 'space' });
  p.openSpaceByName('书房');
  p.goPersonFromDetail({ currentTarget: { dataset: { id: 'm2' } } });
  ok(p.data.view === 'person' && p.data.spaceOpen === false, '空间 → 按人：切换成功且关闭详细页');
  ok(p.data.activeMember === 'm2', '落点 = 女儿');
  ok(p.data.ctxSpace === '书房', '携带空间上下文');
  ok(mem[VIEW_KEY] === 'person' && mem[MEMBER_KEY] === 'm2', '视角与成员均写本机记忆');
  ok(p.data.secCounts.item === 1 && p.data.secCounts.archive === 0, '按人·女儿·书房：物品1 档案隐藏');
  // 清除上下文 → 恢复全量
  p.clearCtxSpace();
  ok(p.data.ctxSpace === '' && p.data.secCounts.info === 1 && p.data.secCounts.archive === 4, '清除后恢复全量（信息1 档案4）');
}

{
  const p = makePage();
  buildIndex(p);
  mem[VIEW_KEY] = '';
  p.switchView({ currentTarget: { dataset: { view: 'space' } } });
  ok(p.data.view === 'space' && mem[VIEW_KEY] === 'space', '分段切换写本机记忆');
  p.switchView({ currentTarget: { dataset: { view: 'person' } } });
  ok(p.data.view === 'person' && p.data.personChips.length === 3, '切回按人并重渲染');
}

{
  const p = makePage();
  buildIndex(p);
  p.setData({ view: 'space', spaceOpen: true, d: { space: '书房' } });
  global.__lastNav = '';
  p.goJiacangSpace();
  ok(global.__lastNav === '/pages/jiacang/jiacang?space=' + encodeURIComponent('书房'), '家记跳转带 space 参数', global.__lastNav);
}

// 空空间不可打开
{
  const p = makePage();
  buildIndex(p);
  p.setData({ view: 'space' });
  p._renderSpaces();
  const emptyCard = p.data.spaceCards.filter(c => c.empty)[0];
  p.openSpace({ currentTarget: { dataset: { space: emptyCard.space, empty: true } } });
  ok(p.data.spaceOpen === false, '空空间卡点击不进入详细页');
}

// 入口参数：带 memberId + space 进入
{
  const inst = Object.create(pagesStub._last);
  inst.data = JSON.parse(JSON.stringify(pagesStub._last.data));
  inst.setData = function (patch) { for (const k in patch) inst.data[k] = patch[k]; };
  inst.load = function () {}; // 拦截网络加载，只验证参数解析
  inst.onLoad({ view: 'person', memberId: encodeURIComponent('wx:op8test'), space: encodeURIComponent('书房') });
  ok(inst._initMember === 'wx:op8test', '入口 memberId 解码（成员卡/提示条跳转落对成员）', inst._initMember);
  ok(inst._initSpace === '书房', '入口 space 解码', inst._initSpace);
  ok(inst._initView === 'person', '入口 view 参数');
  // 真机验收缺陷回归：family.goInventory 用 encodeURIComponent 传 memberId，未解码会 fallback 到自己
}

// ================= A2. 子分类统计（按人视图 chips） =================
console.log('--- A2. 子分类统计 chips（按人） ---');
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '' });
  p._renderPerson();
  const d = p.data;
  ok(d.itemCatChips.length === 1 && d.itemCatChips[0].cat === '书籍' && d.itemCatChips[0].n === 1 && !d.itemCatChips[0].active, '女儿物品分类 chips = 书籍 1', d.itemCatChips);
  ok(d.infoCatChips.length === 1 && d.infoCatChips[0].cat === '证件' && d.infoCatChips[0].n === 1, '女儿信息分类 chips = 证件 1', d.infoCatChips);
  const archCats = d.archiveCatChips.map(c => c.cat + ':' + c.n);
  ok(archCats.indexOf('礼薄:2') === 0 && archCats.indexOf('课表:1') > 0 && archCats.indexOf('重要日子:1') > 0, '女儿档案子类 chips = 礼薄2 领先（投影层 category 归一生效）', archCats);
}

// 点选过滤 + 再点取消
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '' });
  p._renderPerson();
  p.pickCatChip({ currentTarget: { dataset: { sec: 'archive', cat: '礼薄' } } });
  ok(p.data.pArchives.length === 2 && p.data.secCounts.archive === 2, '档案点「礼薄」→ 只剩 2 条', p.data.secCounts);
  ok(p.data.archiveCatChips.filter(c => c.cat === '礼薄')[0].active === true, 'chip 高亮');
  p.pickCatChip({ currentTarget: { dataset: { sec: 'archive', cat: '礼薄' } } });
  ok(p.data.pArchives.length === 4 && p.data.secCounts.archive === 4, '再点同一 chip = 取消过滤回 4 条', p.data.secCounts);
}

// 空分类归「未分类」+ 与空间筛选正交叠加
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'me1', ctxSpace: '' });
  p._renderPerson();
  ok(p.data.itemCatChips.length === 1 && p.data.itemCatChips[0].cat === '未分类', '无 category 条目归「未分类」chip', p.data.itemCatChips);
  p.pickCatChip({ currentTarget: { dataset: { sec: 'item', cat: '未分类' } } });
  ok(p.data.secCounts.item === 1, '按「未分类」过滤 → 1 件', p.data.secCounts);
  p.pickCatChip({ currentTarget: { dataset: { sec: 'item', cat: '未分类' } } });
  p.setData({ activeMember: 'm2', ctxSpace: '书房' });
  p._renderPerson();
  p.pickCatChip({ currentTarget: { dataset: { sec: 'item', cat: '书籍' } } });
  ok(p.data.secCounts.item === 1, '空间=书房 ∩ 分类=书籍 → 1 件（正交叠加）', p.data.secCounts);
  p.pickCatChip({ currentTarget: { dataset: { sec: 'item', cat: '工具' } } });
  ok(p.data.secCounts.item === 0, '空间=书房 ∩ 分类=工具 → 0 件', p.data.secCounts);
}

// 换成员 / 切视角重置分类过滤
{
  const p = makePage();
  buildIndex(p);
  p.setData({ activeMember: 'm2', ctxSpace: '' });
  p._renderPerson();
  p.pickCatChip({ currentTarget: { dataset: { sec: 'archive', cat: '礼薄' } } });
  p.pickMember({ currentTarget: { dataset: { id: 'me1' } } });
  ok(p.data.activeArchiveCat === '' && p.data.activeItemCat === '' && p.data.activeInfoCat === '', '换成员重置分类过滤', p.data);
}

// ================= A3. 子分类统计（按位置总览构成行） =================
console.log('--- A3. 按位置总览分类构成 ---');
{
  const p = makePage();
  buildIndex(p);
  p.setData({ view: 'space' });
  p._renderSpaces();
  const t = p.data.composeText || '';
  ok(t.indexOf('物品：') >= 0 && t.indexOf('书籍 1') >= 0 && t.indexOf('工具 1') >= 0 && t.indexOf('未分类 1') >= 0, '构成行含物品三分类', t);
  ok(t.indexOf('信息：证件 1') >= 0, '构成行含信息分类', t);
  ok(t.indexOf('档案：礼薄 2') >= 0 && t.indexOf('摇号 1') >= 0 && t.indexOf('重要日子 1') >= 0 && t.indexOf('账单 1') >= 0 && t.indexOf('课表 1') >= 0, '构成行档案子类齐全（礼薄 2 领先）', t);
  ok(t.indexOf('衣物') < 0, '软删条目不进构成行', t);
}

// ================= A4. 空间详细页子分类 chips + 双维过滤 =================
console.log('--- A4. 空间详细页子分类 ---');
{
  const p = makePage();
  buildIndex(p);
  p.openSpaceByName('书房');
  const d = p.data.d;
  ok(d.itemCatChips.length === 3 && d.itemCatChips[0].cat === '' && d.itemCatChips[0].active === true, '物品分类 chips：全部 2 领先', d.itemCatChips);
  ok(d.itemCatChips[1].cat === '书籍' && d.itemCatChips[2].cat === '工具', '书籍/工具 chips 就位', d.itemCatChips);
  ok(d.infoCatChips.length === 1, '书房无信息 → 分类 chips 只剩「全部」不渲染行', d.infoCatChips);
  p.pickDetailCat({ currentTarget: { dataset: { sec: 'item', cat: '书籍' } } });
  ok(p.data.d.itemGroups.length === 1 && p.data.d.itemGroups[0].entries.length === 1, '分类=书籍 → 物品分组只剩 1 条', p.data.d.itemGroups.map(g => g.entries.length));
  p.pickDetailCat({ currentTarget: { dataset: { sec: 'item', cat: '' } } });
  ok(p.data.d.itemGroups.length === 2, '点「全部」→ 恢复两组', p.data.d.itemGroups.length);
  // 归属 × 分类双维叠加
  p.pickDetailGroup({ currentTarget: { dataset: { id: 'm2' } } });
  p.pickDetailCat({ currentTarget: { dataset: { sec: 'item', cat: '工具' } } });
  ok(p.data.d.itemGroups.length === 0, '归属=女儿 ∩ 分类=工具 → 空分组被滤掉', p.data.d.itemGroups);
  p.pickDetailCat({ currentTarget: { dataset: { sec: 'item', cat: '书籍' } } });
  ok(p.data.d.itemGroups.length === 1 && p.data.d.itemGroups[0].id === 'm2', '归属=女儿 ∩ 分类=书籍 → 女儿组 1 条', p.data.d.itemGroups.map(g => g.id));
  p.closeSpace();
  ok(p.data.activeDetailCatItem === '' && p.data.activeDetailCatInfo === '', '关闭详细页重置分类过滤');
}

// ================= 汇总 =================
// ---------- KIND_LABEL 单源守卫：页面档案键须与投影层 ARCHIVE_CATEGORY 逐字一致 ----------
function eq2(a, b, name) { ok(a === b, name, { got: a, want: b }); }
{
  const KL = pageMod.KIND_LABEL;
  ok(!!KL, '页面导出 KIND_LABEL（单源守卫前提）');
  ['gift', 'lottery', 'course', 'bill', 'birthday'].forEach(function (k) {
    ok(KL && KL[k] === pi.ARCHIVE_CATEGORY[k], 'KIND_LABEL.' + k + ' 与投影 ARCHIVE_CATEGORY 一致', KL && KL[k]);
  });
  eq2(pageMod.ARCHIVE_CAT_TEXT, '礼薄 / 摇号 / 课表 / 账单 / 重要日子', 'archiveCatText 由 ARCHIVE_CATEGORY 派生');
}
console.log('========================================');
console.log('TOTAL: ' + (pass + fail) + '  PASS: ' + pass + '  FAIL: ' + fail);
process.exit(fail ? 1 : 0);
