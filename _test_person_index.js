// 家序 · 家庭盘点投影层 定向测试（纯本地，不触网，不依赖 wx）
// 覆盖：归属分组（成员/family/空/已离开）、三类互斥计数、可见性过滤、软删排除、
//       课表/生日名字弱匹配与 P1 强匹配兼容、账单归全家、assignee≠归属、空间分布、spaceDetail。
// 运行：node _test_person_index.js

const pi = require('./utils/person-index');

let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, name) { ok(a === b, name, { got: a, want: b }); }

const MEMBERS = [
  { id: 'u1', name: '爸爸', color: 'av-b', role: '管理员', isVirtual: false },
  { id: 'u2', name: '妈妈', color: 'av-m', role: '成员', isVirtual: false },
  { id: 'u3', name: '女儿', color: 'av-d', role: '孩子', isVirtual: false },
  { id: 'u4', name: '爷爷', color: 'av-s', role: '成员', isVirtual: true },
];
const ME = 'u1';

// ---------- 基础函数 ----------
eq(pi.canSeeEntry({ ownerId: 'u1', visibility: 'only_me' }, 'u1'), true, 'canSee 本人 only_me 可见');
eq(pi.canSeeEntry({ ownerId: 'u2', visibility: 'only_me' }, 'u1'), false, 'canSee 他人 only_me 不可见');
eq(pi.canSeeEntry({ ownerId: 'u2', visibility: 'family' }, 'u1'), true, 'canSee 他人 family 可见');
eq(pi.canSeeEntry({ ownerId: 'u2', visibility: 'core_family' }, 'u1'), true, 'canSee 他人 core_family 兼容等价');
eq(pi.canSeeEntry(null, 'u1'), false, 'canSee 空条目防御');

eq(pi.resolveBelongGroup('u3', MEMBERS), 'u3', 'belong 成员id → 该成员');
eq(pi.resolveBelongGroup('family', MEMBERS), pi.FAMILY_ID, "belong 'family' → 全家");
eq(pi.resolveBelongGroup('', MEMBERS), pi.FAMILY_ID, 'belong 空 → 全家');
eq(pi.resolveBelongGroup('u99', MEMBERS), pi.GONE_ID, 'belong 不存在成员 → 已离开');

eq(pi.matchMemberByName('女儿', MEMBERS), 'u3', '名字精确匹配');
eq(pi.matchMemberByName(' 女儿 ', MEMBERS), 'u3', '名字匹配 trim');
eq(pi.matchMemberByName('儿子', MEMBERS), null, '名字不匹配 → null');
eq(pi.matchMemberByTitle('女儿的生日', MEMBERS), 'u3', 'title 子串匹配');

// ---------- 索引构建 ----------
const HOME = [
  { id: 'h1', title: '文具盒', type: 'item', space: '书房', location: '书桌第二层抽屉', category: '文具', belongTo: 'u3', visibility: 'family', ownerId: 'u2' },
  { id: 'h2', title: '保险单', type: 'info', space: '书房', location: '抽屉', category: '票据', belongTo: 'family', visibility: 'family', ownerId: 'u1' },
  { id: 'h3', title: '私密日记', type: 'info', space: '卧室', category: '文件', belongTo: '', visibility: 'only_me', ownerId: 'u2' },
  { id: 'h4', title: '备用钥匙', type: 'item', space: '玄关', belongTo: '', visibility: 'only_me', ownerId: 'u1' },
  { id: 'h5', title: '旧台灯', type: 'item', space: '储物间', belongTo: 'u3', visibility: 'family', ownerId: 'u2', deletedAt: 123 },
  { id: 'h6', title: '数学练习册', type: 'item', space: '书房', location: '书柜第三格', belongTo: 'u3', visibility: 'family', ownerId: 'u1' },
];
const GIFTS = [
  { id: 'g1', giver: '爷爷', belongTo: 'u3', belongName: '女儿', visibility: 'family', ownerId: 'u1', giftDate: '2026-01-28' },
  { id: 'g2', giver: '外婆', belongTo: 'u99', visibility: 'family', ownerId: 'u1' },
  { id: 'g3', giver: '姑姑', belongTo: 'u3', visibility: 'family', ownerId: 'u1', deletedAt: 9 },
];
const LOTTERIES = [
  { id: 'l1', title: '京牌摇号', drawDate: '2026-02-26', status: 'pending', statusLabel: '待摇号', belongTo: 'u1', visibility: 'family', ownerId: 'u2' },
];
const SCHEDULES = [
  { id: 's1', subject: '数学', childName: '女儿', weekdayLabel: '周三', periodLabel: '第2节', visibility: 'family', ownerId: 'u2' },
  { id: 's2', subject: '英语', childName: '儿子', visibility: 'family', ownerId: 'u2' },
  { id: 's3', subject: '体育', childName: '女儿', visibility: 'family', ownerId: 'u2', deletedAt: 5 },
  { id: 's4', subject: '美术', childName: '小美', childId: 'u3', visibility: 'family', ownerId: 'u2' },
];
const BILLS = [
  { id: 'b1', title: '视频会员', billTypeLabel: '订阅', nextDate: '2027-01-15', statusLabel: '在用', ownerId: 'u2', visibility: 'family' },
  { id: 'b2', title: '钢琴课费', belongTo: 'u3', visibility: 'family', ownerId: 'u2' },
];
const TASKS = [
  { id: 't1', title: '交作业', assigneeId: 'u3', state: 'pending', kind: '' },
  { id: 't2', title: '已完成的作业', assigneeId: 'u3', state: 'done', kind: '' },
  { id: 't3', title: '幽灵任务', assigneeId: 'u99', state: 'pending', kind: '' },
  { id: 't4', title: '女儿的生日', assigneeId: '', state: 'pending', kind: 'birthday', dueAt: 1799000000000, meta: { relation: '女儿' } },
  { id: 't5', title: '家庭纪念日', assigneeId: '', state: 'pending', kind: 'birthday' },
  { id: 't6', title: '被软删的任务', assigneeId: 'u3', state: 'pending', kind: '', deletedAt: 7 },
  { id: 't7', title: '文具盒到期归还', assigneeId: 'u1', state: 'pending', kind: 'expire' },
];

const idx = pi.buildInventoryIndex({
  homeItems: HOME, gifts: GIFTS, lotteries: LOTTERIES, schedules: SCHEDULES, bills: BILLS,
  tasks: TASKS, members: MEMBERS, meId: ME,
});

const g1 = idx.members[0]; // 爸爸 u1
const g3 = idx.members[2]; // 女儿 u3
const fam = idx.familyGroup;
const gone = idx.goneGroup;

// 组结构
eq(g1.id, 'u1', '组顺序：真实成员按传入顺序');
eq(fam.name, '全家共有', '全家共有组名');
eq(fam.isSpecial, true, '全家共有 isSpecial');
eq(gone.name, '已离开成员', '已离开成员组名');
eq(idx.members[3].isVirtual, true, '虚拟成员标记透传（爷爷）');
eq(idx.members[3].name, '爷爷', '虚拟成员名字');

// 女儿组：物品 2 / 信息 0 / 档案 4（礼薄 g1 + 课表 s1 + 生日 t4 + 账单 b2） / 负责 1
eq(g3.counts.item, 2, '女儿 物品计数（h1+h6）');
eq(g3.counts.info, 0, '女儿 信息计数');
eq(g3.counts.archive, 5, '女儿 档案计数（g1+s1+s4+b2+t4）');
eq(g3.counts.task, 1, '女儿 负责待办计数（t1）');

// 爸爸组：摇号 l1 归档 + 派生待办 t7
eq(g1.counts.archive, 1, '爸爸 档案计数（l1 摇号）');
eq(g1.counts.task, 1, '爸爸 负责待办计数（t7 派生到期）');
eq(g1.archives[0].kind, 'lottery', '爸爸档案类型为摇号');

// 全家组：物品 h4 + 信息 h2 + 档案 s2+b1+t5
eq(fam.counts.item, 1, '全家 物品计数（h4 自己的 only_me）');
eq(fam.counts.info, 1, '全家 信息计数（h2 保险单）');
eq(fam.counts.archive, 3, '全家 档案计数（s2+b1+t5）');

// 已离开组：礼薄 g2
eq(gone.counts.archive, 1, '已离开成员 档案计数（g2）');

// totals 互斥对账
eq(idx.totals.item, 3, 'totals 物品 = 3（h1+h4+h6）');
eq(idx.totals.info, 1, 'totals 信息 = 1（h2，h3 不可见）');
eq(idx.totals.archive, 10, 'totals 档案 = 10（g1+g2+l1+s1+s2+s4+b1+b2+t4+t5）');
eq(idx.totals.task, 2, 'totals 负责待办 = 2（t1+t7）');

// 可见性与软删
ok(!idx.members[1].infos.some(e => e.id === 'h3'), '他人 only_me 信息不出现（h3）');
ok(fam.items.some(e => e.id === 'h4'), '本人 only_me 物品可见且归全家组（h4 belongTo 空）');
eq(g3.items.some(e => e.id === 'h5'), false, '软删条目不参与分组（h5）');
ok(!g3.archives.some(e => e.id === 'g3'), '软删礼薄排除（g3）');
ok(!g3.archives.some(e => e.id === 's3'), '软删课表排除（s3）');
ok(!g3.tasks.some(e => e.id === 't6'), '软删任务排除（t6）');
ok(!g3.tasks.some(e => e.id === 't2'), '已完成任务排除（t2）');
ok(!g3.tasks.some(e => e.id === 't3'), 'assignee 不在成员列表的任务不进任何组（t3）');

// 条目字段
const eH1 = g3.items.find(e => e.id === 'h1');
eq(eH1.position, '书桌第二层抽屉', '家藏条目带存放细位');
eq(eH1.belongId, 'u3', '家藏条目归属');
const eG1 = g3.archives.find(e => e.id === 'g1');
eq(eG1.title, '爷爷', '礼薄标题用送礼人');
eq(eG1.meta.belongName, '女儿', '礼薄名字快照透传');
eq(eG1.dueAt > 0, true, '礼薄 giftDate 转 dueAt');
const eS1 = g3.archives.find(e => e.id === 's1');
eq(eS1.matchedByName, true, '课表名字弱匹配标注');
eq(eS1.meta.subject, '数学', '课表 meta 透传');
const eS4 = g3.archives.find(e => e.id === 's4');
eq(eS4.belongId, 'u3', '课表 childId 强匹配（P1 兼容）');
eq(eS4.matchedByName, false, '强匹配不标弱匹配');
const eS2 = fam.archives.find(e => e.id === 's2');
eq(eS2.belongId, pi.FAMILY_ID, '课表名字不匹配归全家');
eq(eS2.matchedByName, false, '未匹配不标弱匹配');
const eB1 = fam.archives.find(e => e.id === 'b1');
eq(eB1.belongId, pi.FAMILY_ID, 'P0 账单无归属归全家');
const eB2 = g3.archives.find(e => e.id === 'b2');
eq(eB2.belongId, 'u3', 'P1 账单带 belong_to 归人');
const eT4 = g3.archives.find(e => e.id === 't4');
eq(eT4.kind, 'birthday', '生日任务归档案');
eq(eT4.matchedByName, true, '生日按名字弱匹配标注');
eq(eT4.dueAt, 1799000000000, '生日 dueAt 透传');
const eT5 = fam.archives.find(e => e.id === 't5');
eq(eT5.belongId, pi.FAMILY_ID, '生日标题无成员名归全家');
const eT7 = g1.tasks[0];
eq(eT7.kind, 'expire', '派生待办进负责区（不计档案）');
ok(!g1.archives.some(e => e.id === 't7'), '派生待办不重复计入档案');

// 档案子分类归一（子分类统计投影：kind → 展示分类）
eq(eG1.category, '礼薄', '礼薄 category 归一');
eq(eB1.category, '账单', '账单 category 归一');
eq(eS1.category, '课表', '课表 category 归一');
eq(eT4.category, '重要日子', '重要日子 category 归一');
const eL1 = idx.familyGroup.archives.find(e => e.id === 'l1') || g1.archives.find(e => e.id === 'l1');
eq(eL1 && eL1.category, '摇号', '摇号 category 归一');

// ---------- 空间分布 ----------
const spaces = idx.spaces;
eq(spaces.length, 2, '空间数 = 2（书房+玄关；卧室只有不可见条目）');
eq(spaces[0].space, '书房', '空间按件数降序');
eq(spaces[0].count, 3, '书房 3 件（h1+h2+h6）');
eq(spaces[0].byOwner.length, 2, '书房归属分布 2 组');
eq(spaces[0].byOwner[0].id, 'u3', '书房分布第一为女儿（2 件）');
eq(spaces[0].byOwner[0].n, 2, '女儿在书房 2 件');
eq(spaces[0].byOwner[1].id, pi.FAMILY_ID, '书房分布第二为全家');
eq(spaces[1].space, '玄关', '第二空间玄关');
eq(spaces[1].byOwner[0].id, pi.FAMILY_ID, '玄关钥匙归全家（belongTo 空）');

// ---------- 空间详细页 ----------
const d = pi.spaceDetailOf(idx, '书房');
eq(d.count, 3, '空间详细总数 3');
eq(d.item, 2, '空间物品 2');
eq(d.info, 1, '空间信息 1');
eq(d.dist.length, 2, '空间归属分布 2 组');
eq(d.itemGroups[0].id, 'u3', '物品分组第一为女儿');
eq(d.itemGroups[0].entries.length, 2, '女儿在书房物品 2 条');
eq(d.itemGroups.length, 1, '书房物品只有女儿 1 组（全家组在书房只有信息）');
eq(d.itemGroups[0].id, 'u3', '物品分组为女儿');
eq(d.infoGroups.length, 1, '信息分组 1 组');
eq(d.infoGroups[0].id, pi.FAMILY_ID, '信息分组为全家（保险单）');
eq(d.infoGroups[0].entries[0].title, '保险单', '信息条目标题');

const d0 = pi.spaceDetailOf(idx, '卧室');
eq(d0.count, 0, '不可见空间详情为空（卧室条目仅他人 only_me）');
eq(d0.itemGroups.length, 0, '空空间无分组');

const dEmpty = pi.spaceDetailOf(idx, '不存在的空间');
eq(dEmpty.count, 0, '未知空间返回空详情');

// ---------- 边界：空输入 ----------
const empty = pi.buildInventoryIndex({ members: MEMBERS, meId: ME });
eq(empty.totals.item + empty.totals.info + empty.totals.archive + empty.totals.task, 0, '空输入 totals 全 0');
eq(empty.members.length, 4, '空输入成员组仍齐全');
eq(empty.spaces.length, 0, '空输入无空间');

// ---------- ARCHIVE_CATEGORY 导出守卫（防误删导出 → 页面 kindLabel 静默降级「条目」） ----------
const AC = pi.ARCHIVE_CATEGORY;
eq(AC && typeof AC === 'object' ? Object.keys(AC).length : 0, 5, 'ARCHIVE_CATEGORY 导出且恰 5 键');
eq(AC && AC.gift, '礼薄', 'ARCHIVE_CATEGORY.gift');
eq(AC && AC.lottery, '摇号', 'ARCHIVE_CATEGORY.lottery');
eq(AC && AC.course, '课表', 'ARCHIVE_CATEGORY.course');
eq(AC && AC.bill, '账单', 'ARCHIVE_CATEGORY.bill');
eq(AC && AC.birthday, '重要日子', 'ARCHIVE_CATEGORY.birthday');
ok(!('item' in (AC || {})) && !('info' in (AC || {})), 'ARCHIVE_CATEGORY 不含 item/info（页面 Object.assign 前置约束）');

console.log('\n===== ' + pass + ' passed, ' + fail + ' failed =====');
if (fail > 0) process.exit(1);
