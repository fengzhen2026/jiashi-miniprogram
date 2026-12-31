// 家序 · 回收站：软删除事务的 30 天可恢复列表。
const store = require('../../utils/store');
const taskStore = store.createTaskStore();

const RECYCLE_DAYS = 30;

const ARCHIVE_REASON = {
  replaced: '来源档案改期，旧提醒已作废',
  closed: '来源档案已关闭提醒',
  deleted: '来源档案已删除',
};
function reasonTextOf(t) {
  const r = t && t.meta && t.meta.reason;
  return (r && ARCHIVE_REASON[r]) ? ARCHIVE_REASON[r] : '';
}

function remainDays(deletedAt) {
  const t = Number(deletedAt) || 0;
  if (!t) return 0;
  const left = RECYCLE_DAYS * 86400000 - (Date.now() - t);
  return Math.max(0, Math.ceil(left / 86400000));
}

function formatTime(ts) {
  const d = new Date(Number(ts) || 0);
  if (isNaN(d.getTime())) return '';
  const p = function (v) { return v < 10 ? '0' + v : String(v); };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

Page({
  data: {
    items: [],
    viewState: 'loading', // loading | ready | error
    errorText: '',
    busy: false,
  },

  onShow() { this.load(); },

  onPullDownRefresh() {
    const self = this;
    this.load(function () { wx.stopPullDownRefresh(); });
  },

  load(done) {
    const self = this;
    taskStore.listDeleted().then(function (r) {
      if (typeof done === 'function') done();
      if (r && r.error) {
        self.setData({ viewState: 'error', errorText: (r.error && r.error.message) || '加载失败', items: [] });
        return;
      }
      const items = (r && r.data) || [];
      const view = items.map(function (t) {
        return {
          id: t.id,
          title: t.title,
          assignee: t.assignee || '',
          deletedText: formatTime(t.deletedAt),
          remainDays: remainDays(t.deletedAt),
          reasonText: reasonTextOf(t),
          // 云端行带 isCreator；demo 数据无此字段，按单机可用处理。
          canPurge: t.isCreator !== false,
        };
      });
      self.setData({ viewState: 'ready', items: view, errorText: '' });
      // 过期软删项无需保留：best-effort 清理，失败不影响本次列表展示。
      if (typeof taskStore.purgeExpired === 'function') {
        Promise.resolve(taskStore.purgeExpired()).catch(function () {});
      }
    }).catch(function (e) {
      if (typeof done === 'function') done();
      self.setData({ viewState: 'error', errorText: (e && e.message) || '加载失败', items: [] });
    });
  },

  // 恢复：二次确认后清空删除标记，再从当前列表移除。
  onRestore(e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    const cur = (self.data.items || []).filter(function (x) { return String(x.id) === String(id); })[0];
    const reasonNote = cur && cur.reasonText ? (cur.reasonText + '；恢复后不再自动联动。') : '';
    wx.showModal({
      title: '恢复事务', content: reasonNote || '恢复到原来的事务列表，确认吗？', confirmText: '恢复',
      success: function (res) {
        if (!res.confirm || self.data.busy) return;
        self.setData({ busy: true });
        taskStore.restore(id).then(function (r) {
          self.setData({ busy: false });
          if (r && r.error) { wx.showToast({ title: (r.error && r.error.message) || '恢复失败', icon: 'none' }); return; }
          wx.showToast({ title: '已恢复', icon: 'success' });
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
    wx.showModal({
      title: '彻底删除', content: '删除后无法恢复，确认彻底删除吗？', confirmText: '彻底删除',
      confirmColor: '#b42318',
      success: function (res) {
        if (!res.confirm || self.data.busy) return;
        self.setData({ busy: true });
        taskStore.purge(id).then(function (r) {
          self.setData({ busy: false });
          if (r && r.error) { wx.showToast({ title: (r.error && r.error.message) || '删除失败', icon: 'none' }); return; }
          // 彻底删除：同步清掉本机金额记录，避免孤儿键长期残留
          try { require('../../utils/task-amount').removeAmount(id); } catch (e) {}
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

module.exports = { reasonTextOf: reasonTextOf, remainDays: remainDays };
