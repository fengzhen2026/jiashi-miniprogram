// 家序 · 首启欢迎屏 + 存量示例迁移
// 首次启动只做一次二选一：演示模式（本地示例数据，免登录）/ 正式模式（云端，登录建家庭）。
// DEMO_MODE_ENABLED=false 时跳过欢迎屏直接进正式模式。不自动删除任何存量数据。

const store = require('../../utils/store');
const config = require('../../utils/config');

function typeLabel(type) {
  return type === 'task' ? '事务' : (type === 'member' ? '成员' : '记忆');
}

Page({
  data: {
    demoEnabled: config.DEMO_MODE_ENABLED,
    ready: false,        // 已引导用户直接跳走，不闪现欢迎屏
    migration: null,     // { items: [{ key, id, title, type, typeLabel, checked }] }
    checkedCount: 0,
  },

  onLoad() {
    if (!config.DEMO_MODE_ENABLED) {
      store.setMode('live');
      wx.reLaunch({ url: '/pages/setup/setup' });
      return;
    }
    // 已完成引导：快通道，不再展示欢迎屏。
    if (store.isOnboarded()) {
      this.routeByMode();
      return;
    }
    const m = store.migrationV2();
    const migration = (m.pending && m.items.length) ? {
      items: m.items.map(function (it) {
        return {
          key: it.type + ':' + it.id,
          id: it.id,
          title: it.title,
          type: it.type,
          typeLabel: typeLabel(it.type),
          checked: true,
        };
      }),
    } : null;
    this.setData({
      ready: true,
      migration: migration,
      checkedCount: migration ? migration.items.length : 0,
    });
  },

  routeByMode() {
    // 演示模式直接进示例首页；正式模式若未登录，由首页 guardError 自动引导到 setup。
    wx.reLaunch({ url: '/pages/index/index' });
  },

  enter(mode) {
    const target = (mode === 'demo' && config.DEMO_MODE_ENABLED) ? 'demo' : 'live';
    store.setMode(target);
    store.resetGuide();
    store.markOnboarded();
    if (target === 'demo') {
      store.seedDemo();
      wx.reLaunch({ url: '/pages/index/index' });
    } else {
      wx.reLaunch({ url: '/pages/setup/setup' });
    }
  },

  startDemo() { this.enter('demo'); },
  startLive() { this.enter('live'); },
  skip() { this.enter('live'); },

  // ---------- 存量示例：勾选清除，不自动删 ----------
  toggleMigrationItem(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const items = ((this.data.migration && this.data.migration.items) || []).slice();
    if (!items[idx]) return;
    items[idx] = Object.assign({}, items[idx], { checked: !items[idx].checked });
    const count = items.filter(function (it) { return it.checked; }).length;
    this.setData({ 'migration.items': items, checkedCount: count });
  },

  applyMigration() {
    const items = (this.data.migration && this.data.migration.items) || [];
    const picked = items.filter(function (it) { return it.checked; })
      .map(function (it) { return { id: it.id, type: it.type }; });
    store.applyMigration(picked);
    this.setData({ migration: null, checkedCount: 0 });
    wx.showToast({ title: picked.length ? '已清理 ' + picked.length + ' 条' : '已保留全部', icon: 'none' });
  },

  skipMigration() {
    store.markMigrationDone();
    this.setData({ migration: null, checkedCount: 0 });
  },
});
