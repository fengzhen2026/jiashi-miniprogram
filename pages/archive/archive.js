// 家庭档案（独立页面，不占 tab）：长期资料入口，按场景卡陈列。
// P0 开放「生日」；P1 开放「借阅卡 / 摇号记录 / 到期提醒」；P2-① 开放「压岁钱」；P2-② 开放「账单与订阅」；P2-③ 开放「课程表」。7 个场景全部可进入，不堆灰卡。
const SCENES = [
  { key: 'birthday', icon: '🎂', name: '生日', desc: '全家生日，提前提醒', status: 'ready', url: '/pages/archive-birthday/archive-birthday' },
  { key: 'borrow', icon: '📚', name: '借阅卡', desc: '证号 · 在借的书 · 应还日', status: 'ready', url: '/pages/archive-borrow/archive-borrow' },
  { key: 'lottery', icon: '🎲', name: '摇号记录', desc: '编号 · 摇号日 · 结果状态', status: 'ready', url: '/pages/archive-lottery/archive-lottery' },
  { key: 'expire', icon: '⏰', name: '到期提醒', desc: '驾照 · 年检 · 护照 · 卡券', status: 'ready', url: '/pages/archive-expire/archive-expire' },
  { key: 'gift', icon: '🧧', name: '压岁钱', desc: '谁给的 · 日期 · 金额只在本机', status: 'ready', url: '/pages/archive-gift/archive-gift' },
  { key: 'bills', icon: '💳', name: '账单与订阅', desc: '订阅扣费 · 生活缴费', status: 'ready', url: '/pages/archive-bills/archive-bills' },
  { key: 'schedule', icon: '🗓\uFE0F', name: '课程表', desc: '按周查看孩子的课', status: 'ready', url: '/pages/archive-schedule/archive-schedule' },
];
const STATUS_LABEL = { ready: '已支持' };

Page({
  data: {
    scenes: SCENES.map(function (s) {
      return Object.assign({}, s, { statusLabel: STATUS_LABEL[s.status] || '' });
    }),
  },

  onSceneTap(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (ds.status === 'ready' && ds.url) {
      wx.navigateTo({ url: ds.url });
      return;
    }
    // 占位卡：只提示、不跳转（禁止 404）
    wx.showToast({ title: '这个场景还在做，先用已支持的', icon: 'none' });
  },
});

module.exports = { SCENES: SCENES };
