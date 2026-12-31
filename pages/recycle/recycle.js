// 家序 · 回收站（二期）：6 类已删内容（待办 / 家藏 / 摇号 / 压岁钱 / 账单 / 课表）30 天可恢复。
const recycle = require('../../utils/recycle-store');

const RECYCLE_DAYS = 30;
const CHIPS = recycle.TYPES.map(function (t) { return { key: t.key, label: t.label }; });

Page({
  data: {
    items: [],
    chips: CHIPS,
    counts: { all: 0, task: 0, item: 0, lottery: 0, gift: 0, bill: 0, schedule: 0 },
    activeType: 'all',
    emptyText: '回收站是空的',
    viewState: 'loading', // loading | ready | error
    errorText: '',
    busy: false,
  },

  onShow() { this.load(); },

  onPullDownRefresh() {
    this.load(function () { wx.stopPullDownRefresh(); });
  },

  load(done) {
    const self = this;
    recycle.listAll().then(function (r) {
      if (typeof done === 'function') done();
      if (r && r.error) {
        self._all = [];
        self.setData({ viewState: 'error', errorText: (r.error && r.error.message) || '加载失败', items: [] });
        return;
      }
      const d = (r && r.data) || {};
      self._all = d.items || [];
      self.setData({ viewState: 'ready', errorText: '', counts: d.counts || self.data.counts }, function () {
        self.applyFilter();
      });
      // 过期软删项无需保留：6 源 best-effort 清理，失败不影响本次列表展示
      Promise.resolve(recycle.purgeExpired()).catch(function () {});
    }).catch(function (e) {
      if (typeof done === 'function') done();
      self._all = [];
      self.setData({ viewState: 'error', errorText: (e && e.message) || '加载失败', items: [] });
    });
  },

  applyFilter() {
    const type = this.data.activeType;
    const all = this._all || [];
    const counts = this.data.counts || {};
    const chips = CHIPS.map(function (c) {
      return Object.assign({}, c, {
        count: c.key === 'all' ? (counts.all || 0) : (counts[c.key] || 0),
        active: c.key === type,
      });
    });
    const items = type === 'all' ? all : all.filter(function (x) { return x.type === type; });
    this.setData({
      items: items,
      chips: chips,
      emptyText: type === 'all' ? '回收站是空的' : '这个分类里没有已删除的内容',
    });
  },

  onChip(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeType) return;
    this.setData({ activeType: key }, this.applyFilter.bind(this));
  },

  // 恢复：二次确认 → 按 type 分发恢复（来源档案会自动级联恢复被一起删掉的提醒待办）
  onRestore(e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    const type = e.currentTarget.dataset.type;
    const cur = (self.data.items || []).filter(function (x) {
      return String(x.id) === String(id) && x.type === type;
    })[0];
    if (cur && !cur.canRestore) {
      wx.showToast({ title: cur.lockedText || '仅记录人可处理', icon: 'none' });
      return;
    }
    const tail = cur && cur.reasonText ? (cur.reasonText + '，恢复后会一并恢复相关提醒待办') : '恢复到原来的列表';
    wx.showModal({
      title: '恢复', content: tail + '，确认吗？', confirmText: '恢复',
      success: function (res) {
        if (!res.confirm || self.data.busy) return;
        self.setData({ busy: true });
        recycle.restore(type, id).then(function (r) {
          self.setData({ busy: false });
          if (r && r.error) { wx.showToast({ title: (r.error && r.error.message) || '恢复失败', icon: 'none' }); return; }
          const cascaded = r && r.data && r.data.cascaded;
          wx.showToast({ title: cascaded ? '已恢复，相关提醒一并恢复' : '已恢复', icon: 'success' });
          self.load();
        }).catch(function () {
          self.setData({ busy: false });
          wx.showToast({ title: '恢复失败，请重试', icon: 'none' });
        });
      },
    });
  },

  // 彻底删除：不可恢复，红色强提示二次确认。
  onPurge(e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    const type = e.currentTarget.dataset.type;
    const cur = (self.data.items || []).filter(function (x) {
      return String(x.id) === String(id) && x.type === type;
    })[0];
    if (cur && !cur.canPurge) return;
    wx.showModal({
      title: '彻底删除', content: '彻底删除后无法恢复，本机保存的金额 / 尾号 / 密文也会一并清除，确认吗？', confirmText: '彻底删除',
      confirmColor: '#b42318',
      success: function (res) {
        if (!res.confirm || self.data.busy) return;
        self.setData({ busy: true });
        recycle.purge(type, id).then(function (r) {
          self.setData({ busy: false });
          if (r && r.error) { wx.showToast({ title: (r.error && r.error.message) || '删除失败', icon: 'none' }); return; }
          wx.showToast({ title: '已彻底删除', icon: 'success' });
          self.load();
        }).catch(function () {
          self.setData({ busy: false });
          wx.showToast({ title: '删除失败，请重试', icon: 'none' });
        });
      },
    });
  },
});

// 兼容既有引用 / 测试
module.exports = {
  reasonTextOf: recycle.reasonTextOf,
  remainDays: require('../../utils/recycle-util').remainDays,
  RECYCLE_DAYS: RECYCLE_DAYS,
};
