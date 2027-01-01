const store = require('../../utils/store');
const weather = require('../../utils/weather');
const taskStore = store.createTaskStore();

const LOCK_KEY = 'jiashi_app_lock';

Page({
  data: {
    appLock: false,
    demoMode: false,
    avatarText: '我',
    avatarUrl: '',
    profileName: '我',
    profileSub: '',
    meName: '',
    cityName: '',
    cityArr: [],
    resetLabel: '退出登录',
    versionNote: '',
    exitOpen: false,
    exitIsDemo: false,
    exitMineCount: 0,
    exitTitle: '',
    exitDesc: '',
    exitBtn: '',
    // 修改称呼自绘弹层
    nameSheetOpen: false,
    nameDraft: '',
    nameDraftLen: 0,
    nameCur: '',
    nameError: '',
    nameBusy: false,
  },

  onLoad() {
    this.refreshMode();
    this.refreshCity();
    try {
      this.setData({ appLock: !!wx.getStorageSync(LOCK_KEY) });
    } catch (e) {
      this.setData({ appLock: false });
    }
  },

  onHide() {
    if (this.data.nameSheetOpen && !this.data.nameBusy) this.setData({ nameSheetOpen: false });
  },

  onShow() {
    // 原生 tabBar 盖不住：切走再回来时确认层必须复位，避免误挂
    if (this.data.exitOpen) this.setData({ exitOpen: false });
    this.refreshMode();
    this.refreshCity();
    this.refreshAvatar();
    this.consumeRenameFlag();
  },

  // 家庭页点「去修改」跳转过来时自动唤起弹层；一次性读取后立即清除，防下次进 mine 误弹
  consumeRenameFlag() {
    const fk = require('../../utils/family-keys');
    const flag = fk.readRaw(fk.MINE_RENAME_FLAG_KEY);
    if (!flag) return;
    fk.removeRaw(fk.MINE_RENAME_FLAG_KEY);
    if (!store.isDemoMode() && !this.data.nameSheetOpen) this.editMyName();
  },

  // 头像只能由本人在自己手机上设置（微信不提供代设），读的是自己那条成员记录。
  refreshAvatar() {
    const self = this;
    if (store.isDemoMode()) { this.setData({ avatarUrl: '' }); return; }
    store.listMembers().then(function (list) {
      const me = (list || []).filter(function (m) { return m.isMe; })[0];
      self.setData({ avatarUrl: me ? (me.avatarUrl || '') : '' });
    });
  },

  onChooseAvatar(e) {
    const self = this;
    if (store.isDemoMode()) {
      wx.showToast({ title: '演示模式不支持设置头像', icon: 'none' });
      return;
    }
    const temp = e.detail && e.detail.avatarUrl;
    if (!temp) return;
    // 乐观预览：先用临时路径顶上，用户立刻看到结果，上传在后台进行。
    this.setData({ avatarUrl: temp });
    wx.showLoading({ title: '上传中' });
    store.uploadMyAvatar(temp).then(function (r) {
      wx.hideLoading();
      if (r && r.error) {
        self.refreshAvatar();
        wx.showToast({ title: r.error.message || '保存失败，请重试', icon: 'none' });
        return;
      }
      const url = (r.data && r.data.avatarUrl) || '';
      self.setData({ avatarUrl: url || temp });
      // 回落通道成功时提示口径要诚实：存法是 base64，不是对象存储
      wx.showToast({ title: (r.data && r.data.fallback) ? '头像已保存（兼容模式）' : '头像已更新', icon: 'success' });
    }).catch(function () {
      wx.hideLoading();
      self.refreshAvatar();
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    });
  },

  // 头像地址失效（签名过期）时不显示破图，回落首字；下次进页面会重新签名。
  onSelfAvatarError() {
    this.setData({ avatarUrl: '' });
  },

  // 长按头像清除：换错了不用去数据库改，也给「不想露脸」留出口。
  onClearAvatar() {
    const self = this;
    if (store.isDemoMode() || !this.data.avatarUrl) return;
    wx.showModal({
      title: '清除头像',
      content: '清除后家人会看到你的称呼首字，可以随时重新设置。',
      confirmText: '清除',
      confirmColor: '#b42318',
      success(res) {
        if (!res.confirm) return;
        store.clearMyAvatar().then(function (r) {
          if (r && r.error) {
            wx.showToast({ title: r.error.message || '清除失败', icon: 'none' });
            return;
          }
          self.setData({ avatarUrl: '' });
          wx.showToast({ title: '头像已清除', icon: 'success' });
        });
      },
    });
  },

  // 所在城市属设备本地状态，演示/正式共用；首页胶囊也可直接选择，两处读写同一份存储。
  refreshCity() {
    const city = store.getCity();
    this.setData({
      cityName: city ? city.city : '',
      cityArr: city ? [city.province || city.city, city.city, city.district || ''] : [],
    });
  },

  onCityChange(e) {
    const arr = (e.detail && e.detail.value) || [];
    if (!arr[1]) return;
    store.setCity({ province: arr[0] || '', city: arr[1], district: arr[2] || '' });
    weather.clearCache(weather.shortName(arr[1]));
    this.refreshCity();
    wx.showToast({ title: '已记录所在城市', icon: 'none' });
  },

  clearCity() {
    store.setCity(null);
    weather.clearCache();
    this.refreshCity();
    wx.showToast({ title: '已清除城市，首页不再显示天气', icon: 'none' });
  },

  refreshMode() {
    if (store.isDemoMode()) {
      this.setData({
        demoMode: true,
        avatarText: '演',
        profileName: '演示模式',
        profileSub: '示例数据只存这台设备 · 退出即清空',
        resetLabel: '退出演示',
        versionNote: '家事回声 · 演示模式 · 数据不上传',
      });
      return;
    }
    const ctx = store.getFamilyContext() || {};
    const name = ctx.meName || '我';
    this.setData({
      demoMode: false,
      meName: ctx.meName || '',
      avatarText: String(name).slice(0, 1),
      profileName: name + ' · 家庭成员',
      profileSub: '云端同步 · 仅家庭成员可见',
      resetLabel: '退出登录',
      versionNote: '家事回声 · 云端协作版 · 事务跨设备同步',
    });
  },

  // 改称呼：自绘输入弹层（支持字数实时计数与 1–12 字校验）；只改当前家庭自己那一条记录。
  editMyName() {
    if (this.data.demoMode || store.isDemoMode()) {
      wx.showToast({ title: '演示模式不支持修改称呼', icon: 'none' });
      return;
    }
    const cur = (store.getFamilyContext() || {}).meName || '';
    this.setData({
      nameSheetOpen: true,
      nameDraft: cur,
      nameDraftLen: Array.from(cur).length,
      nameCur: cur,
      nameError: '',
      nameBusy: false,
    });
  },

  onNameInput(e) {
    const v = (e && e.detail && e.detail.value) || '';
    this.setData({ nameDraft: v, nameDraftLen: Array.from(v).length, nameError: '' });
  },

  closeNameSheet() {
    if (this.data.nameBusy) return;
    this.setData({ nameSheetOpen: false, nameError: '' });
  },

  saveMyName() {
    const self = this;
    if (this.data.nameBusy) return;
    const v = (this.data.nameDraft || '').trim().replace(/\s+/g, ' ');
    const len = Array.from(v).length;
    if (!v) { this.setData({ nameError: '称呼不能为空' }); return; }
    if (len > 12) { this.setData({ nameError: '称呼最多 12 个字' }); return; }
    if (v === this.data.nameCur) { this.setData({ nameSheetOpen: false }); return; }
    const fid = (store.getFamilyContext() || {}).familyId;
    this.setData({ nameBusy: true, nameError: '' });
    store.updateMyName(v).then(function (r) {
      // 保存期间切了家：仅关层刷新，不把旧家结果提示到新家页面
      const nowFid = (store.getFamilyContext() || {}).familyId;
      if (nowFid == null || fid == null || String(nowFid) !== String(fid)) {
        self.setData({ nameBusy: false, nameSheetOpen: false });
        self.refreshMode();
        return;
      }
      if (r && r.error) {
        self.setData({ nameBusy: false, nameError: (r.error && r.error.message) || '保存失败，请重试' });
        return;
      }
      self.setData({ nameBusy: false, nameSheetOpen: false, nameDraft: v, nameDraftLen: Array.from(v).length, nameCur: v });
      self.refreshMode();
      wx.showToast({ title: '称呼已更新', icon: 'success' });
    }).catch(function () {
      self.setData({ nameBusy: false, nameError: '保存失败，请检查网络后重试' });
    });
  },

  showIdentity() {
    const name = (store.getFamilyContext() || {}).meName || '未设置';
    wx.showModal({
      title: '身份说明',
      content: '你在这个家庭的称呼是「' + name + '」。\n\n它只影响家人看到的称呼和事务归属，不代表权限高低。称呼可以随时在这里修改，改的是你自己那条成员记录，别人看不到你的微信号。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  toggleLock() {
    const next = !this.data.appLock;
    try { wx.setStorageSync(LOCK_KEY, next); } catch (e) {}
    this.setData({ appLock: next });
    wx.showToast({ title: next ? '应用锁已开启' : '应用锁已关闭', icon: 'none' });
  },

  showMoneyLocal() {
    wx.showModal({
      title: '金额与额度仅存本机',
      content: '记录里的金额、信贷/账号额度只保存在这台手机，不上传云端，家人端也看不到（回执里带金额的内容，家人看到的是「已完成」）。编辑金额时会留下修改记录，同样只在这台手机、只有你自己可见。换手机、重装或清缓存后会丢失，可在下方「复制金额清单」先备份。',
      showCancel: false,
      confirmText: '知道了'
    });
  },

  // 复制金额清单：把本机金额（压岁钱 + 账单）汇总成文本进剪贴板，换手机前的自救备份
  copyAmounts() {
    if (this.data.demoMode) { wx.showToast({ title: '演示模式没有正式金额数据', icon: 'none' }); return; }
    const giftStore = require('../../utils/gift-store');
    const billStore = require('../../utils/bill-store');
    const fmt = giftStore.fmtYuan;
    Promise.all([giftStore.listGifts(), billStore.listBills()]).then(function (rs) {
      const gifts = (rs[0] && !rs[0].error && rs[0].data) || [];
      const bills = (rs[1] && !rs[1].error && rs[1].data) || [];
      const lines = ['家序金额清单（仅本机数据备份）', ''];
      gifts.forEach(function (g) {
        if (!g.canEdit) return;
        const n = giftStore.getAmount(g.id);
        if (n > 0) lines.push('压岁钱' + (g.direction === 'out' ? '(给出)' : '') + ' ' + g.giftDate + ' ' + g.giver + ' ' + fmt(n));
      });
      bills.forEach(function (b) {
        if (!b.canEdit) return;
        const n = billStore.localAmountOf(b.id);
        if (n > 0) lines.push('账单 ' + b.title + ' ' + fmt(n));
      });
      if (lines.length <= 2) { wx.showToast({ title: '没有可备份的本机金额', icon: 'none' }); return; }
      wx.setClipboardData({
        data: lines.join('\n'),
        success: function () { wx.showToast({ title: '已复制到剪贴板', icon: 'success' }); },
      });
    }).catch(function () { wx.showToast({ title: '没取到数据，请稍后再试', icon: 'none' }); });
  },

  showPrivacy() {
    const content = this.data.demoMode
      ? '演示模式的示例数据只存在这台设备，不上传、不登录也能体验；退出演示后会全部清空。正式模式的数据按「仅自己 / 家人可见」分级，只有家庭成员可见。'
      : '默认私密，权限先于分享：每条记录可设「仅自己 / 家人可见」。数据仅对你所在家庭的成员可见，不对外公开；AI 不读取标记为不可读的内容，不替你发送消息。';
    wx.showModal({ title: '隐私说明', content: content, showCancel: false, confirmText: '知道了' });
  },

  openJiacang() {
    wx.navigateTo({ url: '/pages/jiacang/jiacang' });
  },

  exportData() {
    const demo = this.data.demoMode;
    taskStore.list().then(result => {
      const tasks = result.data || [];
      let text = '家事回声数据导出（JSON 摘要）\n共 ' + tasks.length + ' 条事务\n';
      if (demo) text += '（演示数据：退出演示后会全部清空，不会保留）\n';
      text += '\n';
      tasks.forEach(function (t) {
        text += '- ' + t.title + '（' + t.assignee + ' / ' + (t.state || '') + '）\n';
      });
      wx.setClipboardData({ data: text });
      wx.showToast({ title: '已复制到剪贴板', icon: 'success' });
    });
  },

  showRecycle() {
    // 演示模式的回收站同样可用（local-store 软删除）；退出演示会清空示例数据。
    wx.navigateTo({ url: '/pages/recycle/recycle' });
  },

  // 退出：演示模式清示例并回到正式入口；正式模式退出登录。
  // 自绘确认层替代 wx.showModal：真机上原生 modal 有静默失败的情况。
  resetDemo() {
    const demo = this.data.demoMode;
    if (demo) {
      const mine = store.countUserTasks();
      if (mine > 0) {
        this.setData({
          exitOpen: true,
          exitIsDemo: true,
          exitMineCount: mine,
          exitTitle: '退出演示',
          exitDesc: '你在这台设备上记了 ' + mine + ' 条（不含示例）。可以保留，登录或创建家庭后再导入；也可以全部清空。',
          exitBtn: '保留 ' + mine + ' 条并退出',
        });
        return;
      }
    }
    this.setData({
      exitOpen: true,
      exitIsDemo: demo,
      exitMineCount: 0,
      exitTitle: demo ? '退出演示' : '退出登录',
      exitDesc: demo
        ? '示例数据只存在这台设备上，退出后会被清空，不会保留。接下来需要微信登录或创建家庭，才能记录你自己的事。'
        : '退出后本机不再显示家庭数据；云端数据不会删除，重新登录后仍可恢复。',
      exitBtn: demo ? '清空示例并退出' : '退出登录',
    });
  },

  cancelExit() {
    this.setData({ exitOpen: false });
  },

  noop() {},

  // 保留自建记录 → 写入本机待导入清单，登录/建家庭后由 setup 询问导入。
  confirmExitKeep() {
    const list = store.extractUserTasks();
    store.savePendingImport(list);
    const pending = store.getPendingImport().length;
    this.setData({ exitOpen: false });
    this._leave('已保留 ' + pending + ' 条，登录后可导入');
  },

  confirmExitClear() {
    const demo = this.data.exitIsDemo;
    this.setData({ exitOpen: false });
    this._leave(demo ? '已退出演示' : '已退出');
  },

  _leave(tip) {
    // 清 demo_* 失败也必须回正式入口，避免「点了没反应」。
    let p = null;
    try {
      p = store.signOut();
    } catch (e) {
      try { store.setMode('live'); } catch (e2) {}
    }
    Promise.resolve(p).catch(function () {
      try { store.setMode('live'); } catch (e3) {}
    }).then(function () {
      wx.showToast({ title: tip || '已退出', icon: 'none', duration: 1500 });
      wx.reLaunch({
        url: '/pages/setup/setup',
        fail: function () { wx.reLaunch({ url: '/pages/onboarding/onboarding' }); },
      });
    });
  },

  // 引导复现：重置为 pending，返回首页即可再次看到引导卡。
  replayGuide() {
    store.resetGuide();
    wx.showToast({ title: '引导已重置，回首页查看', icon: 'none' });
  },

  showPro() {
    wx.showModal({
      title: '家事回声 · 订阅',
      content: '免费版：30 事务 / 30 次 AI 每月\nPro 年付 ¥98/年\n家庭版 ¥168/年（5 人）\n\n演示版不接支付；正式版经 App 内购订阅。',
      showCancel: false,
      confirmText: '知道了',
    });
  },
});
