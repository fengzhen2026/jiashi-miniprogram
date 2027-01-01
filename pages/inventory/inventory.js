// pages/inventory/inventory.js
// 家庭盘点页（P0）：只读投影视图，数据全部来自 utils/person-index.js，页面不做归属/可见性裁决。
// 两种主视角：按人（成员 → 名下物品/信息/档案/负责的待办）、按位置（空间卡片 → 空间详细页）。
// 分段选择与上次查看的成员都记本机；家记页本体零改动（仅 P0-③ 为其加 space 参数入口）。
const pi = require('../../utils/person-index');
const home = require('../../utils/home-store');
const gift = require('../../utils/gift-store');
const lottery = require('../../utils/lottery-store');
const schedule = require('../../utils/schedule-store');
const bill = require('../../utils/bill-store');
const store = require('../../utils/store');
const fkeys = require('../../utils/family-keys');

// 分段记忆 / 成员记忆（本机 key，与 private-notice dismissed 同款惯例）
const VIEW_KEY = 'jiashi_inventory_view_v1';
const MEMBER_KEY = 'jiashi_inventory_member_v1';

// 条目类型 → 展示标签 / 原页面路由（点条目进原模块处理，不在盘点页内改数据）
// 档案 5 键由投影层 ARCHIVE_CATEGORY 派发（单源）；禁止在本文件重写档案键，
// 且 ARCHIVE_CATEGORY 永不添加 item/info 键（会静默覆盖下面两个页面自有值）。
const KIND_LABEL = Object.assign({ item: '物品', info: '信息' }, pi.ARCHIVE_CATEGORY);
// 档案分区副标题（WXML sec-sub 数据驱动，同一单源）
const ARCHIVE_CAT_TEXT = Object.keys(pi.ARCHIVE_CATEGORY).map(function (k) { return pi.ARCHIVE_CATEGORY[k]; }).join(' / ');
const KIND_ROUTE = {
  item: '/pages/jiacang/jiacang', info: '/pages/jiacang/jiacang',
  gift: '/pages/archive-gift/archive-gift', lottery: '/pages/archive-lottery/archive-lottery',
  course: '/pages/archive-schedule/archive-schedule', bill: '/pages/archive-bills/archive-bills',
  birthday: '/pages/archive-birthday/archive-birthday',
};

function readKey(key) {
  try { return wx.getStorageSync(key) || ''; } catch (e) { return ''; }
}
function writeKey(key, val) {
  try { wx.setStorageSync(key, val); } catch (e) {}
}
function fmtDate(ts) {
  const t = Number(ts) || 0;
  if (!t) return '';
  const d = new Date(t);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

// 子分类 chips（只含当前集合里出现过的分类，空值归「未分类」，按数量降序）
function catChipsOf(entries, active) {
  const map = {};
  (entries || []).forEach(function (e) {
    const c = (e && e.category) || '未分类';
    map[c] = (map[c] || 0) + 1;
  });
  return Object.keys(map).map(function (c) {
    return { cat: c, n: map[c], active: c === active };
  }).sort(function (a, b) { return b.n - a.n || (a.cat < b.cat ? -1 : 1); });
}

Page({
  data: {
    loading: true,
    loadError: '',
    demoMode: false,
    // 主视角
    view: 'person',
    // 按人视图
    personChips: [],
    activeMember: '',
    activeName: '',
    summaryText: '',
    archiveCatText: ARCHIVE_CAT_TEXT,
    itemSpaceChips: [],
    itemCatChips: [], infoCatChips: [], archiveCatChips: [],
    activeItemCat: '', activeInfoCat: '', activeArchiveCat: '',
    ctxSpace: '',
    ctxText: '',
    pItems: [], pInfos: [], pArchives: [], pTasks: [],
    secCounts: { item: 0, info: 0, archive: 0, task: 0 },
    emptyPerson: false,
    // 按位置视图
    totals: { item: 0, info: 0, archive: 0 },
    spaceCards: [],
    composeText: '',
    // 空间详细页（页内二级视图）
    spaceOpen: false,
    d: null,
  },

  onLoad(options) {
    this._index = null;
    this._members = [];
    this._meId = '';
    this._entryReq = 0;
    const opt = options || {};
    this.setData({ demoMode: !!store.isDemoMode() });
    // 入口参数：从家庭页成员卡「盘点 ›」→ 固定落该成员；从空间详细页跳转 → view=space / space=xx
    if (opt.view === 'space') this._initView = 'space';
    else if (opt.view === 'person') this._initView = 'person';
    if (opt.memberId) this._initMember = decodeURIComponent(opt.memberId);
    if (opt.space) this._initSpace = decodeURIComponent(opt.space);
    this.load();
  },

  onShow() {
    // 从原模块页返回时刷新（成员/条目可能被改动）；首次由 onLoad 触发，避免重复请求。
    if (this._loadedOnce) this.load();
  },

  load() {
    const self = this;
    const ctx = fkeys.readCtx() || {};
    const epoch = fkeys.currentEpoch();
    this._epoch = epoch;
    const req = (this._entryReq = (this._entryReq || 0) + 1);
    this.setData({ loading: true, loadError: '' });

    const pick = function (r) { return (r && Array.isArray(r.data)) ? r.data : []; };

    const membersP = store.listMembersDetail().then(function (r) { return { members: pick(r), error: r && r.error }; });
    const homeP = home.createStore().list({ familyId: ctx.familyId }).then(function (r) { return { homeItems: pick(r), error: r && r.error }; });
    const giftP = gift.createStore().list({ familyId: ctx.familyId }).then(function (r) { return { gifts: pick(r), error: r && r.error }; });
    const lotP = lottery.createStore().list().then(function (r) { return { lotteries: pick(r), error: r && r.error }; });
    const schP = schedule.listCourses({ familyId: ctx.familyId }).then(function (r) { return { schedules: pick(r), error: r && r.error }; });
    const billP = bill.listBills({ familyId: ctx.familyId }).then(function (r) { return { bills: pick(r), error: r && r.error }; });
    const taskP = store.createTaskStore().list().then(function (r) { return { tasks: pick(r), error: r && r.error }; });

    Promise.all([membersP, homeP, giftP, lotP, schP, billP, taskP]).then(function (arr) {
      if (self._epoch !== epoch || self._entryReq !== req) return;
      const r0 = arr[0];
      if (r0.error) {
        self.setData({ loading: false, loadError: (r0.error && r0.error.message) || '加载失败' });
        return;
      }
      const members = r0.members;
      const me = members.filter(function (m) { return m.isMe; })[0];
      const meId = (me && me.id) || ctx.meId || '';
      self._members = members;
      self._meId = meId;

      const index = pi.buildInventoryIndex({
        meId: meId,
        members: members,
        homeItems: arr[1].homeItems,
        gifts: arr[2].gifts,
        lotteries: arr[3].lotteries,
        schedules: arr[4].schedules,
        bills: arr[5].bills,
        tasks: arr[6].tasks,
      });
      self._index = index;
      // 数据告警：家藏以外的档案源失败时降级为空集（不影响家藏主体），仅提示一次。
      const softErr = [arr[1], arr[2], arr[3], arr[4], arr[5], arr[6]].filter(function (x) { return x && x.error; }).length;
      self._softWarn = softErr > 0;

      self._loadedOnce = true;
      // 初始视角：入口参数 > 本机记忆 > 默认按人
      let view = self._initView || readKey(VIEW_KEY) || 'person';
      if (view !== 'space' && view !== 'person') view = 'person';
      self._initView = null;
      // 初始成员：入口参数 > 本机记忆 > 自己
      let member = self._initMember || readKey(MEMBER_KEY) || meId;
      const inList = index.members.some(function (g) { return g.id === member; });
      if (!inList) member = meId;
      self._initMember = null;
      const initSpace = self._initSpace;
      self._initSpace = null;

      self.setData({ loading: false, view: view, activeMember: member, ctxSpace: '' });
      self._resetCatFilters();
      self._renderPerson();
      self._renderSpaces();
      if (view === 'space' && initSpace) {
        // 带空间进入：直接打开该空间详细页
        self.openSpaceByName(initSpace);
      }
    }).catch(function () {
      if (self._epoch !== epoch || self._entryReq !== req) return;
      self.setData({ loading: false, loadError: '加载失败，请重试' });
    });
  },

  // ---------- 按人视图 ----------

  _renderPerson() {
    const index = this._index;
    if (!index) return;
    const active = this.data.activeMember || (this._meId || '');
    const all = index.members.concat([index.familyGroup, index.goneGroup]);
    const chips = all.filter(function (g) {
      if (!g) return false;
      if (g.id === pi.GONE_ID) return g.counts.item + g.counts.info + g.counts.archive > 0; // 已离开成员有内容才露
      return true;
    }).map(function (g) {
      const n = g.counts.item + g.counts.info + g.counts.archive;
      return {
        id: g.id, name: g.name, first: (g.name || '?').charAt(0),
        color: g.color || '#8f9bb3', avatarUrl: (g._avatarUrl || ''),
        n: n, isSpecial: !!g.isSpecial,
      };
    });
    const g = all.filter(function (x) { return x && x.id === active; })[0] || index.familyGroup;

    // 物品区空间 chips（页内过滤，只影响物品区）
    const spaceMap = {};
    g.items.forEach(function (e) { const sp = e.space || '其他'; spaceMap[sp] = (spaceMap[sp] || 0) + 1; });
    const ctxSpace = this.data.ctxSpace || '';
    const spaceChips = Object.keys(spaceMap).map(function (sp) {
      return { space: sp, n: spaceMap[sp], active: ctxSpace ? sp === ctxSpace : false };
    }).sort(function (a, b) { return b.n - a.n; });

    // 子分类 chips（与空间筛选正交；chips 计数取该分区全集，点选就地过滤、再点取消）
    const activeItemCat = this.data.activeItemCat || '';
    const activeInfoCat = this.data.activeInfoCat || '';
    const activeArchiveCat = this.data.activeArchiveCat || '';
    const itemCatChips = catChipsOf(g.items, activeItemCat);
    const infoCatChips = catChipsOf(g.infos, activeInfoCat);
    const archiveCatChips = catChipsOf(g.archives, activeArchiveCat);
    const inCat = function (e, cat) { return !cat || ((e.category || '未分类') === cat); };

    const sec = { item: 0, info: 0, archive: 0, task: 0 };
    const items = g.items.filter(function (e) {
      if (ctxSpace && (e.space || '其他') !== ctxSpace) return false;
      if (!inCat(e, activeItemCat)) return false;
      sec.item++; return true;
    }).map(this._entryView.bind(this));
    const infos = g.infos.filter(function (e) {
      if (ctxSpace && (e.space || '其他') !== ctxSpace) return false;
      if (!inCat(e, activeInfoCat)) return false;
      sec.info++; return true;
    }).map(this._entryView.bind(this));
    // 档案无空间字段：带空间上下文时隐藏并提示（口径与预览一致）
    const archives = ctxSpace ? [] : g.archives.filter(function (e) {
      if (!inCat(e, activeArchiveCat)) return false;
      sec.archive++; return true;
    }).map(this._entryView.bind(this));
    const tasks = g.tasks.map(function (t) {
      return { id: t.id, title: t.title, dueText: fmtDate(t.dueAt), kind: t.kind, route: '/pages/detail/detail?id=' + encodeURIComponent(t.id) };
    });
    sec.task = g.tasks.length;

    const emptyPerson = sec.item + sec.info + sec.archive + sec.task === 0;
    let summaryText;
    if (ctxSpace) {
      summaryText = '已按「' + ctxSpace + '」筛选：物品 ' + sec.item + ' · 信息 ' + sec.info + (sec.archive ? ' · 档案 ' + sec.archive : '') + '（档案不在空间内，已隐藏）';
    } else if (g.id === pi.FAMILY_ID) {
      summaryText = '全家共有 ' + (g.counts.item + g.counts.info + g.counts.archive) + ' 件 · 另有 ' + g.counts.task + ' 件事由家人负责';
    } else if (g.id === pi.GONE_ID) {
      summaryText = '已离开成员名下 ' + (g.counts.item + g.counts.info + g.counts.archive) + ' 件，可在家记改归属';
    } else {
      summaryText = '属于 ' + g.name + ' 的 ' + (g.counts.item + g.counts.info + g.counts.archive) + ' 件：物品 ' + g.counts.item + ' · 信息 ' + g.counts.info + ' · 档案 ' + g.counts.archive + ' · 负责 ' + g.counts.task + ' 件事';
    }
    this.setData({
      personChips: chips,
      activeMember: g.id,
      activeName: g.name,
      summaryText: summaryText,
      itemSpaceChips: spaceChips,
      itemCatChips: itemCatChips,
      infoCatChips: infoCatChips,
      archiveCatChips: archiveCatChips,
      pItems: items, pInfos: infos, pArchives: archives, pTasks: tasks,
      secCounts: sec,
      emptyPerson: emptyPerson,
    });
    writeKey(MEMBER_KEY, g.id);
  },

  // 条目 → 展示对象（路由 / 标签 / 副文案全部在此算好，WXML 不做逻辑）
  _entryView(e) {
    let sub = '';
    if (e.kind === 'item' || e.kind === 'info') {
      sub = (e.space ? e.space : '未设空间') + (e.position ? ' · ' + e.position : '');
    } else if (e.kind === 'gift') {
      sub = (e.meta.giver ? e.meta.giver + ' · ' : '') + (e.meta.date || '');
    } else if (e.kind === 'lottery') {
      sub = [e.meta.statusLabel, e.meta.date].filter(Boolean).join(' · ');
    } else if (e.kind === 'course') {
      sub = [e.meta.weekdayLabel, e.meta.periodLabel, e.meta.room, e.meta.teacher].filter(Boolean).join(' · ');
    } else if (e.kind === 'bill') {
      sub = [e.meta.billTypeLabel, e.meta.nextDate, e.meta.statusLabel].filter(Boolean).join(' · ');
    } else if (e.kind === 'birthday') {
      sub = [e.meta.relation, fmtDate(e.dueAt)].filter(Boolean).join(' · ');
    }
    return {
      id: e.id, kind: e.kind, kindLabel: KIND_LABEL[e.kind] || '条目',
      title: e.title, sub: sub,
      matchedByName: !!e.matchedByName,
      dueText: fmtDate(e.dueAt),
      route: (KIND_ROUTE[e.kind] || '/pages/jiacang/jiacang'),
    };
  },

  switchView(e) {
    const v = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.view;
    if (v !== 'person' && v !== 'space') return;
    if (v === this.data.view) return;
    writeKey(VIEW_KEY, v);
    if (v === 'space') this.setData({ view: 'space', spaceOpen: false, ctxSpace: '' });
    else { this._resetCatFilters(); this.setData({ view: 'person', ctxSpace: '' }); this._renderPerson(); }
  },

  pickMember(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id || id === this.data.activeMember) return;
    this.setData({ activeMember: id, ctxSpace: '' });
    this._resetCatFilters();
    this._renderPerson();
  },

  pickSpaceChip(e) {
    const sp = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.space;
    if (!sp) return;
    // 点已选中的 chip = 取消该空间过滤（回到全部）
    const cur = this.data.ctxSpace;
    this.setData({ ctxSpace: cur === sp ? '' : sp });
    this._renderPerson();
  },

  // 子分类 chips（按人视图）：点选就地过滤、再点取消；换成员 / 切视角 / 重进时重置
  pickCatChip(e) {
    const ds = e && e.currentTarget && e.currentTarget.dataset;
    if (!ds) return;
    const cat = ds.cat || '';
    const sec = ds.sec;
    if (sec === 'item') this.setData({ activeItemCat: this.data.activeItemCat === cat ? '' : cat });
    else if (sec === 'info') this.setData({ activeInfoCat: this.data.activeInfoCat === cat ? '' : cat });
    else if (sec === 'archive') this.setData({ activeArchiveCat: this.data.activeArchiveCat === cat ? '' : cat });
    else return;
    this._renderPerson();
  },

  _resetCatFilters() {
    this.setData({ activeItemCat: '', activeInfoCat: '', activeArchiveCat: '' });
  },

  clearCtxSpace() {
    this.setData({ ctxSpace: '' });
    this._renderPerson();
  },

  openEntry(e) {
    const route = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.route;
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!route) return;
    const url = (route === '/pages/detail/detail' && id) ? route + '?id=' + encodeURIComponent(id) : route;
    wx.navigateTo({ url: url });
  },

  // ---------- 按位置视图 ----------

  _renderSpaces() {
    const index = this._index;
    if (!index) return;
    const colorMap = home._spaceColorMap || {};
    const existing = index.spaces || [];
    // 空空间（词表里有、暂无条目）弱化显示，提醒补录
    const present = {};
    existing.forEach(function (s) { present[s.space] = true; });
    const emptySpaces = home.allSpaces().filter(function (s) { return !present[s] && s !== '其他'; });
    const spaceIcon = home.spaceIconView;
    const cards = existing.map(function (s) {
      const ic = spaceIcon(s.space);
      const owners = (s.byOwner || []).slice(0, 2).map(function (o) { return o.name + ' ' + o.n; });
      const rest = (s.byOwner || []).length - 2;
      return {
        space: s.space, count: s.count,
        char: ic.char, bg: ic.bg, fg: ic.fg,
        ownerText: owners.join(' · ') + (rest > 0 ? ' · 等' + (rest + 2) + '组' : ''),
        empty: false,
      };
    }).concat(emptySpaces.map(function (s) {
      const ic = spaceIcon(s);
      return { space: s, count: 0, char: ic.char, bg: ic.bg, fg: ic.fg, ownerText: '还没有登记东西', empty: true };
    })).sort(function (a, b) { return b.count - a.count; });

    const t = index.totals || {};
    // 全家分类构成（只展示不下钻，口径与 22:20 确认一致）
    const all = index.members.concat([index.familyGroup, index.goneGroup]);
    const itemMap = {}, infoMap = {}, archMap = {};
    all.forEach(function (g) {
      g.items.forEach(function (e) { const c = e.category || '未分类'; itemMap[c] = (itemMap[c] || 0) + 1; });
      g.infos.forEach(function (e) { const c = e.category || '未分类'; infoMap[c] = (infoMap[c] || 0) + 1; });
      g.archives.forEach(function (e) { const c = e.category || '未分类'; archMap[c] = (archMap[c] || 0) + 1; });
    });
    const fmtMap = function (map) {
      return Object.keys(map).map(function (k) { return [k, map[k]]; })
        .sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); })
        .map(function (x) { return x[0] + ' ' + x[1]; }).join(' · ');
    };
    const parts = [];
    if (t.item) parts.push('物品：' + fmtMap(itemMap));
    if (t.info) parts.push('信息：' + fmtMap(infoMap));
    if (t.archive) parts.push('档案：' + fmtMap(archMap));
    this.setData({
      totals: { item: t.item || 0, info: t.info || 0, archive: t.archive || 0 },
      spaceCards: cards,
      composeText: parts.join('　'),
    });
  },

  openSpace(e) {
    const sp = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.space;
    const empty = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.empty;
    if (!sp || empty) return;
    this.openSpaceByName(sp);
  },

  openSpaceByName(sp) {
    const index = this._index;
    if (!index) return;
    const detail = pi.spaceDetailOf(index, sp);
    if (!detail.count) return;
    this.setData({
      spaceOpen: true,
      activeDetailGroup: 'all',
      activeDetailCatItem: '', activeDetailCatInfo: '',
      d: { space: sp },
    });
    this._renderDetail();
  },

  // 空间详细页渲染：归属（activeDetailGroup）× 子分类（activeDetailCatItem/Info）双维过滤，
  // 全部由 detail 重投影派生，保证筛选叠加后计数一致
  _renderDetail() {
    const self = this;
    const index = this._index;
    const d = this.data.d;
    if (!index || !d) return;
    const detail = pi.spaceDetailOf(index, d.space);
    if (!detail.count) return;
    const ic = home.spaceIconView(d.space);
    const gid = this.data.activeDetailGroup || 'all';
    const catItem = this.data.activeDetailCatItem || '';
    const catInfo = this.data.activeDetailCatInfo || '';
    // 归属分布条（线段比例，WXML 不能算术 → 全部预算好；「全家/已离开」图例不可点）
    const clickable = function (id) { return id !== pi.FAMILY_ID && id !== pi.GONE_ID; };
    const distSegs = detail.dist.map(function (dd) {
      return { id: dd.id, name: dd.name, n: dd.n, pct: Math.round((dd.n / detail.count) * 100), bg: self._groupBg(dd.id), clickable: clickable(dd.id) };
    });
    const chips = [{ id: 'all', name: '全部', n: detail.count, active: gid === 'all' }].concat(
      detail.dist.map(function (dd) {
        return { id: dd.id, name: dd.name, n: dd.n, active: dd.id === gid };
      })
    );
    const allEntriesOf = function (groups) {
      const out = [];
      (groups || []).forEach(function (g) { g.entries.forEach(function (e) { out.push(e); }); });
      return out;
    };
    const keepGroup = function (gs) { return gid === 'all' ? gs : gs.filter(function (g) { return g.id === gid; }); };
    const itemCatChips = [{ cat: '', name: '全部', n: detail.item, active: !catItem }].concat(catChipsOf(allEntriesOf(detail.itemGroups), catItem));
    const infoCatChips = [{ cat: '', name: '全部', n: detail.info, active: !catInfo }].concat(catChipsOf(allEntriesOf(detail.infoGroups), catInfo));
    this.setData({
      d: {
        space: d.space, count: detail.count, itemN: detail.item, infoN: detail.info,
        char: ic.char, bg: ic.bg, fg: ic.fg,
        distSegs: distSegs, chips: chips,
        itemCatChips: itemCatChips, infoCatChips: infoCatChips,
        itemGroups: this._detailGroups(keepGroup(detail.itemGroups), catItem),
        infoGroups: this._detailGroups(keepGroup(detail.infoGroups), catInfo),
      },
    });
  },

  _groupBg(gid) {
    const index = this._index;
    const list = (index.members || []).concat([index.familyGroup, index.goneGroup]);
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === gid) return list[i].color || (gid === pi.FAMILY_ID ? '#8f9bb3' : '#c3cad8');
    }
    return '#8f9bb3';
  },

  _detailGroups(groups, cat) {
    const self = this;
    return (groups || []).map(function (g) {
      const entries = cat ? g.entries.filter(function (e) { return ((e.category || '未分类') === cat); }) : g.entries;
      return {
        id: g.id, name: g.name,
        first: (g.name || '?').charAt(0),
        color: self._groupBg(g.id),
        clickable: g.id !== pi.FAMILY_ID && g.id !== pi.GONE_ID,
        entries: entries.map(self._entryView.bind(self)),
      };
    }).filter(function (g) { return !cat || g.entries.length > 0; });
  },

  closeSpace() {
    this.setData({ spaceOpen: false, d: null, activeDetailGroup: 'all', activeDetailCatItem: '', activeDetailCatInfo: '' });
  },

  pickDetailGroup(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id || !this.data.d) return;
    this.setData({ activeDetailGroup: id });
    this._renderDetail();
  },

  // 空间详细页子分类 chips（物品 / 信息各自独立）：cat 空 = 全部
  pickDetailCat(e) {
    const ds = e && e.currentTarget && e.currentTarget.dataset;
    if (!ds || !this.data.d) return;
    const cat = ds.cat || '';
    if (ds.sec === 'item') this.setData({ activeDetailCatItem: cat });
    else if (ds.sec === 'info') this.setData({ activeDetailCatInfo: cat });
    else return;
    this._renderDetail();
  },

  // 空间详细页 → 按人（带空间上下文，双向闭环）；守卫：全家共有 / 已离开成员不可跳
  goPersonFromDetail(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id || id === pi.FAMILY_ID || id === pi.GONE_ID) return;
    const space = this.data.d && this.data.d.space;
    writeKey(VIEW_KEY, 'person');
    writeKey(MEMBER_KEY, id);
    this.setData({ view: 'person', spaceOpen: false, d: null, activeMember: id, ctxSpace: space || '' });
    this._resetCatFilters();
    this._renderPerson();
  },

  onLegendTap(e) { this.goPersonFromDetail(e); },

  onGroupTap(e) { this.goPersonFromDetail(e); },

  // 空间详细页 → 家记（带空间筛选；P0-③ 家记页支持 space 参数）
  goJiacangSpace() {
    const space = this.data.d && this.data.d.space;
    if (!space) return;
    wx.navigateTo({ url: '/pages/jiacang/jiacang?space=' + encodeURIComponent(space) });
  },

  onPullDownRefresh() {
    this.load();
    wx.stopPullDownRefresh();
  },
});

// 供测试单源守卫：KIND_LABEL 档案键须与投影层 ARCHIVE_CATEGORY 逐字一致
module.exports = { KIND_LABEL, ARCHIVE_CAT_TEXT };
