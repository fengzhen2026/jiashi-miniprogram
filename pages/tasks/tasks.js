const store = require('../../utils/store');
const due = require('../../utils/due');
const taskAvatar = require('../../utils/task-avatar');
const taskStore = store.createTaskStore();

// 与跟进页一致的状态标签；declined 在此显式呈现，避免首页「进行中」里出现无标签的婉拒任务。
const STATE_LABEL = { pending: '待接下', active: '进行中', done: '已完成', declined: '已婉拒' };
const STATE_CLASS = { pending: 'tag-amber', active: 'tag-blue', done: 'tag-green', declined: 'tag-gray' };

// scope 与首页概览卡严格一一对应；unclosed 与首页「进行中」同口径（viewType 非 done，含 declined）。
const SCOPES = {
  unclosed: { title: '进行中', sub: '所有未完成的事，按截止时间排列。' },
  done: { title: '已完成', sub: '已经完成的事，按截止时间排列。' },
  pending: { title: '待接下', sub: '还没有人接下的事；已婉拒的不计入。' },
};

Page({
  data: {
    scope: 'unclosed', title: '进行中', sub: '',
    viewState: 'loading', groups: [], count: 0,
  },

  onLoad(options) {
    const key = (options && options.scope) || 'unclosed';
    const scope = SCOPES[key] ? key : 'unclosed';
    let title = SCOPES[scope].title;
    if (options && options.title) {
      try { title = decodeURIComponent(options.title); } catch (e) {}
    }
    // 头像失败记录按页实例保存：onShow 重拉时仍保留，避免过期签名 URL 反复裂图。
    this._failedAvatars = {};
    this.setData({ scope: scope, title: title, sub: SCOPES[scope].sub });
    // 加载统一交给 onShow：生命周期为 onLoad → onShow，避免双入口重复请求；
    // 且 guardError 跳转时不会因 viewState 停在 loading 而永远卡住骨架屏。
  },

  onShow() {
    // 从详情返回时事务状态可能已变（完成 / 接下 / 重新打开），必须整页重算。
    this.load();
  },

  onPullDownRefresh() {
    this.load();
    wx.stopPullDownRefresh();
  },

  load() {
    const self = this;
    Promise.all([taskStore.list(), store.listMembers()]).then((pair) => {
      const result = pair[0];
      if (result.error) {
        if (!store.guardError(result.error)) self.setData({ viewState: 'error' });
        return;
      }
      const members = pair[1] || [];
      const all = result.data || [];
      const scope = self.data.scope;
      const filtered = all.filter(function (t) {
        if (scope === 'done') return t.viewType === 'done';
        if (scope === 'pending') return t.state === 'pending';
        return t.viewType !== 'done';
      });
      const nowTs = Date.now();
      const groups = store.groupByDue(filtered).map(function (g) {
        return {
          key: g.key, label: g.label,
          items: g.items.map(function (t) {
            const dueText = store.dueTextOf(t);
            const disp = due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText));
            // 组头已是「今天」，桶内不再重复「今天」，但保留周几（如「周六」）。
            const relLabel = (g.key === 'today' && disp.rel === '今天') ? disp.week : disp.combo;
            const av = taskAvatar.of(members, t, self._failedAvatars);
            return {
              id: t.id, title: t.title, demo: !!t.demo,
              stateLabel: STATE_LABEL[t.state] || t.state,
              stateClass: STATE_CLASS[t.state] || 'tag-gray',
              assignee: t.assignee || '未指定',
              avatarUrl: av ? av.avatarUrl : '',
              avatarColor: av ? av.color : '',
              avatarInitial: av ? av.initial : '',
              avatarKey: av ? av.key : '',
              dueText: dueText, location: t.location || '', repeat: t.repeat || '',
              relLabel: relLabel,
              overdue: !!(t.dueAt && t.dueAt < nowTs && t.state !== 'done'),
            };
          }),
        };
      });
      self.setData({ viewState: 'ready', groups: groups, count: filtered.length });
    });
  },

  onAssigneeAvatarError(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.key) this._failedAvatars[ds.key] = true;
    if (ds.gi !== undefined && ds.idx !== undefined) {
      this.setData({ ['groups[' + ds.gi + '].items[' + ds.idx + '].avatarUrl']: '' });
    }
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id });
  },
  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },
});
