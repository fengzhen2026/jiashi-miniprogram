const store = require('../../utils/store');

Page({
  data: {
    familyName: '我的家',
    members: [],
    realCount: 0,
    virtualCount: 0,
    activeName: '我',
    inviteCode: '',
    demoMode: false,
    canSwitch: false,
    // ready 正常展示 / noFamily 未创建也未加入家庭（给出路，不再展示无效邀请码卡）
    pageState: 'ready',
    membersError: '',
    // 仅创建者（管理员）可重置邀请码
    myRoleIsAdmin: false,
  },

  // 只保留 onShow：首次进入时 onLoad 与 onShow 必然连续触发，双入口会让成员查询重复发两次。
  onShow() { this.load(); },

  load() {
    const self = this;
    const ctx = store.getFamilyContext() || {};
    const demo = store.isDemoMode();
    if (!demo && !(ctx && ctx.familyId)) {
      // 未建家庭：引导去 setup 页，而不是展示永远为空的邀请码卡。
      this.setData({
        demoMode: false, familyName: '我的家', members: [], realCount: 0, virtualCount: 0,
        inviteCode: '', canSwitch: false, membersError: '', pageState: 'noFamily',
      });
      return;
    }
    this.setData({
      familyName: demo ? '演示家庭' : (ctx.familyName || '我的家'),
      inviteCode: ctx.inviteCode || '',
      demoMode: demo,
      membersError: '',
      pageState: 'ready',
    });
    store.listMembersDetail().then(function (r) {
      const list = (r && Array.isArray(r.data)) ? r.data : [];
      if (r && r.error) {
        // 失败态与空态分开：弱网/会话失效时不再伪装成「还没有家庭成员」。
        self.setData({ members: [], realCount: 0, virtualCount: 0, membersError: (r.error && r.error.message) || '成员加载失败' });
        return;
      }
      const me = list.filter(function (m) { return m.isMe; })[0];
      self.setData({
        members: list,
        realCount: list.filter(function (m) { return !m.isVirtual; }).length,
        virtualCount: list.filter(function (m) { return m.isVirtual; }).length,
        membersError: '',
        activeName: me ? me.name : (list[0] ? list[0].name : '我'),
        // 正式模式操作者恒为登录用户，不提供视角切换。
        canSwitch: demo,
        myRoleIsAdmin: !demo && !!me && me.role === '管理员',
      });
    });
    if (!demo && typeof store.getInviteCode === 'function') {
      store.getInviteCode().then(function (code) {
        if (code) self.setData({ inviteCode: code });
      }).catch(function () {});
    }
  },

  retryMembers() { this.load(); },
  goSetup() { wx.navigateTo({ url: '/pages/setup/setup' }); },

  // 重置邀请码：旧码立即作废（服务端换新码），需管理员二次确认。
  resetInvite() {
    const self = this;
    wx.showModal({
      title: '重置邀请码',
      content: '旧邀请码会立即作废，之前发给家人的码将无法加入，需要把新码重新发给他们。确定重置？',
      confirmText: '重置',
      success(res) {
        if (!res.confirm) return;
        store.regenerateInviteCode().then(function (r) {
          if (r && r.error) {
            wx.showToast({ title: (r.error && r.error.message) || '重置失败', icon: 'none' });
            return;
          }
          if (r && r.data) {
            self.setData({ inviteCode: r.data });
            wx.showToast({ title: '已重置，旧码已作废', icon: 'none' });
          }
        });
      },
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
      if (m.isVirtual) { this.manageVirtual(m); return; }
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

  // 占位成员管理：邀请本人微信加入 / 合并给已加入成员 / 移除占位。
  manageVirtual(m) {
    const self = this;
    if (!m || !m.isVirtual) return;
    wx.showActionSheet({
      itemList: ['邀请本人微信加入', '合并给已加入成员', '移除这个占位'],
      success: function (res) {
        if (!res || res.tapIndex === undefined) return;
        if (res.tapIndex === 0) {
          self.copyInvite();
          return;
        }
        if (res.tapIndex === 1) self.mergeVirtual(m);
        if (res.tapIndex === 2) self.removeVirtual(m);
      },
    });
  },

  mergeVirtual(m) {
    const self = this;
    const realMembers = (this.data.members || []).filter(function (x) { return !x.isVirtual; });
    if (!realMembers.length) {
      wx.showToast({ title: '还没有已加入的微信成员可合并', icon: 'none' });
      return;
    }
    wx.showActionSheet({
      itemList: realMembers.map(function (x) { return x.name + (x.isMe ? '（我）' : ''); }),
      success: function (pick) {
        const target = realMembers[pick.tapIndex];
        if (!target) return;
        wx.showModal({
          title: '合并占位成员',
          content: '把「' + m.name + '」名下的任务全部转给「' + target.name + '」，并移除这个待加入占位吗？',
          confirmText: '确认合并',
          confirmColor: '#3157d5',
          success: function (r) {
            if (!r.confirm) return;
            store.claimGuestMember(m.memberRowId, target.id).then(function (res) {
              if (res && res.error) {
                wx.showToast({ title: res.error.message || '合并失败', icon: 'none' });
                return;
              }
              wx.showToast({ title: '已合并到 ' + target.name, icon: 'success' });
              self.load();
            });
          },
        });
      },
    });
  },

  removeVirtual(m) {
    const self = this;
    wx.showModal({
      title: '移除待加入成员',
      content: '移除后，「' + m.name + '」名下的未完成任务会变成「待认领」（负责人清空）。确认移除？',
      confirmText: '确认移除',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        store.removeGuestMember(m.memberRowId).then(function (res) {
          if (res && res.error) {
            wx.showToast({ title: res.error.message || '移除失败', icon: 'none' });
            return;
          }
          wx.showToast({ title: '已移除占位', icon: 'success' });
          self.load();
        });
      },
    });
  },

  onShareAppMessage() {
    const code = this.data.inviteCode || '';
    return {
      title: '邀请你加入家庭协作，共同跟进家事安排',
      path: code ? '/pages/join/join?inviteCode=' + encodeURIComponent(code) : '/pages/index/index',
    };
  },
});
