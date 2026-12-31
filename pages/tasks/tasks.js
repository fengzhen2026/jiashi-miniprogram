const store = require('../../utils/store');
const due = require('../../utils/due');
const taskAvatar = require('../../utils/task-avatar');
const remind = require('../../utils/remind');
const overdueUtil = require('../../utils/overdue');
const archiveUtil = require('../../utils/archive');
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
    // 到期提醒横幅（P0 端内）：仅在「进行中」页展示到点未触达的提醒级别。
    remindBanner: null,
    // 折叠态：更早未处理（逾期 >7 天）与已婉拒默认收起，避免旧账铺满主列表。
    expandedOlder: false,
    expandedDeclined: false,
    // 已完成页的历史期次折叠（周期任务只平铺最新一期，更早期次收进折叠组）
    expandedHistory: false,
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
    // 首页横幅 / 空态「查看更早事务」直达时自动展开「更早未处理」，少一次手动点击。
    const autoExpandOlder = options && options.autoExpand === 'older';
    this.setData({
      scope: scope, title: title, sub: SCOPES[scope].sub,
      expandedOlder: autoExpandOlder,
    });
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
      // 已完成页：周期任务按 seriesId 聚合，最新 1 期留在平铺区，更早期次进「历史期次」折叠组。
      const doneSplit = scope === 'done' ? archiveUtil.splitDone(filtered) : null;
      const nowTs = Date.now();
      // 到期提醒（P0 端内）：逐任务评估，产出「到点未触达」的级别清单。
      // 正式模式任务带 remind（row.remind_json 回读）；演示/旧数据无 remind → evaluateTask 返回空，不报错。
      const remindMap = {};
      all.forEach(function (t) { remindMap[t.id] = remind.evaluateTask(t, nowTs); });
      // 横幅：仅「进行中」页展示，聚合全部非完成任务的到点提醒，按触发时间升序。
      const dueReminds = [];
      if (scope === 'unclosed') {
        all.forEach(function (t) {
          const ev = remindMap[t.id];
          if (ev && ev.dueLevels.length) {
            dueReminds.push({ id: t.id, title: t.title, label: ev.dueLevels[0].label, time: ev.dueLevels[0].time });
          }
        });
        dueReminds.sort(function (a, b) { return a.time - b.time; });
      }
      const remindBanner = dueReminds.length ? {
        count: dueReminds.length,
        first: dueReminds[0],
        preview: dueReminds.slice(0, 2).map(function (r) { return r.title + ' · ' + r.label; }).join('；') +
          (dueReminds.length > 2 ? ' 等' : ''),
      } : null;
      const mapItem = function (t, bucketKey) {
        const ev = remindMap[t.id] || { dueLevels: [] };
        const dueText = store.dueTextOf(t);
        const disp = due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText));
        // 组头已是「今天」，桶内不再重复「今天」，但保留周几（如「周六」）。
        const relLabel = (bucketKey === 'today' && disp.rel === '今天') ? disp.week : disp.combo;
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
          archiveTag: '',
          relLabel: relLabel,
          overdue: overdueUtil.isOverdue(t, nowTs),
          // 本条到点未触达的提醒级别（如「前30分钟」「提前1天」），无则空串。
          remindLabel: ev.dueLevels.length ? ev.dueLevels[0].label : '',
        };
      };
      // 已婉拒（终态）不参与逾期分桶：单独成组并默认折叠，避免永久占住「已过期」。
      const declinedList = scope === 'done'
        ? []
        : filtered.filter(function (t) { return t.state === 'declined'; });
      const live = scope === 'done'
        ? doneSplit.current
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
      // 历史期次折叠组（仅已完成页）：默认收起；展开后按系列分组，每组前插一行系列头
      if (doneSplit && doneSplit.archived.length) {
        const histItems = [];
        doneSplit.groups.forEach(function (sg) {
          let monthText = '';
          if (sg.latestDueAt) {
            const hd = new Date(sg.latestDueAt);
            monthText = hd.getFullYear() + '-' + ('0' + (hd.getMonth() + 1)).slice(-2);
          }
          histItems.push({
            id: '_head_' + sg.seriesId,
            isHead: true,
            headTitle: sg.title,
            headMeta: '已归档 ' + sg.count + ' 期' + (monthText ? ' · 最近 ' + monthText : ''),
          });
          sg.items.forEach(function (t) {
            const it = mapItem(t, 'none');
            it.archiveTag = '历史期次';
            histItems.push(it);
          });
        });
        groups.push({
          key: 'history', label: '历史期次', foldable: true, collapsed: !self.data.expandedHistory,
          foldHint: '已归档 ' + doneSplit.archived.length + ' 期（' + doneSplit.groups.length + ' 个周期事项），点开查看',
          count: doneSplit.archived.length,
          items: histItems,
        });
      }
      self.setData({
        viewState: 'ready', groups: groups, count: filtered.length,
        remindBanner: remindBanner,
      });
    });
  },

  onAssigneeAvatarError(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.key) this._failedAvatars[ds.key] = true;
    if (ds.gi !== undefined && ds.idx !== undefined) {
      this.setData({ ['groups[' + ds.gi + '].items[' + ds.idx + '].avatarUrl']: '' });
    }
  },

  // 折叠组（更早未处理 / 已婉拒 / 历史期次）：仅切渲染态，不重拉数据。
  toggleGroup(e) {
    const key = e.currentTarget.dataset.key;
    if (key !== 'overdue_older' && key !== 'declined' && key !== 'history') return;
    const flagKey = key === 'overdue_older' ? 'expandedOlder' : (key === 'declined' ? 'expandedDeclined' : 'expandedHistory');
    const patch = {};
    patch[flagKey] = !this.data[flagKey];
    this.setData(patch);
    const groups = (this.data.groups || []).map(function (g) {
      if (g.key !== key) return g;
      return Object.assign({}, g, { collapsed: !g.collapsed });
    });
    this.setData({ groups: groups });
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id });
  },
  goRemindDetail() {
    const b = this.data.remindBanner;
    if (b && b.first && b.first.id) {
      wx.navigateTo({ url: '/pages/detail/detail?id=' + b.first.id });
    }
  },
  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },
});
