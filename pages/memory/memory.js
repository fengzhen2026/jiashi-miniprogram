const store = require('../../utils/store');
const relationStore = require('../../utils/relation-store');
const metrics = require('../../utils/memory-metrics');

const TAG_CLASS = {
  person: 'tag-blue',
  place: 'tag-green',
  prefer: 'tag-purple',
};

function safeMetrics(fn) {
  try { fn(metrics); } catch (e) { /* 指标永不阻塞主流程 */ }
}

Page({
  data: {
    filters: [
      { key: 'all', label: '全部' },
      { key: 'person', label: '人物' },
      { key: 'place', label: '地点' },
      { key: 'prefer', label: '偏好' },
    ],
    activeFilter: 'all',
    mainTab: 'mem',
    all: [],
    items: [],
    memoryRows: [],
    relRows: [],
    weakRows: [],
    weakExpanded: false,
    relTotal: 0,
    weakTotal: 0,
    placeSummaries: [],
    unlinked: [],
    viewSheetOpen: false,
    p1Unlocked: false,
    p2Unlocked: false,
    lockedTip: '',
    drawer: null,
    trail: [],
    memEmpty: false,
  },

  _memAll: [],
  _relAll: [],
  _weakAll: [],
  _placeAll: [],
  _unlinkedAll: [],
  _graph: null,
  _trailKeys: [],
  _tabInited: false,

  onLoad() {
    this._skipNextShow = true;
    this.load();
  },
  onShow() {
    if (this._skipNextShow) { this._skipNextShow = false; return; }
    this.load();
  },

  load() {
    const self = this;
    const deps = {
      store: store,
      meId: '',
      timeoutMs: 2500,
    };
    if (this._homeStoreOverride !== undefined) deps.homeStore = this._homeStoreOverride;
    if (typeof store !== 'undefined' && store) {
      try {
        const ctx = typeof store.getFamilyContext === 'function' ? store.getFamilyContext() : null;
        if (ctx && ctx.meId) deps.meId = String(ctx.meId);
      } catch (e) { /* ignore */ }
    }

    return relationStore.loadSources(deps).then(function (sources) {
      const graph = relationStore.computeGraph(sources, { meId: sources.meId });
      self._graph = graph;

      const memRows = graph.memoryRows.map(function (r) {
        return Object.assign({}, r, {
          tagClass: TAG_CLASS[r.kind] || 'tag-purple',
          nameFirst: (r.name || '记').charAt(0),
        });
      });
      self._memAll = memRows;
      self._relAll = graph.relRows || [];
      self._weakAll = graph.weakRows || [];
      self._placeAll = graph.placeSummaries || [];
      self._unlinkedAll = graph.unlinked || [];

      const patch = {
        relTotal: graph.relTotal || 0,
        weakTotal: graph.weakRows ? graph.weakRows.length : 0,
      };
      if (!self._tabInited) {
        patch.mainTab = graph.defaultTab;
        self._tabInited = true;
      } else {
        patch.mainTab = self.data.mainTab;
      }
      self._applyFilterTo(patch);
      safeMetrics(function (m) {
        m.recordPageView();
        m.recordTabView(patch.mainTab);
      });
      self.setData(patch);
      return graph;
    }).catch(function () {
      // 极端兜底：保持空列表可用，不抛异常
      self._graph = null;
      self.setData({ all: [], items: [], memoryRows: [], relRows: [], weakRows: [], placeSummaries: [], unlinked: [], relTotal: 0, memEmpty: true });
      return null;
    });
  },

  _applyFilterTo(base) {
    const key = this.data.activeFilter;
    const memFiltered = key === 'all'
      ? this._memAll.slice()
      : this._memAll.filter(function (m) { return m.kind === key; });

    base.all = this._memAll;
    base.memoryRows = memFiltered;
    base.items = memFiltered;
    // 四档筛选仅用于「记忆列表」；关系列表始终展示完整实体关系，避免隐藏筛选造成「关系凭空消失」
    base.relRows = this._relAll.slice();
    base.weakRows = this._weakAll.slice();
    base.placeSummaries = (this._placeAll || []).slice();
    base.unlinked = (this._unlinkedAll || []).slice();
    base.memEmpty = this._memAll.length === 0;
    return base;
  },

  switchMainTab(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const tab = ds.tab || ds.key || 'mem';
    if (tab !== 'mem' && tab !== 'rel') return;
    if (tab === this.data.mainTab && !this.data.viewSheetOpen && !this.data.drawer) return;
    this._tabInited = true;
    const patch = this._applyFilterTo({
      mainTab: tab,
      viewSheetOpen: false,
      drawer: null,
      trail: [],
      lockedTip: '',
    });
    this._trailKeys = [];
    this.setData(patch);
    safeMetrics(function (m) { m.recordTabView(tab); });
  },

  switchFilter(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ activeFilter: key });
    this.applyFilter();
  },

  applyFilter() {
    this.setData(this._applyFilterTo({}));
  },

  openViewSheet() {
    this.setData({ viewSheetOpen: true, lockedTip: '' });
  },

  closeViewSheet() {
    this.setData({ viewSheetOpen: false, lockedTip: '' });
  },

  selectSheetView(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const view = ds.view || ds.key || '';
    if (view === 'mem' || view === 'rel') {
      this._tabInited = true;
      const patch = this._applyFilterTo({
        mainTab: view,
        viewSheetOpen: false,
        drawer: null,
        trail: [],
        lockedTip: '',
      });
      this._trailKeys = [];
      this.setData(patch);
      safeMetrics(function (m) { m.recordTabView(view); });
      return;
    }
    if (view === 'cluster') {
      if (this.data.p1Unlocked) {
        this.setData({ viewSheetOpen: false, lockedTip: '' });
        return;
      }
      this.setData({ lockedTip: '场景关系簇 P1 开放条件：关系 tab 占比 ≥25%、平均跳数 ≥1.8，且记忆 ≥15 条、关系边 ≥10 条。' });
      return;
    }
    if (view === 'graph') {
      if (this.data.p2Unlocked) {
        this.setData({ viewSheetOpen: false, lockedTip: '' });
        return;
      }
      this.setData({ lockedTip: '关系全景图谱 P2 开放条件：记忆满 30 条、关系边 ≥20 条，且关系簇使用率 ≥15%。' });
    }
  },

  openNode(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const key = ds.key || ds.aKey || '';
    if (!key || !this._graph) return;
    const cur = this._graph.nodes.get(key);
    if (!cur) return;

    const drawerData = relationStore.buildDrawer(this._graph, key);
    const prev = this.data.drawer;
    let trail = this.data.trail.slice();
    let keys = this._trailKeys.slice();

    if (prev && prev.key !== key) {
      if (trail[trail.length - 1] !== prev.title) trail.push(prev.title);
      keys.push(prev.key);
      while (trail.length > 4) { trail.shift(); keys.shift(); }
      safeMetrics((m) => m.recordJump(this.data.mainTab === 'rel'));
    } else if (!prev || prev.key === key) {
      if (!prev) safeMetrics((m) => m.recordDrawerOpen());
    }
    this._trailKeys = keys;
    this.setData({ drawer: drawerData, trail: trail });
  },

  closeDrawer() {
    this._trailKeys = [];
    this.setData({ drawer: null, trail: [] });
  },

  backToTrail(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (isNaN(idx) || idx < 0 || idx >= this.data.trail.length) return;
    const targetKey = this._trailKeys[idx];
    if (!targetKey || !this._graph) return;
    const nextTrail = this.data.trail.slice(0, idx);
    this._trailKeys = this._trailKeys.slice(0, idx);
    this.setData({
      drawer: relationStore.buildDrawer(this._graph, targetKey),
      trail: nextTrail,
    });
  },

  toggleWeak() {
    this.setData({ weakExpanded: !this.data.weakExpanded });
  },

  toggleDrawerItem(e) {
    if (!this.data.drawer) return;
    const key = e.currentTarget.dataset.key;
    const items = this.data.drawer.items.map(function (it) {
      return it.key === key ? Object.assign({}, it, { expanded: !it.expanded }) : it;
    });
    this.setData({ 'drawer.items': items });
  },

  openTask(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || typeof wx === 'undefined' || typeof wx.navigateTo !== 'function') return;
    wx.navigateTo({ url: '/pages/detail/detail?id=' + encodeURIComponent(String(id)) });
  },

  onDeleteMemory(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = ds.id;
    const name = ds.name || '这条记忆';
    if (!id || typeof wx === 'undefined' || typeof wx.showModal !== 'function') return;
    const self = this;
    wx.showModal({
      title: '删除这条记忆？',
      content: '「' + name + '」将不再用于自动填写与关系关联。删除后不可恢复。',
      confirmText: '删除',
      success: function (res) {
        if (res && res.confirm) self._doDeleteMemory(id);
      },
    });
  },

  _doDeleteMemory(id) {
    if (typeof store === 'undefined' || !store || typeof store.deleteMemory !== 'function') {
      if (typeof wx !== 'undefined' && wx.showToast) wx.showToast({ title: '当前版本暂不支持删除', icon: 'none' });
      return Promise.resolve(false);
    }
    const self = this;
    return Promise.resolve().then(function () {
      return store.deleteMemory(id);
    }).then(function (res) {
      if (res && res.error) {
        if (typeof wx !== 'undefined' && wx.showToast) {
          wx.showToast({ title: res.error.message || '删除失败，请稍后重试', icon: 'none' });
        }
        return false;
      }
      if (typeof wx !== 'undefined' && wx.showToast) wx.showToast({ title: '已删除', icon: 'success' });
      return self.load().then(function () { return true; });
    }).catch(function () {
      if (typeof wx !== 'undefined' && wx.showToast) wx.showToast({ title: '删除失败，请稍后重试', icon: 'none' });
      return false;
    });
  },
});
