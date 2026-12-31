// 家庭邀请卡承接页：独立落地，不经 setup 未引导哨兵（避免邀请码被 reLaunch 吞掉）。
// 流程：校验邀请码 → get_invite_info 查家庭名（非成员受 RLS 限制需 RPC）→ 登录/家庭归属分流 → joinFamily
//       → 若存在同名「待加入」占位成员，弹确认一键原子认领其任务 → switchTab 回首页。
const store = require('../../utils/store');
const preset = require('../../utils/setup-preset');

function safeDecode(v) {
  const s = String(v || '');
  if (s.indexOf('%') === -1) return s;
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

Page({
  data: {
    view: 'loading', // loading | invalid | loginError | join | alreadyInThis
    code: '',
    familyName: '',
    inviterName: '',
    currentFamilyName: '',
    addingAnother: false,
    displayName: '',
    loggingIn: false,
    busy: false,
    errorMsg: '',
  },

  onLoad(options) {
    // 若从演示模式点进真实邀请链接：store 门面在 demo 下会拒绝 getSession/joinFamily，先切回正式模式。
    if (store.isDemoMode() && typeof store.setMode === 'function') {
      store.setMode('live');
    }
    const rawCode = options && (options.inviteCode || options.code);
    const code = preset.normalizeInviteCode(rawCode);
    this._suggest = safeDecode(options && options.suggest).trim().slice(0, 12);
    this._namePrefilled = false;
    this.setData({ code: code });
    if (!preset.isValidInviteCode(code)) {
      this.setData({ view: 'invalid', errorMsg: '邀请链接缺少有效邀请码' });
      return;
    }
    this.bootstrap();
  },

  bootstrap() {
    const self = this;
    this.setData({ view: 'loading', errorMsg: '' });
    store.getInviteInfo(this.data.code).then(function (r) {
      if (r && r.error) {
        const code = r.error.code || '';
        if (code === 'NO_SESSION' || code === 'UNAUTHENTICATED' || r.error.status === 401) {
          self.setData({ view: 'loginError' });
          return;
        }
        self.setData({ view: 'invalid', errorMsg: r.error.message || '邀请信息加载失败，请稍后重试' });
        return;
      }
      const info = (r && r.data) || {};
      if (!info.valid) {
        self.setData({ view: 'invalid', errorMsg: '邀请码无效或已失效' });
        return;
      }
      self._info = info;
      const patch = {
        familyName: info.familyName || '我们的家',
        inviterName: info.inviterName || '家人',
      };
      if (!self._namePrefilled && self._suggest) {
        patch.displayName = self._suggest;
        self._namePrefilled = true;
      }
      self.setData(patch);
      self.checkMembership(info);
    }).catch(function () {
      self.setData({ view: 'invalid', errorMsg: '邀请信息加载失败，请检查网络后重试' });
    });
  },

  checkMembership(info) {
    const self = this;
    store.restoreFamily().then(function (r) {
      const list = (r && Array.isArray(r.families) && r.families.length)
        ? r.families
        : (typeof store.getFamilyList === 'function' ? (store.getFamilyList() || []) : []);
      const ctx = (r && r.data) || null;
      const already = list.some(function (x) { return x && String(x.familyId) === String(info.familyId); });
      if (already || (ctx && String(ctx.familyId) === String(info.familyId))) {
        self.setData({ view: 'alreadyInThis', addingAnother: false });
        return;
      }
      // 多家庭：已在其他家庭不再拦截，改为「追加并切换」显式确认
      const cur = ctx || (typeof store.getFamilyContext === 'function' ? store.getFamilyContext() : null);
      const patch = { view: 'join', addingAnother: false, currentFamilyName: '' };
      if (cur && cur.familyId != null && String(cur.familyId) !== '') {
        patch.addingAnother = true;
        patch.currentFamilyName = cur.familyName || '当前家庭';
      }
      self.setData(patch);
    }).catch(function () {
      // restoreFamily 失败（如无家庭 NO_FAMILY）时仍允许尝试加入，join_family RPC 幂等兜底。
      self.setData({ view: 'join', addingAnother: false, currentFamilyName: '' });
    });
  },

  login() {
    const self = this;
    if (this.data.loggingIn) return;
    this.setData({ loggingIn: true, errorMsg: '' });
    wx.login({
      success(res) {
        if (!res || !res.code) {
          self.setData({ loggingIn: false, errorMsg: '微信登录失败，请重试' });
          return;
        }
        let appid = '';
        try { appid = wx.getAccountInfoSync().miniProgram.appId; } catch (e) {}
        const { cloud } = require('../../utils/cloud');
        cloud.auth.signInWithWechat(res.code, appid).then(function (r) {
          self.setData({ loggingIn: false });
          if (r && r.error) {
            self.setData({ errorMsg: r.error.message || '登录失败' });
            return;
          }
          try { wx.removeStorageSync('jiashi_login_guard_v1'); } catch (e) {}
          self.bootstrap();
        }).catch(function () {
          self.setData({ loggingIn: false, errorMsg: '登录失败，请重试' });
        });
      },
      fail() {
        self.setData({ loggingIn: false, errorMsg: '微信登录失败，请重试' });
      },
    });
  },

  onDisplayName(e) {
    const v = String((e && e.detail && e.detail.value) || '').slice(0, 12);
    this.setData({ displayName: v });
  },

  submitJoin() {
    const self = this;
    if (this.data.busy || this.data.view !== 'join') return;
    const who = String(this.data.displayName || '').trim() || '家人';
    if (who.length > 12) {
      wx.showToast({ title: '称呼请控制在 12 个字以内', icon: 'none' });
      return;
    }
    this.setData({ busy: true, errorMsg: '' });
    store.joinFamily(this.data.code, who).then(function (r) {
      if (r && r.error) {
        self.setData({ busy: false, errorMsg: r.error.message || '加入失败，请核对邀请码' });
        return;
      }
      if (typeof store.setMode === 'function') store.setMode('live');
      if (typeof store.markOnboarded === 'function') store.markOnboarded();
      self._offerGuestClaim(who);
    }).catch(function () {
      self.setData({ busy: false, errorMsg: '加入失败，请检查网络后重试' });
    });
  },

  // 同名占位认领：严格按称呼完全匹配（不同名一律不自动猜，避免把爸爸的任务错并给老婆）。
  _offerGuestClaim(who) {
    const self = this;
    store.listMembers().then(function (members) {
      const match = (members || []).filter(function (m) {
        return m && m.isVirtual && m.name === who;
      })[0];
      if (!match) {
        self.setData({ busy: false });
        self.enterHome();
        return;
      }
      store.countAssigneeTasks(match.id).then(function (cntRes) {
        const n = (cntRes && typeof cntRes.data === 'number') ? cntRes.data : 0;
        self.setData({ busy: false });
        wx.showModal({
          title: '认领名下任务',
          content: n > 0
            ? '把之前记在「' + match.name + '」名下的 ' + n + ' 件事转给你吗？'
            : '要认领「' + match.name + '」的待加入成员身份吗？',
          confirmText: '转给我',
          cancelText: '暂不',
          confirmColor: '#3157d5',
          success: function (res) {
            if (res && res.confirm) {
              store.claimGuestMember(match.memberRowId, null).then(function (cr) {
                if (cr && cr.error) {
                  wx.showToast({ title: cr.error.message || '认领未完成', icon: 'none' });
                } else {
                  wx.showToast({ title: '已认领 ' + ((cr.data && cr.data.movedTasks) || 0) + ' 件事', icon: 'none' });
                }
                self.enterHome();
              });
              return;
            }
            self.enterHome();
          },
        });
      });
    }).catch(function () {
      self.setData({ busy: false });
      self.enterHome();
    });
  },

  enterHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },
});
