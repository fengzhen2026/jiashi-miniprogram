// 家序 · 家庭盘点 投影层（纯函数，无 wx / 网络依赖）
// 职责：把家藏 / 四类档案 / 待办归一为「按人 / 按位置」两套只读索引。
// 口径（与《家序_家庭盘点_业务流程图与改动清单》§6 一致）：
//   1. 三类互斥计数：home_items.type='item'→物品 / 'info'→信息；档案=礼薄+摇号+课表+账单+生日；派生待办不另计。
//   2. 只统计当前用户可见条目：ownerId===meId 或 visibility!=='only_me'（tasks 的可见性由数据源保证，此处只过滤软删/完成）。
//   3. 软删（deletedAt>0）条目不参与任何分组与计数。
//   4. 归属归一：belong_to=成员id→该成员；'family'/空→全家共有；指向不存在成员→已离开成员；
//      课表/生日按名字弱匹配（matchedByName 标注）；P1 后 child_id/belong_to 字段存在时自动升级为强匹配。
//   5. assignee（负责人）≠归属：只进「负责的待办」，不混入物品/信息/档案计数。

var FAMILY_ID = '__family__';
var GONE_ID = '__gone__';

function norm(s) { return String(s === null || s === undefined ? '' : s).trim().toLowerCase(); }

// 档案 kind → 展示分类（唯一权威定义；盘点页 KIND_LABEL 与档案分区副标题均由此派发，勿在页面重写）
// 档案子分类归一（唯一权威）：kind → 展示分类；birthday 已泛化为「重要日子」（含纪念日/忌日/其他）
var ARCHIVE_CATEGORY = { gift: '礼薄', lottery: '摇号', course: '课表', bill: '账单', birthday: '重要日子' };

function isDeleted(e) { return Number(e && e.deletedAt) > 0; }

// 可见性：本人全可见；他人「仅自己」不可见；core_family / family 兼容等价（家庭粒度）。
function canSeeEntry(e, meId) {
  if (!e) return false;
  if (String(e.ownerId || '') === String(meId || '')) return true;
  return String(e.visibility || '') !== 'only_me';
}

// belong_to 归一：成员 id → 该成员；'family'/空/'core_family' → 全家；其他（不在成员列表）→ 已离开成员。
function resolveBelongGroup(belongTo, members) {
  var b = norm(belongTo);
  if (!b || b === 'family' || b === 'core_family') return FAMILY_ID;
  for (var i = 0; i < members.length; i++) {
    if (String(members[i].id) === String(belongTo)) return String(members[i].id);
  }
  return GONE_ID;
}

// 名字精确匹配（课表 childName / 生日）。
function matchMemberByName(name, members) {
  var n = norm(name);
  if (!n) return null;
  for (var i = 0; i < members.length; i++) {
    if (norm(members[i].name) === n) return String(members[i].id);
  }
  return null;
}

// 子串匹配（生日任务 title 形如「女儿的生日」）。
function matchMemberByTitle(title, members) {
  var t = norm(title);
  if (!t) return null;
  for (var i = 0; i < members.length; i++) {
    var n = norm(members[i].name);
    if (n && t.indexOf(n) >= 0) return String(members[i].id);
  }
  return null;
}

function dateTs(s) {
  if (!s) return 0;
  var t = Date.parse(String(s));
  return isNaN(t) ? 0 : t;
}

function baseEntry(kind, raw) {
  return {
    kind: kind,
    id: String((raw && raw.id) || ''),
    title: (raw && raw.title) || '',
    space: '',
    position: '',
    category: '',
    belongId: FAMILY_ID,
    matchedByName: false,
    visibility: (raw && raw.visibility) || '',
    ownerId: (raw && raw.ownerId) || '',
    ownerName: (raw && raw.ownerName) || '',
    dueAt: 0,
    meta: {},
  };
}

function buildInventoryIndex(opts) {
  var o = opts || {};
  var meId = String(o.meId || '');
  var members = (o.members || []).slice();

  function newGroup(id, m) {
    return {
      id: id,
      name: m ? m.name : (id === FAMILY_ID ? '全家共有' : '已离开成员'),
      color: m ? (m.color || '') : '',
      role: m ? (m.role || '') : '',
      isVirtual: !!(m && m.isVirtual),
      isSpecial: !m,
      counts: { item: 0, info: 0, archive: 0, task: 0 },
      items: [], infos: [], archives: [], tasks: [],
    };
  }

  var groups = {};
  members.forEach(function (m) { groups[String(m.id)] = newGroup(String(m.id), m); });
  groups[FAMILY_ID] = newGroup(FAMILY_ID, null);
  groups[GONE_ID] = newGroup(GONE_ID, null);

  function groupOf(gid) { return groups[gid] || groups[FAMILY_ID]; }
  // 档案子分类归一：kind → 展示分类（唯一权威定义在文件顶部 ARCHIVE_CATEGORY），供分类 chips 统计复用
  function pushArchive(e) {
    e.category = ARCHIVE_CATEGORY[e.kind] || '';
    var g = groupOf(e.belongId); g.counts.archive++; g.archives.push(e);
  }

  // 家藏：物品 / 信息（互斥）
  (o.homeItems || []).forEach(function (it) {
    if (isDeleted(it) || !canSeeEntry(it, meId)) return;
    var e = baseEntry(it.type === 'info' ? 'info' : 'item', it);
    e.space = it.space || '';
    e.position = it.location || '';
    e.category = it.category || '';
    e.belongId = resolveBelongGroup(it.belongTo, members);
    e.dueAt = Number(it.expireAt) || 0;
    var g = groupOf(e.belongId);
    if (e.kind === 'item') { g.counts.item++; g.items.push(e); }
    else { g.counts.info++; g.infos.push(e); }
  });

  // 档案：礼薄（压岁钱）
  (o.gifts || []).forEach(function (gf) {
    if (isDeleted(gf) || !canSeeEntry(gf, meId)) return;
    var e = baseEntry('gift', gf);
    e.title = gf.giver || '压岁钱';
    e.belongId = resolveBelongGroup(gf.belongTo, members);
    e.dueAt = dateTs(gf.giftDate);
    e.meta = { giver: gf.giver || '', date: gf.giftDate || '', belongName: gf.belongName || '' };
    pushArchive(e);
  });

  // 档案：摇号
  (o.lotteries || []).forEach(function (lt) {
    if (isDeleted(lt) || !canSeeEntry(lt, meId)) return;
    var e = baseEntry('lottery', lt);
    e.title = lt.title || '摇号';
    e.belongId = resolveBelongGroup(lt.belongTo, members);
    e.dueAt = dateTs(lt.drawDate);
    e.meta = { status: lt.status || '', statusLabel: lt.statusLabel || '', date: lt.drawDate || '' };
    pushArchive(e);
  });

  // 档案：课表（P1 后 childId 存在即强匹配；否则按 childName 名字弱匹配）
  (o.schedules || []).forEach(function (c) {
    if (isDeleted(c) || !canSeeEntry(c, meId)) return;
    var e = baseEntry('course', c);
    e.title = c.subject || '课程';
    var cid = c.childId ? resolveBelongGroup(c.childId, members) : null;
    if (cid && cid !== GONE_ID) {
      e.belongId = cid;
    } else {
      var nid = matchMemberByName(c.childName, members);
      e.belongId = nid || FAMILY_ID;
      e.matchedByName = !!nid;
    }
    e.meta = {
      childName: c.childName || '', subject: c.subject || '',
      weekdayLabel: c.weekdayLabel || '', periodLabel: c.periodLabel || '',
      room: c.room || '', teacher: c.teacher || '',
    };
    pushArchive(e);
  });

  // 档案：账单（P0 无 belong_to 字段 → 全家；P1 加列后自动归人）
  (o.bills || []).forEach(function (b) {
    if (isDeleted(b) || !canSeeEntry(b, meId)) return;
    var e = baseEntry('bill', b);
    e.title = b.title || '账单';
    e.belongId = resolveBelongGroup(b.belongTo, members);
    e.dueAt = dateTs(b.nextDate);
    e.meta = { billTypeLabel: b.billTypeLabel || '', nextDate: b.nextDate || '', statusLabel: b.statusLabel || '' };
    pushArchive(e);
  });

  // 待办：kind='birthday' 是生日事实投影 → 归档案；其余按 assignee 分组（负责人 ≠ 归属）。
  (o.tasks || []).forEach(function (t) {
    if (isDeleted(t)) return;
    if (t.kind === 'birthday') {
      var gid = matchMemberByTitle(t.title, members)
        || matchMemberByName(t.meta && t.meta.name, members)
        || FAMILY_ID;
      var be = baseEntry('birthday', t);
      be.title = t.title || '生日';
      be.belongId = gid;
      be.matchedByName = gid !== FAMILY_ID;
      be.dueAt = Number(t.dueAt) || 0;
      be.meta = { relation: (t.meta && t.meta.relation) || '', calendarType: t.calendarType || 'solar' };
      pushArchive(be);
      return;
    }
    if (t.state === 'done') return;
    var aid = String(t.assigneeId || '');
    if (!aid) return;
    var g = groups[aid];
    if (!g || g.isSpecial) return; // 负责人不在成员列表（已离开）→ 忽略，不进任何组
    g.counts.task++;
    g.tasks.push({ id: String(t.id || ''), title: t.title || '', dueAt: Number(t.dueAt) || 0, state: t.state || '', kind: t.kind || '' });
  });

  // 输出：按人视图组（真实成员顺序 + 全家共有 + 已离开成员）
  var memberArr = members.map(function (m) { return groups[String(m.id)]; });
  var familyGroup = groups[FAMILY_ID];
  var goneGroup = groups[GONE_ID];
  var allGroups = memberArr.concat([familyGroup, goneGroup]);

  // 按位置视图：空间分布（只含家藏条目，档案无 space 字段；已过可见性与软删）
  var spaceMap = {};
  allGroups.forEach(function (g) {
    g.items.concat(g.infos).forEach(function (e) {
      var sp = e.space || '其他';
      var slot = spaceMap[sp];
      if (!slot) { slot = spaceMap[sp] = { space: sp, count: 0, ownerCount: {} }; }
      slot.count++;
      slot.ownerCount[e.belongId] = (slot.ownerCount[e.belongId] || 0) + 1;
    });
  });
  function groupName(gid) {
    for (var i = 0; i < allGroups.length; i++) if (allGroups[i].id === gid) return allGroups[i].name;
    return '其他';
  }
  var spaces = Object.keys(spaceMap).map(function (sp) {
    var slot = spaceMap[sp];
    var byOwner = Object.keys(slot.ownerCount).map(function (gid) {
      return { id: gid, name: groupName(gid), n: slot.ownerCount[gid] };
    }).sort(function (a, b) { return b.n - a.n; });
    return { space: slot.space, count: slot.count, byOwner: byOwner };
  }).sort(function (a, b) { return b.count - a.count || (a.space < b.space ? -1 : 1); });

  var totals = { item: 0, info: 0, archive: 0, task: 0 };
  allGroups.forEach(function (g) {
    totals.item += g.counts.item;
    totals.info += g.counts.info;
    totals.archive += g.counts.archive;
    totals.task += g.counts.task;
  });

  return {
    members: memberArr,
    familyGroup: familyGroup,
    goneGroup: goneGroup,
    spaces: spaces,
    totals: totals,
  };
}

// 空间详细页：某空间内的条目按归属分组（物品 / 信息分开），含归属分布。
// 数据来自 index 内已过可见性与软删的家藏条目，不重复过滤。
function spaceDetailOf(index, space) {
  var target = norm(space);
  var allGroups = (index.members || []).concat([index.familyGroup, index.goneGroup]);
  var item = 0, info = 0;
  var distMap = {}, itemMap = {}, infoMap = {};
  allGroups.forEach(function (g) {
    g.items.forEach(function (e) {
      if (norm(e.space) !== target) return;
      item++;
      distMap[e.belongId] = (distMap[e.belongId] || 0) + 1;
      (itemMap[e.belongId] = itemMap[e.belongId] || []).push(e);
    });
    g.infos.forEach(function (e) {
      if (norm(e.space) !== target) return;
      info++;
      distMap[e.belongId] = (distMap[e.belongId] || 0) + 1;
      (infoMap[e.belongId] = infoMap[e.belongId] || []).push(e);
    });
  });
  var order = (index.members || []).map(function (g) { return g.id; }).concat([FAMILY_ID, GONE_ID]);
  function groupsFrom(map) {
    return order.filter(function (gid) { return map[gid] && map[gid].length; }).map(function (gid) {
      return { id: gid, name: groupName(index, gid), entries: map[gid] };
    });
  }
  return {
    space: space,
    count: item + info,
    item: item,
    info: info,
    dist: order.filter(function (gid) { return distMap[gid]; }).map(function (gid) {
      return { id: gid, name: groupName(index, gid), n: distMap[gid] };
    }),
    itemGroups: groupsFrom(itemMap),
    infoGroups: groupsFrom(infoMap),
  };
}

function groupName(index, gid) {
  var list = (index.members || []).concat([index.familyGroup, index.goneGroup]);
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === gid) return list[i].name;
  return '其他';
}

module.exports = {
  FAMILY_ID: FAMILY_ID,
  GONE_ID: GONE_ID,
  canSeeEntry: canSeeEntry,
  resolveBelongGroup: resolveBelongGroup,
  matchMemberByName: matchMemberByName,
  matchMemberByTitle: matchMemberByTitle,
  buildInventoryIndex: buildInventoryIndex,
  spaceDetailOf: spaceDetailOf,
  ARCHIVE_CATEGORY: ARCHIVE_CATEGORY,
};
