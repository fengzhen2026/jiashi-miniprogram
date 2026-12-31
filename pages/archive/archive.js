// 家庭档案（独立页面，不占 tab）：长期资料入口，按场景卡陈列。
// P0 只开放「生日」；其余场景灰态不可跳转（toast 说明），禁止死链 / 404。
const SCENES = [
  { key: 'birthday', icon: '🎂', name: '生日', desc: '全家生日，提前提醒', status: 'ready' },
  { key: 'borrow', icon: '📚', name: '借阅卡', desc: '证号 · 在借的书 · 应还日', status: 'soon' },
  { key: 'lottery', icon: '🎲', name: '摇号记录', desc: '编号 · 摇号日 · 结果状态', status: 'soon' },
  { key: 'expire', icon: '⏰', name: '到期提醒', desc: '驾照 · 年检 · 护照 · 卡券', status: 'soon' },
  { key: 'bill', icon: '🧾', name: '账单与订阅', desc: '订阅扣费 · 水电燃气', status: 'plan' },
  { key: 'schedule', icon: '🗓️', name: '课程表', desc: '孩子周课表 · 学期切换', status: 'plan' },
  { key: 'lucky', icon: '🧧', name: '压岁钱', desc: '年度礼薄 · 谁给的', status: 'plan' },
];
const STATUS_LABEL = { ready: '已支持', soon: '即将支持', plan: '规划中' };

Page({
  data: {
    scenes: SCENES.map(function (s) {
      return Object.assign({}, s, { statusLabel: STATUS_LABEL[s.status] || '' });
    }),
  },

  onSceneTap(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (ds.status === 'ready' && ds.key === 'birthday') {
      wx.navigateTo({ url: '/pages/archive-birthday/archive-birthday' });
      return;
    }
    // 占位卡：只提示、不跳转（A-5 禁止 404）
    wx.showToast({ title: '这个场景还在做，先把生日用起来', icon: 'none' });
  },
});
