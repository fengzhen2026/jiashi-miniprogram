const store = require('../../utils/cloud-store');
// 只读设备本地状态（模式 / 是否已引导），不触发任何云端请求。
const facade = require('../../utils/store');

function randomInvite() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

Page({
  data: {
    loading: true,
    loggingIn: false,
    busy: false,
    session: null,
    ctx: null,
    tab: 'create',
    familyName: '我们的家',
    inviteCode: '',
    joinCode: '',
    displayName: '',
    loginError: '',
    familyError: '',
  },

  onShow() { this.bootstrap(); },

  bootstrap() {
    if (this._redirected) return;
    const self = this;
    this.setData({ loading: true, loginError: '', familyError: '' });
    store.getSession().then(function (session) {
      if (!session) {
        self.setData({ loading: false, session: null, ctx: null });
        return;
      }
      const ctx = store.getFamilyContext();
      if (ctx && ctx.familyId) {
        self.setData({ loading: false, session: session, ctx: ctx });
        return;
      }
      // 本地无家庭上下文，尝试从云端恢复
      store.restoreFamily().then(function (r) {
        self.setData({
          loading: false,
          session: session,
          ctx: r.data || null,
          familyError: r.error && r.error.code !== 'NO_FAMILY' ? r.error.message : '',
        });
      });
    });
  },

  login() {
    const self = this;
    this.setData({ loggingIn: true, loginError: '' });
    wx.login({
      success(res) {
        if (!res.code) {
          self.setData({ loggingIn: false, loginError: '微信登录失败，请重试' });
          return;
        }
        const appid = wx.getAccountInfoSync().miniProgram.appId;
        const { cloud } = require('../../utils/cloud');
        cloud.auth.signInWithWechat(res.code, appid).then(function (r) {
          self.setData({ loggingIn: false });
          if (r.error) {
            self.setData({ loginError: r.error.message || '登录失败' });
            return;
          }
          self.bootstrap();
        }).catch(function () {
          self.setData({ loggingIn: false, loginError: '登录失败，请重试' });
        });
      },
      fail() {
        self.setData({ loggingIn: false, loginError: '微信登录失败，请重试' });
      },
    });
  },

  switchTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab, familyError: '' });
  },

  onFamilyName(e) { this.setData({ familyName: e.detail.value }); },
  onInviteCode(e) { this.setData({ inviteCode: e.detail.value.trim().toUpperCase() }); },
  onJoinCode(e) { this.setData({ joinCode: e.detail.value.trim().toUpperCase() }); },
  onDisplayName(e) { this.setData({ displayName: e.detail.value }); },

  createFamily() {
    const self = this;
    let code = this.data.inviteCode;
    const who = (this.data.displayName || '').trim();
    if (!who) {
      this.setData({ familyError: '请先填写家人怎么称呼你，例如「妈妈」' });
      return;
    }
    if (!/^[A-Z0-9]{6,12}$/.test(code)) {
      this.setData({ familyError: '邀请码需为 6–12 位字母或数字' });
      return;
    }
    this.setData({ busy: true, familyError: '' });
    store.createFamily(this.data.familyName || '我们的家', code, who).then(function (r) {
      self.setData({ busy: false });
      if (r.error) {
        self.setData({ familyError: r.error.message || '创建失败，邀请码可能已被占用' });
        return;
      }
      self.setData({ ctx: r.data });
    });
  },

  joinFamily() {
    const self = this;
    const code = this.data.joinCode;
    if (!code) {
      this.setData({ familyError: '请输入邀请码' });
      return;
    }
    this.setData({ busy: true, familyError: '' });
    store.joinFamily(code, this.data.displayName || '家人').then(function (r) {
      self.setData({ busy: false });
      if (r.error) {
        self.setData({ familyError: r.error.message || '加入失败，请核对邀请码' });
        return;
      }
      self.setData({ ctx: r.data });
    });
  },

  enter() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  onLoad() {
    // 启动页哨兵：即使 app.json 首页被改回本页，未引导用户或演示模式用户也不会被困在登录页。
    // 正式模式已引导的正常路径（onboarding → setup）不拦截。
    if (facade.isDemoMode() || !facade.isOnboarded()) {
      this._redirected = true;
      wx.reLaunch({ url: '/pages/onboarding/onboarding' });
      return;
    }
    if (!this.data.inviteCode) this.setData({ inviteCode: randomInvite() });
  },
});
