const store = require('../../utils/store');
const due = require('../../utils/due');
const taskAvatar = require('../../utils/task-avatar');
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
    const groups = store.groupByDue(filtered).map(function (g) {
      return {
        key: g.key, label: g.label,
        items: g.items.map(function (t) {
          const dueText = store.dueTextOf(t);
          const disp = due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText));
          // 组头已是「今天」，桶内不再重复「今天」，但保留周几。
          const relLabel = (g.key === 'today' && disp.rel === '今天') ? disp.week : disp.combo;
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
            // 组头已是「今天」，桶内的「今天」不再重复，但保留周几；
            //「已过期」桶用「逾期N天」补充欠账天数，周几按窗口衰减。
            relLabel: relLabel,
            overdue: !!(t.dueAt && t.dueAt < nowTs && t.state !== 'done'),
          };
        }),
      };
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
