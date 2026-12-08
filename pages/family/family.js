const store = require('../../utils/store');

Page({
  data: {
    familyName: '我的家',
    members: [],
    activeName: '我',
    inviteCode: '',
    demoMode: false,
    canSwitch: false,
  },

  onLoad() { this.load(); },
  onShow() { this.load(); },

  load() {
    const self = this;
    const ctx = store.getFamilyContext() || {};
    const demo = store.isDemoMode();
    this.setData({
      familyName: demo ? '演示家庭' : (ctx.familyName || '我的家'),
      inviteCode: ctx.inviteCode || '',
      demoMode: demo,
    });
    store.listMembers().then(function (members) {
      const list = members || [];
      const me = list.filter(function (m) { return m.isMe; })[0];
      self.setData({
        members: list,
        activeName: me ? me.name : (list[0] ? list[0].name : '我'),
        // 正式模式操作者恒为登录用户，不提供视角切换。
        canSwitch: demo,
      });
    });
  },

  // 头像地址失效时回落首字色块，不显示破图。
  onAvatarError(e) {
    const idx = e.currentTarget.dataset.idx;
    if (idx === undefined || idx === null) return;
    this.setData({ ['members[' + idx + '].avatarUrl']: '' });
  },

  switchPerspective(e) {
    if (!this.data.canSwitch) {
      const id = e.currentTarget.dataset.id;
      const self = this;
      const m = this.data.members.filter(function (x) { return x.id === id; })[0];
      if (!m) return;
      const mine = m.isMe;
      wx.showModal({
        title: mine ? '这是你自己' : '家庭成员',
        content: mine
          ? '你在这个家庭的称呼是「' + m.name + '」。想改称呼，去「我的 → 家人怎么称呼我」。'
          : m.name + ' · ' + m.role + '\n\n你只能以自己的身份操作事务，不能代替家人接下或完成——这样每条记录的责任人才是可信的。',
        showCancel: false,
        confirmText: '知道了',
      });
      return;
    }
    const id = e.currentTarget.dataset.id;
    let name = '';
    this.data.members.forEach(function (m) { if (m.id === id) name = m.name; });
    this.setData({ activeName: name });
    wx.showToast({ title: '已切换到 ' + name + ' 视角', icon: 'none' });
  },

  copyInvite() {
    const code = this.data.inviteCode;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success() { wx.showToast({ title: '邀请码已复制', icon: 'success' }); },
    });
  },
});
