const store = require('../../utils/store');
const due = require('../../utils/due');
const taskAvatar = require('../../utils/task-avatar');
const overdueUtil = require('../../utils/overdue');
const taskStore = store.createTaskStore();

const TABS = [
  { key: 'todo', label: '待我处理' },
  { key: 'wait_other', label: '等对方' },
  { key: 'follow_up', label: '需跟进' },
  { key: 'done', label: '已完成' },
];
const STATE_LABEL = { pending: '待接下', active: '进行中', done: '已完成', declined: '已婉拒' };
const STATE_CLASS = { pending: 'tag-amber', active: 'tag-blue', done: 'tag-green', declined: 'tag-gray' };

Page({
  data: {
    tabs: TABS, activeTab: 'todo', viewState: 'loading', groups: [], allTasks: [],
    // 折叠态：更早未处理（逾期 >7 天）与已婉拒默认收起，避免旧账铺满主列表。
    expandedOlder: false, expandedDeclined: false,
  },

  onLoad() {
    // 头像加载失败按页实例记录；onShow 重拉时保留，避免过期签名 URL 反复裂图。
    this._failedAvatars = {};
    this.load();
  },
  onShow() { this.load(); },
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
      self.setData({ allTasks: all, tabs: tabs, viewState: 'ready' });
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
    const nowTs = Date.now();
    const filtered = this.data.allTasks.filter(function (t) { return t.viewType === key; });
    const mapItem = function (t, bucketKey) {
      const dueText = store.dueTextOf(t);
      const disp = due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText));
      // 组头已是「今天」，桶内的「今天」不再重复，但保留周几；
      //「已过期」桶用「逾期N天」补充欠账天数，周几按窗口衰减。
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
        overdue: overdueUtil.isOverdue(t, nowTs),
      };
    };
    // 与「进行中」页同口径：已婉拒单独成组折叠，已过期拆「近 7 天展开 + 更早折叠」。
    const declinedList = key === 'done'
      ? []
      : filtered.filter(function (t) { return t.state === 'declined'; });
    const live = key === 'done'
      ? filtered
      : filtered.filter(function (t) { return t.state !== 'declined'; });
    const groups = [];
    store.groupByDue(live).forEach(function (g) {
      if (g.key === 'overdue') {
        const split = overdueUtil.splitOverdue(g.items, nowTs);
        if (split.recent.length) {
          groups.push({ key: 'overdue', label: '已过期', foldable: false, collapsed: false, foldHint: '', items: split.recent.map(function (t) { return mapItem(t, 'overdue'); }) });
        }
        if (split.older.length) {
          groups.push({
            key: 'overdue_older', label: '更早未处理', foldable: true, collapsed: !self.data.expandedOlder,
            foldHint: '还有 ' + split.older.length + ' 项更早未处理，点开收口或改期',
            items: split.older.map(function (t) { return mapItem(t, 'overdue'); }),
          });
        }
        return;
      }
      groups.push({ key: g.key, label: g.label, foldable: false, collapsed: false, foldHint: '', items: g.items.map(function (t) { return mapItem(t, g.key); }) });
    });
    if (declinedList.length) {
      groups.push({
        key: 'declined', label: '已婉拒', foldable: true, collapsed: !self.data.expandedDeclined,
        foldHint: '已婉拒 ' + declinedList.length + ' 项，不计入逾期（点开查看）',
        items: declinedList.map(function (t) { return mapItem(t, 'none'); }),
      });
    }
    this.setData({ groups: groups });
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
  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },

  onAssigneeAvatarError(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.key) this._failedAvatars[ds.key] = true;
    if (ds.gi !== undefined && ds.idx !== undefined) {
      this.setData({ ['groups[' + ds.gi + '].items[' + ds.idx + '].avatarUrl']: '' });
    }
  },
});
