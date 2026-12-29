const store = require('../../utils/cloud-store');
// 只读设备本地状态（模式 / 是否已引导），不触发任何云端请求。
const facade = require('../../utils/store');
const fkeys = require('../../utils/family-keys');

function randomInvite() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

// 正式模式的成员表由「对方用微信加入」产生，不能由管理员凭空插入。
// 因此建家庭时的「家里还有谁？」只记成待邀请名单（设备本地），不是已加入成员。
function parseInviteNames(text, selfName) {
  const out = [];
  String(text || '').split(/[，,、;；\s]+/).forEach(function (part) {
    const n = part.trim();
    if (!n || n === selfName || out.indexOf(n) !== -1) return;
    if (out.length < 8) out.push(n);
  });
  return out;
}
function readPendingInvites(familyId) { return fkeys.readPending(familyId); }
function savePendingInvites(familyId, names) { fkeys.writePending(familyId, names); }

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
    familyMembersText: '',
    pendingInviteNames: [],
    pendingInviteText: '',
    loginError: '',
    familyError: '',
    // 换设备/清缓存且查出 ≥2 个家庭时强制选一次，禁止静默进任一家
    needPickFamily: false,
    familyPicker: [],
    importOpen: false,
    importCount: 0,
    importTarget: '',
    importBusy: false,
    // 导入进度：importTotal 总数 / importDone 成功数 / importFail 失败数 / importPercent 百分比
    importTotal: 0,
    importDone: 0,
    importFail: 0,
    importPercent: 0,
  },

  onShow() { this.bootstrap(); },

  // ---------- 演示期记录导入 ----------
  // 触发点：已登录且拿到 familyId（bootstrap 恢复 / 创建家庭 / 加入家庭）。
  maybeImportPending(ctx) {
    if (!ctx || !ctx.familyId) return;
    const list = facade.getPendingImport();
    if (!list.length) return;
    this.setData({
      importOpen: true,
      importCount: list.length,
      importTarget: ctx.familyName || '你的家庭',
      importBusy: false,
      importTotal: list.length,
      importDone: 0,
      importFail: 0,
      importPercent: 0,
    });
  },

  noop() {},

  skipImport() {
    if (this.data.importBusy) return; // 写入中不允许丢弃，否则清单已被消费会造成半途丢数据
    facade.clearPendingImport();
    this.setData({ importOpen: false });
    wx.showToast({ title: '已丢弃演示记录', icon: 'none' });
  },

  doImport() {
    if (this.data.importBusy) return;
    const list = facade.getPendingImport();
    if (!list.length) { this.setData({ importOpen: false }); return; }
    const self = this;
    const ctx = facade.getFamilyContext() || {};
    const meId = ctx.meId || '';
    const meName = ctx.meName || '';
    const taskStore = facade.createTaskStore();
    this.setData({
      importBusy: true,
      importTotal: list.length,
      importDone: 0,
      importFail: 0,
      importPercent: 0,
    });

    facade.listMembers().then(function (members) {
      // 演示里的负责人是名字字符串，导入时映射到真实成员；映射不到就落到当前登录用户，
      // 避免出现「未分配」导致没人接。
      const byName = {};
      (members || []).forEach(function (m) { if (m && m.name && !m.isVirtual) byName[m.name] = m.id; });

      const failed = [];
      let ok = 0;
      // 每处理完一条就刷新进度；N 条串行写入，进度即真实写入进度。
      const bump = function () {
        const processed = ok + failed.length;
        self.setData({
          importDone: ok,
          importFail: failed.length,
          importPercent: Math.min(100, Math.round((processed / list.length) * 100)),
        });
      };
      const step = function (i) {
        if (i >= list.length) {
          // 让进度条走满再关层：最后一条写完立刻消失会像「没反应」，280ms 是感知阈值下限。
          setTimeout(function () {
            self.setData({ importBusy: false, importOpen: false });
            facade.clearPendingImport();
            if (failed.length) {
              facade.savePendingImport(failed); // 失败项留着重试，不静默丢
              wx.showToast({ title: '导入 ' + ok + ' 条，' + failed.length + ' 条待重试', icon: 'none', duration: 2000 });
            } else {
              wx.showToast({ title: '已导入 ' + ok + ' 条', icon: 'none', duration: 1500 });
            }
          }, list.length > 1 ? 280 : 0);
          return;
        }
        const t = list[i];
        const matched = byName[t.assignee];
        taskStore.create({
          title: t.title,
          note: t.note,
          location: t.location,
          assignee: matched ? t.assignee : (meName || t.assignee || ''),
          assigneeId: matched || meId,
          visibility: t.visibility,
          viewType: t.viewType,
          state: t.state,
          dueAt: t.dueAt,
          repeat: t.repeat,
          rawText: t.rawText,
          force: true, // 演示记录与云端已有标题相似时也要写入，由用户自己决定去重
        }).then(function (r) {
          if (r && r.error) failed.push(t); else ok++;
          bump();
          step(i + 1);
        }).catch(function () { failed.push(t); bump(); step(i + 1); });
      };
      step(0);
    }).catch(function () {
      self.setData({ importBusy: false });
      wx.showToast({ title: '导入失败，稍后可在「我的」重试', icon: 'none' });
    });
  },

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
        const pending = readPendingInvites(ctx.familyId);
        self.setData({
          loading: false, session: session, ctx: ctx,
          needPickFamily: false, familyPicker: [],
          pendingInviteNames: pending,
          pendingInviteText: pending.join('、'),
        });
        // 被身份守卫踢来、会话已静默恢复 → 无感回首页，不再显示登录按钮
        if (typeof store.takeLoginGuard === 'function' && store.takeLoginGuard()) {
          wx.reLaunch({ url: '/pages/index/index' });
          return;
        }
        self.maybeImportPending(ctx);
        return;
      }
      // 本地无家庭上下文，尝试从云端恢复
      store.restoreFamily().then(function (r) {
        if (r && r.error && r.error.code === 'NEED_FAMILY_SELECT' && Array.isArray(r.families) && r.families.length) {
          self.setData({
            loading: false, session: session, ctx: null, familyError: '',
            needPickFamily: true, familyPicker: r.families,
          });
          return;
        }
        const ctx2 = r && r.data ? r.data : null;
        self.setData({
          loading: false, session: session, ctx: ctx2,
          needPickFamily: false, familyPicker: [],
          familyError: r && r.error && r.error.code !== 'NO_FAMILY' && r.error.code !== 'NEED_FAMILY_SELECT' ? r.error.message : '',
        });
        if (ctx2) self.maybeImportPending(ctx2);
      }).catch(function () {
        self.setData({ loading: false, session: session, ctx: null, familyError: '' });
      });
    }).catch(function () {
      // 会话读取失败不能把用户钉死在「正在恢复登录…」，降级到未登录态。
      self.setData({ loading: false, session: null, ctx: null, loginError: '' });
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

  openAddFamily() {
    this.setData({ needPickFamily: false, familyPicker: [], familyError: '' });
  },

  onFamilyName(e) { this.setData({ familyName: e.detail.value }); },
  // 邀请码改为服务端一致的随机码，去掉自选输入：简单自选码（如 AAAAAA）可被穷举猜中。
  shuffleInvite() { this.setData({ inviteCode: randomInvite() }); },
  onJoinCode(e) { this.setData({ joinCode: e.detail.value.trim().toUpperCase() }); },
  onDisplayName(e) { this.setData({ displayName: e.detail.value }); },
  onFamilyMembers(e) { this.setData({ familyMembersText: e.detail.value }); },

  // 多家庭下创建/加入均为「追加并切换」，先显式确认，避免覆盖用户对当前家的心理预期
  _confirmAddFamily(action) {
    const cur = store.getFamilyContext() || {};
    if (!cur.familyId) { action(); return; }
    wx.showModal({
      title: '添加另一个家庭',
      content: '将新增「' + (cur.familyName || '当前家庭') + '」之外的家庭并切换过去。原有家庭的数据仍保留，可在「家庭」页随时切回。',
      confirmText: '继续',
      confirmColor: '#3157d5',
      success: function (r) { if (r && r.confirm) action(); },
    });
  },

  createFamily() {
    const self = this;
    this._confirmAddFamily(function () { self._doCreateFamily(); });
  },

  _doCreateFamily() {
    const self = this;
    const code = this.data.inviteCode;
    const famName = String(this.data.familyName || '').trim().replace(/\s+/g, ' ');
    const who = (this.data.displayName || '').trim().replace(/\s+/g, ' ');
    if (!famName || Array.from(famName).length > 20) {
      this.setData({ familyError: '家庭名需为 1–20 个字' });
      return;
    }
    if (!who) {
      this.setData({ familyError: '请先填写家人怎么称呼你，例如「妈妈」' });
      return;
    }
    if (Array.from(who).length > 12) {
      this.setData({ familyError: '称呼需为 1–12 个字' });
      return;
    }
    if (!/^[A-Z0-9]{6,12}$/.test(code)) {
      this.setData({ familyError: '邀请码需为 6–12 位字母或数字' });
      return;
    }
    this.setData({ busy: true, familyError: '', familyName: famName, displayName: who });
    store.createFamily(famName, code, who).then(function (r) {
      self.setData({ busy: false });
      if (r.error) {
        self.setData({ familyError: r.error.message || '创建失败，邀请码可能已被占用' });
        return;
      }
      // 待邀请名单按家庭分键，只存本地：成员必须由对方用邀请码加入，不能代替对方写成员表。
      const names = parseInviteNames(self.data.familyMembersText, who);
      savePendingInvites(r.data.familyId, names);
      self.setData({ ctx: r.data, needPickFamily: false, familyPicker: [], pendingInviteNames: names, pendingInviteText: names.join('、') });
      self.maybeImportPending(r.data);
    });
  },

  joinFamily() {
    const self = this;
    this._confirmAddFamily(function () { self._doJoinFamily(); });
  },

  _doJoinFamily() {
    const self = this;
    const code = this.data.joinCode;
    if (!code) {
      this.setData({ familyError: '请输入邀请码' });
      return;
    }
    const who = (this.data.displayName || '').trim();
    if (Array.from(who).length > 12) {
      this.setData({ familyError: '称呼需为 1–12 个字' });
      return;
    }
    this.setData({ busy: true, familyError: '' });
    store.joinFamily(code, who || '家人').then(function (r) {
      self.setData({ busy: false });
      if (r.error) {
        self.setData({ familyError: r.error.message || '加入失败，请核对邀请码' });
        return;
      }
      self.setData({ ctx: r.data, needPickFamily: false, familyPicker: [] });
      self.maybeImportPending(r.data);
    });
  },

  // 换设备/清缓存且属于多个家庭：显式选一次，选中后原子写双 key 并回首页
  pickFamily(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (id == null || String(id) === '') return;
    store.switchFamily(id).then(function (r) {
      if (r && r.error) {
        wx.showToast({ title: (r.error && r.error.message) || '切换失败', icon: 'none' });
        return;
      }
      wx.reLaunch({ url: '/pages/index/index' });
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
