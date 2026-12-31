const store = require('../../utils/store');
const due = require('../../utils/due');
const taskAvatar = require('../../utils/task-avatar');
const overdueUtil = require('../../utils/overdue');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const TABS = [
  { key: 'todo', label: '待我处理' },
  { key: 'wait_other', label: '等对方' },
  { key: 'follow_up', label: '需跟进' },
  { key: 'done', label: '已完成' },
];
const STATE_LABEL = { pending: '待接下', active: '进行中', done: '已完成', declined: '已婉拒' };
const STATE_CLASS = { pending: 'tag-amber', active: 'tag-blue', done: 'tag-green', declined: 'tag-gray' };
const TIME_CHIPS = [
  { key: 'all', label: '全部' },
  { key: 'overdue', label: '逾期' },
  { key: 'today', label: '今天' },
  { key: 'later', label: '稍后' },
  { key: 'none', label: '未安排' },
];

// 时间维度统一分桶：以 isOverdue（dueAt <= now）为唯一逾期基准，
// 避免「今天已过时刻」同时落进「已逾期」汇总与「今天」chip 造成双口径数字打架。
function bucketOf(t, nowTs) {
  if (!t || !t.dueAt) return 'none';
  const ts = nowTs || Date.now();
  if (overdueUtil.isOverdue(t, ts)) return 'overdue';
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  const endToday = d.getTime() + 86400000;
  if (t.dueAt < endToday) return 'today';
  return 'later';
}

// 汇总与 chips 计数只随状态 tab（active 集合）变化，不随另一维 chip 交叉重算，避免参照系漂移。
function deriveFacets(active, nowTs, selectedWho) {
  const ts = nowTs || Date.now();
  const total = active.length;
  const odList = active.filter(function (t) { return overdueUtil.isOverdue(t, ts); });
  let maxDays = -1;
  odList.forEach(function (t) {
    const d = overdueUtil.overdueDays(t, ts);
    if (d > maxDays) maxDays = d;
  });
  const counts = { overdue: 0, today: 0, later: 0, none: 0 };
  active.forEach(function (t) { counts[bucketOf(t, ts)]++; });
  const timeChips = TIME_CHIPS.map(function (c) {
    return { key: c.key, label: c.label, count: c.key === 'all' ? total : counts[c.key] };
  });

  const whoMap = {};
  active.forEach(function (t) {
    const w = t.assignee || '未指定';
    whoMap[w] = (whoMap[w] || 0) + 1;
  });
  const names = Object.keys(whoMap).sort(function (a, b) {
    if (a === '未指定') return 1;
    if (b === '未指定') return -1;
    if (whoMap[b] !== whoMap[a]) return whoMap[b] - whoMap[a];
    return a.localeCompare(b);
  });
  const picked = names.slice(0, 4);
  // 当前已选成员若掉出前 4（数据刷新后条数变化），追加保留避免选中态不可见。
  if (selectedWho && selectedWho !== 'all' && whoMap[selectedWho] && picked.indexOf(selectedWho) < 0) {
    picked.push(selectedWho);
  }
  const whoChips = [{ key: 'all', label: '全部', count: total }].concat(picked.map(function (w) {
    return { key: w, label: w, count: whoMap[w] };
  }));

  // 来源维度（家庭档案派生待办）：仅当存在档案来源任务时才出现第三行 chips
  const archiveCount = active.filter(function (t) { return archiveLink.isArchiveTask(t); }).length;
  const srcChips = archiveCount > 0 ? [
    { key: 'all', label: '全部', count: total },
    { key: 'archive', label: '档案', count: archiveCount },
  ] : [];

  return {
    srcChips: srcChips,
    summary: {
      total: total,
      overdue: odList.length,
      maxDays: maxDays,
      maxText: maxDays >= 0 ? maxDays + '天' : '—',
    },
    timeChips: timeChips,
    whoChips: whoChips,
  };
}

Page({
  data: {
    tabs: TABS, activeTab: 'todo', viewState: 'loading', groups: [], allTasks: [],
    summary: { total: 0, overdue: 0, maxDays: -1, maxText: '—' },
    timeChips: [], whoChips: [], srcChips: [], timeChip: 'all', whoChip: 'all', srcChip: 'all', todayLine: '',
    // 折叠态：更早未处理（逾期 >7 天）与已婉拒默认收起，避免旧账铺满主列表。
    expandedOlder: false, expandedDeclined: false,
  },

  onLoad() {
    // 头像加载失败按页实例记录；onShow 重拉时保留，避免过期签名 URL 反复裂图。
    this._failedAvatars = {};
    // 首屏由 onLoad 拉取，紧随的首次 onShow 跳过，避免冷启动重复请求；从详情页返回时 onShow 正常刷新。
    this._skipFirstShow = true;
    this.load();
  },
  onShow() {
    if (this._skipFirstShow) {
      this._skipFirstShow = false;
      return;
    }
    this.load();
  },
  onPullDownRefresh() { this.load(); wx.stopPullDownRefresh(); },

  load() {
    const self = this;
    // 成员接口失败不阻塞主列表：与首页 / 创建页一致降级为空，头像走首字兜底。
    const membersP = store.listMembers().catch(function () { return []; });
    return Promise.all([taskStore.list(), membersP]).then(pair => {
      const result = pair[0];
      if (result.error) {
        if (!store.guardError(result.error)) self.setData({ viewState: 'error' });
        return;
      }
      const members = pair[1] || [];
      // 供 applyFilter() 在切换 tab 时复用；与首页 self._members 范式一致。
      self._members = members;
      const all = result.data || [];
      const counts = { todo: 0, wait_other: 0, follow_up: 0, done: 0 };
      all.forEach(function (t) { if (counts[t.viewType] !== undefined) counts[t.viewType]++; });
      const tabs = TABS.map(function (t) {
        return { key: t.key, label: t.label, count: counts[t.key] };
      });
      self.setData({ allTasks: all, tabs: tabs, viewState: 'ready', todayLine: due.toDateLine(Date.now()) });
      self.applyFilter();
    }).catch(function () {
      self.setData({ viewState: 'error' });
    });
  },

  switchTab(e) {
    this.setData({ activeTab: e.currentTarget.dataset.key });
    this.applyFilter();
  },

  applyFilter() {
    const self = this;
    const members = this._members || [];
    const key = this.data.activeTab;
    const timeChip = this.data.timeChip || 'all';
    const whoChip = this.data.whoChip || 'all';
    const srcChip = this.data.srcChip || 'all';
    const nowTs = Date.now();
    const active = this.data.allTasks.filter(function (t) { return t.viewType === key; });
    // 已婉拒不算「待处理」：汇总与双维 chips 均基于排除已婉拒的主集合，保证计数=可见条数、各桶之和=全部。
    const liveBase = key === 'done' ? active : active.filter(function (t) { return t.state !== 'declined'; });
    const facets = deriveFacets(liveBase, nowTs, whoChip);

    const matchWho = function (t) { return whoChip === 'all' || (t.assignee || '未指定') === whoChip; };
    const matchTime = function (t) { return timeChip === 'all' || bucketOf(t, nowTs) === timeChip; };
    const matchSrc = function (t) { return srcChip === 'all' || archiveLink.isArchiveTask(t); };

    const mapItem = function (t, bucketKey) {
      const dueText = store.dueTextOf(t);
      const disp = due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText));
      const relLabel = (bucketKey === 'today' && disp.rel === '今天') ? disp.week : disp.combo;
      const av = taskAvatar.of(members, t, self._failedAvatars);
      return {
        id: t.id, title: t.title, assignee: t.assignee || '未指定', demo: !!t.demo,
        avatarUrl: av ? av.avatarUrl : '',
        avatarColor: av ? av.color : '',
        avatarInitial: av ? av.initial : '',
        avatarKey: av ? av.key : '',
        stateLabel: STATE_LABEL[t.state] || t.state,
        stateClass: STATE_CLASS[t.state] || 'tag-gray',
        dueText: dueText, location: t.location || '', repeat: t.repeat || '',
        relLabel: relLabel,
        srcTag: archiveLink.archiveKindTagOf(t) || archiveLink.archiveTagOf(t),
        overdue: overdueUtil.isOverdue(t, nowTs),
      };
    };

    // 已婉拒组：仅在时间 chip 为「全部」时参与展示，避免「逾期 5」与可见条数不符。
    const declinedList = (key === 'done' || timeChip !== 'all')
      ? []
      : active.filter(function (t) { return t.state === 'declined'; }).filter(matchSrc).filter(matchWho);
    const live = (key === 'done' ? active.slice() : active.filter(function (t) { return t.state !== 'declined'; }))
      .filter(matchTime).filter(matchSrc).filter(matchWho);

    const groups = [];
    const pushGroup = function (gKey, label, items, foldable, collapsed, foldHint) {
      if (!items.length) return;
      groups.push({
        key: gKey, label: label, foldable: !!foldable, collapsed: !!collapsed,
        foldHint: foldHint || '', items: items.map(function (t) { return mapItem(t, gKey); }),
      });
    };

    if (key === 'done') {
      // 已完成页保持原 groupByDue 口径与标签。
      store.groupByDue(live).forEach(function (g) {
        if (g.key === 'overdue') {
          const split = overdueUtil.splitOverdue(g.items, nowTs);
          pushGroup('overdue', '已过期', split.recent, false, false);
          pushGroup('overdue_older', '更早未处理', split.older, true, timeChip === 'overdue' ? false : !self.data.expandedOlder,
            '还有 ' + split.older.length + ' 项更早未处理，点开收口或改期');
        } else {
          pushGroup(g.key, g.label, g.items, false, false);
        }
      });
    } else {
      // 活跃页严格按 bucketOf（isOverdue 基准）分四桶，与上方 chips 数字 1:1 对齐。
      const byBucket = { overdue: [], today: [], later: [], none: [] };
      live.forEach(function (t) { byBucket[bucketOf(t, nowTs)].push(t); });
      const byDueAsc = function (a, b) { return (Number(a.dueAt) || 0) - (Number(b.dueAt) || 0); };
      const split = overdueUtil.splitOverdue(byBucket.overdue, nowTs);
      pushGroup('overdue', '已过期', split.recent, false, false);
      pushGroup('overdue_older', '更早未处理', split.older, true, timeChip === 'overdue' ? false : !self.data.expandedOlder,
        '还有 ' + split.older.length + ' 项更早未处理，点开收口或改期');
      pushGroup('today', '今天', byBucket.today.sort(byDueAsc), false, false);
      pushGroup('later', '稍后', byBucket.later.sort(byDueAsc), false, false);
      pushGroup('none', '未安排时间', byBucket.none, false, false);
    }
    if (declinedList.length) {
      pushGroup('declined', '已婉拒', declinedList, true, !self.data.expandedDeclined,
        '已婉拒 ' + declinedList.length + ' 项，不计入逾期（点开查看）');
    }
    this.setData(Object.assign({ groups: groups }, facets));
  },

  tapSummary(e) {
    const k = e.currentTarget.dataset.k;
    if (k === 'total') {
      this.setData({ timeChip: 'all', whoChip: 'all', srcChip: 'all' });
    } else if (k === 'overdue') {
      this.setData({ timeChip: 'overdue', whoChip: 'all', srcChip: 'all' });
    } else {
      return;
    }
    this.applyFilter();
  },

  tapTimeChip(e) {
    this.setData({ timeChip: e.currentTarget.dataset.key || 'all' });
    this.applyFilter();
  },

  tapWhoChip(e) {
    this.setData({ whoChip: e.currentTarget.dataset.key || 'all' });
    this.applyFilter();
  },

  tapSrcChip(e) {
    this.setData({ srcChip: e.currentTarget.dataset.key || 'all' });
    this.applyFilter();
  },

  resetFilter() {
    this.setData({ timeChip: 'all', whoChip: 'all', srcChip: 'all' });
    this.applyFilter();
  },

  // 折叠组（更早未处理 / 已婉拒）：仅切渲染态，不重拉数据。
  toggleGroup(e) {
    const key = e.currentTarget.dataset.key;
    if (key !== 'overdue_older' && key !== 'declined') return;
    const flag = key === 'overdue_older' ? !this.data.expandedOlder : !this.data.expandedDeclined;
    this.setData(key === 'overdue_older' ? { expandedOlder: flag } : { expandedDeclined: flag });
    const groups = (this.data.groups || []).map(function (g) {
      if (g.key !== key) return g;
      return Object.assign({}, g, { collapsed: !g.collapsed });
    });
    this.setData({ groups: groups });
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id });
  },
  // 快捷完成：进详情并拉起完成回执弹层（detail.js action=complete 统一走 this.complete()）。
  tapQuickComplete(e) {
    const id = encodeURIComponent(e.currentTarget.dataset.id || '');
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id + '&action=complete' });
  },
  // 快捷改期：直接进详情页改时间，不带 action 避免触发「请选择新时间」空动作 toast。
  tapQuickReschedule(e) {
    this.goDetail(e);
  },
  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },

  onAssigneeAvatarError(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.key) this._failedAvatars[ds.key] = true;
    if (ds.gi !== undefined && ds.idx !== undefined) {
      this.setData({ ['groups[' + ds.gi + '].items[' + ds.idx + '].avatarUrl']: '' });
    }
  },
});

// 导出纯派生函数供定向单测直接校验（小程序运行时忽略 module.exports）。
module.exports = { bucketOf: bucketOf, deriveFacets: deriveFacets };
