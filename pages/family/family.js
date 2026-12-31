const store = require('../../utils/store');
const preset = require('../../utils/setup-preset');
const nameKit = require('../../utils/family-name-kit');

Page({
  data: {
    familyName: '我的家',
    familyIcon: '',
    badgePreview: preset.familyBadge('', '我的家'),
    members: [],
    realCount: 0,
    virtualCount: 0,
    activeName: '我',
    inviteCode: '',
    inviteCodeDisplay: '',
    demoMode: false,
    canSwitch: false,
    // 单家庭也可新建/加入第二个家（S0'）：正式模式恒显入口，1 家直达建家页、≥2 家开切家层
    canManageFamily: false,
    familySwitchText: '',
    // ready 正常展示 / noFamily 未创建也未加入家庭（给出路，不再展示无效邀请码卡）
    pageState: 'ready',
    membersError: '',
    // 仅创建者（管理员）可重置邀请码
    myRoleIsAdmin: false,
    // 家庭名修改（方案 0.2）：仅本家庭创建者（myRoleIsAdmin 与云端 owner_id 一致）可见
    canRenameFamily: false,
    renameOpen: false,
    renameDraft: '',
    renameDraftCount: 0,
    renameError: '',
    renameBusy: false,
    // 改名弹层与建家页完全对齐：模板 / 贴纸更多 / 光标链 / 重名硬拦 / 徽章选盘
    renameIcon: '',
    renameBadgePreview: preset.familyBadge('', ''),
    renameTemplates: nameKit.TEMPLATES,
    renameStickers: nameKit.STICKERS,
    renameStickersMore: nameKit.STICKERS_MORE,
    badgeOptions: [{ value: '', label: '色块' }].concat(nameKit.ICON_ALLOWED.map(function (v) { return { value: v, label: v }; })),
    renameStickerMoreOpen: false,
    renameFocus: false,
    renameCursor: 0,
    renameActiveTemplate: '',
    renameDupHint: '',
    renameDupSuggestion: '',
    renameDupTemplate: '',
    // 占位（待加入）成员改名：本家正式成员可用，RPC 同步更新名下任务冗余称呼
    guestRenameOpen: false,
    guestRenameRowId: 0,
    guestRenameDraft: '',
    guestRenameDraftCount: 0,
    guestRenameError: '',
    guestRenameBusy: false,
    // 邀请卡收纳：≥2 真实成员（虚拟占位不计）后卡片隐藏，入口移到成员卡「＋邀请」
    inviteFolded: false,
    membersLoaded: false,
    inviteSheetOpen: false,
    // 本周家事摘要（任务拉取失败时保持 null → 卡片整体隐藏，避免「完成 0 件」误导）
    digest: null,
    // 一人多号：检测到重复称呼时提示区分
    dupHint: false,
    // 多家庭切换器
    familyList: [],
    multiFamily: false,
    familySwitchOpen: false,
    currentFamilyId: '',
    // 统一「＋加家人」半屏层：复用 setup-preset 的 chips 与可编辑行口径
    addMemberOpen: false,
    addMemberRows: [],
    addMemberChips: preset.chipsState([]),
    addMemberFreeText: '',
    addMemberError: '',
    addMemberBusy: false,
    // 整批撤销量化确认防重入
    clearGuestsBusy: false,
  },

  // 只保留 onShow：首次进入时 onLoad 与 onShow 必然连续触发，双入口会让成员查询重复发两次。
  onShow() { this.load(); },

  load() {
    const self = this;
    const ctx = store.getFamilyContext() || {};
    const demo = store.isDemoMode();
    if (demo && (this.data.addMemberOpen || this.data.addMemberBusy)) {
      this.setData({ addMemberOpen: false, addMemberBusy: false });
    }
    this._epoch = typeof store.getFamilyEpoch === 'function' ? store.getFamilyEpoch() : 0;
    const familyList = typeof store.getFamilyList === 'function' ? (store.getFamilyList() || []) : [];
    if (!demo && !(ctx && ctx.familyId)) {
      // 未建家庭：引导去 setup 页，而不是展示永远为空的邀请码卡。
      this.setData({
        demoMode: false, familyName: '我的家', members: [], realCount: 0, virtualCount: 0,
        inviteCode: '', canSwitch: false, canManageFamily: false, familySwitchText: '',
        membersError: '', pageState: 'noFamily',
        familyList: [], multiFamily: false, familySwitchOpen: false,
        canRenameFamily: false, renameOpen: false, renameBusy: false, renameError: '',
        guestRenameOpen: false, guestRenameBusy: false, guestRenameError: '',
        addMemberOpen: false, addMemberRows: [], addMemberChips: preset.chipsState([]),
        addMemberFreeText: '', addMemberError: '', addMemberBusy: false, clearGuestsBusy: false,
      });
      return;
    }
    const famName = demo ? '演示家庭' : (ctx.familyName || '我的家');
    const famIcon = demo ? '' : preset.iconOrDefault(ctx.familyIcon);
    this.setData({
      familyName: famName,
      familyIcon: famIcon,
      badgePreview: preset.familyBadge(famIcon, famName),
      inviteCode: ctx.inviteCode || '',
      inviteCodeDisplay: preset.formatInviteCode(ctx.inviteCode || ''),
      demoMode: demo,
      membersError: '',
      pageState: 'ready',
      membersLoaded: false,
      inviteSheetOpen: false,
      familyList: this._decorateFamilyList(familyList),
      multiFamily: familyList.length >= 2,
      canManageFamily: !demo,
      familySwitchText: demo ? '' : (familyList.length >= 2 ? '切换家庭 · ' + familyList.length + ' 个' : '＋ 新建或加入家庭'),
      familySwitchOpen: false,
      currentFamilyId: ctx.familyId || '',
      canRenameFamily: false, renameOpen: false, renameBusy: false, renameError: '',
      guestRenameOpen: false, guestRenameBusy: false, guestRenameError: '',
      addMemberOpen: false, addMemberBusy: false,
    });
    store.listMembersDetail().then(function (r) {
      if (self._epoch !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== self._epoch) return;
      const list = (r && Array.isArray(r.data)) ? r.data : [];
      if (r && r.error) {
        // 失败态与空态分开：弱网/会话失效时不再伪装成「还没有家庭成员」。
        self.setData({ members: [], realCount: 0, virtualCount: 0, membersError: (r.error && r.error.message) || '成员加载失败', membersLoaded: true, inviteFolded: false, canRenameFamily: false });
        return;
      }
      const me = list.filter(function (m) { return m.isMe; })[0];
      const realNames = list.filter(function (m) { return !m.isVirtual; }).map(function (m) { return m.name; });
      const realCount = list.filter(function (m) { return !m.isVirtual; }).length;
      self.setData({
        members: list,
        realCount: realCount,
        virtualCount: list.filter(function (m) { return m.isVirtual; }).length,
        membersError: '',
        activeName: me ? me.name : (list[0] ? list[0].name : '我'),
        // 正式模式操作者恒为登录用户，不提供视角切换。
        canSwitch: demo,
        myRoleIsAdmin: !demo && !!me && me.role === '管理员',
        canRenameFamily: !demo && !!me && me.role === '管理员',
        // 待认领虚拟成员不算「有成员」：还没真正进来，邀请仍是高频动作。
        inviteFolded: realCount >= 2,
        membersLoaded: true,
        dupHint: new Set(realNames).size !== realNames.length,
      });
    });
    if (!demo && typeof store.getInviteCode === 'function') {
      store.getInviteCode().then(function (code) {
        if (code && (typeof store.getFamilyEpoch !== 'function' || store.getFamilyEpoch() === self._epoch)) {
          self.setData({ inviteCode: code, inviteCodeDisplay: preset.formatInviteCode(code) });
        }
      }).catch(function () {});
    }
    this.loadDigest();
  },

  // 本周家事摘要：纯前端聚合（周一为周起点）。任务失败→摘要卡隐藏；家藏失败→该项计 0。
  loadDigest() {
    const self = this;
    // 摘要是增强能力：环境缺 API（如旧测试桩）时静默跳过，绝不影响页面主功能。
    if (typeof store.createTaskStore !== 'function') return;
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)).getTime();
    const tasksP = store.createTaskStore().list().then(function (r) {
      if (r && r.error) return { error: r.error };
      const ts = (r && r.data) || [];
      return {
        // 本周完成以 done_at（doneAt）为准；未迁移库 / 旧本地数据 doneAt=0 时回退 updated_at 近似。
        done: ts.filter(function (t) { return t.viewType === 'done' && (t.doneAt || t.updatedAt || t.dueAt || 0) >= monday; }).length,
        pending: ts.filter(function (t) { return t.state !== 'done'; }).length,
      };
    });
    let homeP;
    try {
      const hs = require('../../utils/home-store').createStore();
      const ctx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      homeP = (hs && typeof hs.list === 'function')
        ? hs.list({ familyId: ctx.familyId }).then(function (r) {
            const items = (r && !r.error && Array.isArray(r.data)) ? r.data : [];
            return items.filter(function (it) {
              const c = it && it.createdAt ? Date.parse(it.createdAt) : 0;
              return c >= monday;
            }).length;
          })
        : Promise.resolve(0);
    } catch (e) { homeP = Promise.resolve(0); }
    Promise.all([tasksP, homeP]).then(function (pair) {
      if (!pair[0] || pair[0].error) return;
      if (typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== self._epoch) return;
      self.setData({ digest: { done: pair[0].done, homeNew: Math.max(pair[1] || 0, 0), pending: pair[0].pending } });
    }).catch(function () {});
  },

  goReport() { wx.navigateTo({ url: '/pages/report/report' }); },
  openInviteSheet() { this.setData({ inviteSheetOpen: true }); },
  closeInviteSheet() { this.setData({ inviteSheetOpen: false }); },
  noop() {},

  retryMembers() { this.load(); },
  // 新建/加入另一个家庭：带 mode=add 直达建家表单，不清当前 ctx
  goSetup() { wx.navigateTo({ url: '/pages/setup/setup?mode=add' }); },
  // 1 家直达建家表单；≥2 家打开切家半屏层（底部仍可新建/加入）
  onFamilyEntryTap() {
    if (this.data.multiFamily) this.openFamilySwitch();
    else this.goSetup();
  },

  // 家庭切换器：≥2 家时露出；列表项显示家庭名 + 本家称呼 + 角色 + 成员数
  _decorateFamilyList(list) {
    return (Array.isArray(list) ? list : []).map(function (x) {
      const b = preset.familyBadge(x.familyIcon, x.familyName || '我的家');
      return Object.assign({}, x, { badgeIcon: b.icon, badgeChar: b.char, badgeColor: b.color });
    });
  },
  _knownFamilies() {
    const list = (typeof store.getFamilyList === 'function' ? (store.getFamilyList() || []) : []);
    return list.map(function (x) { return { id: x.familyId, name: x.familyName || x.name || '' }; });
  },
  _currentFamilyId() {
    const ctx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
    return ctx.familyId != null ? ctx.familyId : this.data.currentFamilyId;
  },
  _syncRenameBadgePreview() {
    this.setData({ renameBadgePreview: preset.familyBadge(this.data.renameIcon, this.data.renameDraft) });
  },
  // 本人家庭内完全同名硬拦（排除自身，归一化口径）；命中给「加 · N」与「换模板」一键动作
  _checkRenameDuplicate(name) {
    const v = nameKit.normalizeName(name == null ? this.data.renameDraft : name);
    const known = this._knownFamilies();
    const dup = v ? nameKit.findDuplicateFamilyName(known, v, this._currentFamilyId()) : null;
    if (!dup) {
      this.setData({ renameDupHint: '', renameDupSuggestion: '', renameDupTemplate: '' });
      return false;
    }
    const dupName = nameKit.normalizeName(dup.name || dup.familyName || '');
    let tpl = '';
    for (let i = 0; i < nameKit.TEMPLATES.length; i++) {
      const t = nameKit.TEMPLATES[i];
      if (nameKit.normalizeName(t) !== v && !nameKit.findDuplicateFamilyName(known, t, this._currentFamilyId())) { tpl = t; break; }
    }
    this.setData({
      renameDupHint: '你已有一个叫「' + dupName + '」的家啦，换个名字，或加个小后缀区分一下？',
      renameDupSuggestion: nameKit.suggestUniqueName(known, v),
      renameDupTemplate: tpl,
    });
    return true;
  },
  openFamilySwitch() {
    const list = typeof store.getFamilyList === 'function' ? (store.getFamilyList() || []) : [];
    this.setData({ familyList: this._decorateFamilyList(list), multiFamily: list.length >= 2, familySwitchOpen: true });
  },
  closeFamilySwitch() { this.setData({ familySwitchOpen: false }); },

  // 家庭名修改：仅当前家庭创建者；与建家页完全对齐（模板/贴纸/光标/重名/徽章），走 rename_family + set_family_icon RPC
  openRenameFamily() {
    if (!this.data.canRenameFamily || this.data.demoMode) return;
    const cur = this.data.familyName || '';
    const icon = preset.iconOrDefault(this.data.familyIcon);
    // 入口同步 epoch，防「打开弹层后切家」再保存导致串写
    this._epoch = (typeof store.getFamilyEpoch === 'function') ? store.getFamilyEpoch() : this._epoch;
    this.setData({
      renameOpen: true,
      renameDraft: cur,
      renameDraftCount: preset.cpLen(cur),
      renameIcon: icon,
      renameBadgePreview: preset.familyBadge(icon, cur),
      renameCursor: cur.length,
      renameFocus: false,
      renameActiveTemplate: '',
      renameStickerMoreOpen: false,
      renameDupHint: '',
      renameDupSuggestion: '',
      renameDupTemplate: '',
      renameError: '',
      renameBusy: false,
    });
  },
  closeRenameFamily() {
    if (this.data.renameBusy) return;
    this.setData({ renameOpen: false, renameError: '' });
  },
  onRenameInput(e) {
    const d = e && e.detail || {};
    const v = String(d.value || '');
    this.setData({
      renameDraft: v,
      renameDraftCount: preset.cpLen(v),
      renameCursor: d.cursor == null ? v.length : preset.normalizeCursor(v, d.cursor),
      renameActiveTemplate: '',
      renameError: '',
      renameDupHint: '',
      renameDupSuggestion: '',
      renameDupTemplate: '',
    });
    this._syncRenameBadgePreview();
  },
  onRenameFocus(e) {
    const d = e && e.detail || {};
    this.setData({
      renameFocus: true,
      renameCursor: d.cursor == null ? this.data.renameDraft.length : preset.normalizeCursor(this.data.renameDraft, d.cursor),
    });
  },
  onRenameBlur() {
    this.setData({ renameFocus: false });
    this._checkRenameDuplicate();
  },
  onRenameSelection(e) {
    const d = e && e.detail || {};
    if (d.cursor != null) {
      this.setData({ renameCursor: preset.normalizeCursor(this.data.renameDraft, d.cursor) });
    }
  },
  tapRenameTemplate(e) {
    const tpl = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value;
    const r = nameKit.applyTemplate(tpl);
    const patch = {
      renameDraft: r.familyName, renameActiveTemplate: tpl, renameDraftCount: preset.cpLen(r.familyName),
      renameCursor: r.cursor, renameFocus: true, renameError: '',
      renameDupHint: '', renameDupSuggestion: '', renameDupTemplate: '',
    };
    const icon = nameKit.iconForTemplate(tpl);
    if (icon) patch.renameIcon = icon;
    this.setData(patch);
    this._syncRenameBadgePreview();
    this._checkRenameDuplicate(r.familyName);
  },
  lockRenameCursor() { this._lockedRenameCursor = this.data.renameCursor; },
  tapRenameSticker(e) {
    const st = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value;
    const cur = this._lockedRenameCursor != null ? this._lockedRenameCursor : this.data.renameCursor;
    const r = nameKit.insertSticker(this.data.renameDraft, st, cur);
    this._lockedRenameCursor = null;
    if (!r.ok) {
      this.setData({ renameError: r.error, renameCursor: r.cursor });
      return;
    }
    this.setData({
      renameDraft: r.familyName,
      renameActiveTemplate: '',
      renameDraftCount: preset.cpLen(r.familyName),
      renameCursor: r.cursor,
      renameFocus: true,
      renameError: '',
      renameDupHint: '',
      renameDupSuggestion: '',
      renameDupTemplate: '',
    });
    this._syncRenameBadgePreview();
    this._checkRenameDuplicate(r.familyName);
  },
  toggleRenameStickerMore() { this.setData({ renameStickerMoreOpen: !this.data.renameStickerMoreOpen }); },
  tapRenameBadge(e) {
    const v = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value) || '';
    if (v !== '' && preset.iconOrDefault(v) === '') return;
    this.setData({ renameIcon: v, renameError: '' });
    this._syncRenameBadgePreview();
  },
  applyRenameDupSuggestion() {
    const s = this.data.renameDupSuggestion;
    if (!s) return;
    this.setData({
      renameDraft: s, renameDraftCount: preset.cpLen(s), renameCursor: s.length, renameActiveTemplate: '',
      renameError: '', renameDupHint: '', renameDupSuggestion: '', renameDupTemplate: '',
    });
    this._syncRenameBadgePreview();
  },
  applyRenameDupTemplate() {
    const t = this.data.renameDupTemplate;
    if (!t) return;
    const r = nameKit.applyTemplate(t);
    const patch = {
      renameDraft: r.familyName, renameActiveTemplate: t, renameDraftCount: preset.cpLen(r.familyName),
      renameCursor: r.cursor, renameFocus: true,
      renameError: '', renameDupHint: '', renameDupSuggestion: '', renameDupTemplate: '',
    };
    const icon = nameKit.iconForTemplate(t);
    if (icon) patch.renameIcon = icon;
    this.setData(patch);
    this._syncRenameBadgePreview();
  },
  submitRenameFamily() {
    const self = this;
    if (this.data.renameBusy) return;
    if (!this.data.canRenameFamily || this.data.demoMode) {
      this.setData({ renameError: '仅本家庭创建者可修改家庭名' });
      return;
    }
    // 与 cloud-store normalizeTitle / 云端 REGEXP_REPLACE 同口径：去首尾空格、合并连续空白
    const name = nameKit.normalizeName(this.data.renameDraft);
    const icon = preset.iconOrDefault(this.data.renameIcon);
    const len = preset.cpLen(name);
    if (!name) { this.setData({ renameError: '家庭名不能为空' }); return; }
    if (len > 20) { this.setData({ renameError: '家庭名需为 1–20 个字（当前 ' + len + ' 字）' }); return; }
    if (this._checkRenameDuplicate(name)) return;
    const curName = nameKit.normalizeName(this.data.familyName);
    const curIcon = preset.iconOrDefault(this.data.familyIcon);
    if (name === curName && icon === curIcon) { this.setData({ renameOpen: false, renameError: '' }); return; }
    const epoch = this._epoch;
    this.setData({ renameBusy: true, renameError: '' });
    // 仅改徽章走独立 RPC；改名走 renameFamily（云端内部仅在徽章变化时追加 set_family_icon）
    const req = (name === curName) ? store.setFamilyIcon(icon) : store.renameFamily(name, icon);
    req.then(function (r) {
      // 保存期间切过家则丢弃本次回写并关闭弹层，防止旧家名字/徽章覆盖新家标题
      if ((r && r.stale) || (epoch !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== epoch)) {
        self.setData({ renameBusy: false, renameOpen: false });
        return;
      }
      if (!r || r.error) {
        self.setData({ renameBusy: false, renameError: (r && r.error && r.error.message) || '修改失败，请稍后重试' });
        return;
      }
      const finalName = (r.data && r.data.familyName) || name;
      const finalIcon = (r.data && r.data.familyIcon !== undefined) ? preset.iconOrDefault(r.data.familyIcon) : icon;
      self.setData({
        familyName: finalName,
        familyIcon: finalIcon,
        badgePreview: preset.familyBadge(finalIcon, finalName),
        renameOpen: false,
        renameBusy: false,
        renameDraft: finalName,
        familyList: self._decorateFamilyList(typeof store.getFamilyList === 'function' ? (store.getFamilyList() || []) : self.data.familyList),
      });
      wx.showToast({ title: name === curName ? '家庭徽章已更新' : '家里换新名字啦', icon: 'success' });
    }).catch(function () {
      self.setData({ renameBusy: false, renameError: '修改失败，请检查网络后重试' });
    });
  },
  switchFamily(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (id == null || String(id) === '') return;
    const cur = store.getFamilyContext() || {};
    if (String(cur.familyId) === String(id)) { this.closeFamilySwitch(); return; }
    const self = this;
    store.switchFamily(id).then(function (r) {
      if (r && r.error) {
        wx.showToast({ title: (r.error && r.error.message) || '切换失败', icon: 'none' });
        return;
      }
      self.setData({ familySwitchOpen: false });
      wx.reLaunch({ url: '/pages/index/index' });
    });
  },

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
            self.setData({ inviteCode: r.data, inviteCodeDisplay: preset.formatInviteCode(r.data) });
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

  // 成员卡「盘点 ›」：进入该成员的人员盘点页（catchtap，不触发 switchPerspective）
  goInventory(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/inventory/inventory' + (id ? '?memberId=' + encodeURIComponent(id) : '') });
  },

  switchPerspective(e) {
    if (!this.data.canSwitch) {
      const id = e.currentTarget.dataset.id;
      const self = this;
      const m = this.data.members.filter(function (x) { return x.id === id; })[0];
      if (!m) return;
      if (m.isVirtual) { this.manageVirtual(m); return; }
      const mine = m.isMe;
      const modalOpt = {
        title: mine ? '这是你自己' : '家庭成员',
        content: mine
          ? '你在这个家庭的称呼是「' + m.name + '」。称呼在每个家庭可不同，修改只影响当前家庭。'
          : m.name + ' · ' + m.role + '\n\n你只能以自己的身份操作事务，不能代替家人接下或完成——这样每条记录的责任人才是可信的。',
        showCancel: mine,
        confirmText: mine ? '去修改' : '知道了',
        success(res) {
          if (!mine || !res || !res.confirm) return;
          const fk = require('../../utils/family-keys');
          fk.writeRaw(fk.MINE_RENAME_FLAG_KEY, String(Date.now()));
          wx.switchTab({ url: '/pages/mine/mine' });
        },
      };
      if (mine) modalOpt.cancelText = '知道了';
      wx.showModal(modalOpt);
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

  // 占位成员管理：修改称呼 / 邀请本人微信加入 / 合并给已加入成员 / 移除占位。
  manageVirtual(m) {
    const self = this;
    if (!m || !m.isVirtual) return;
    wx.showActionSheet({
      itemList: ['修改称呼', '邀请本人微信加入', '合并给已加入成员', '移除这个占位'],
      success: function (res) {
        if (!res || res.tapIndex === undefined) return;
        if (res.tapIndex === 0) { self.openGuestRename(m); return; }
        if (res.tapIndex === 1) {
          self.copyInvite();
          return;
        }
        if (res.tapIndex === 2) self.mergeVirtual(m);
        if (res.tapIndex === 3) self.removeVirtual(m);
      },
    });
  },

  openGuestRename(m) {
    if (!m || !m.isVirtual || !m.memberRowId) return;
    if (this.data.demoMode) {
      wx.showToast({ title: '演示模式不支持修改称呼', icon: 'none' });
      return;
    }
    const cur = String(m.name || '');
    this.setData({
      guestRenameOpen: true,
      guestRenameRowId: m.memberRowId,
      guestRenameDraft: cur,
      guestRenameDraftCount: Array.from(cur).length,
      guestRenameError: '',
      guestRenameBusy: false,
    });
  },

  closeGuestRename() {
    if (this.data.guestRenameBusy) return;
    this.setData({ guestRenameOpen: false, guestRenameError: '' });
  },

  onGuestRenameInput(e) {
    const v = (e && e.detail && typeof e.detail.value === 'string') ? e.detail.value : '';
    this.setData({ guestRenameDraft: v, guestRenameDraftCount: Array.from(v).length, guestRenameError: '' });
  },

  submitGuestRename() {
    const self = this;
    if (this.data.guestRenameBusy || !this.data.guestRenameOpen) return;
    if (this.data.demoMode) { this.setData({ guestRenameError: '演示模式不支持修改称呼' }); return; }
    const name = String(this.data.guestRenameDraft || '').trim();
    const len = Array.from(name).length;
    if (!name || len > 12) {
      this.setData({ guestRenameError: '称呼需为 1–12 个字' + (len > 12 ? '（当前 ' + len + ' 字）' : '') });
      return;
    }
    const rowId = Number(this.data.guestRenameRowId);
    const current = (this.data.members || []).filter(function (m) { return Number(m.memberRowId) === rowId; })[0];
    if (current && String(current.name || '').trim() === name) {
      this.setData({ guestRenameOpen: false, guestRenameError: '' });
      return;
    }
    // 前端预检同名（排除自身），云端 RPC 仍为最终裁决
    const dup = (this.data.members || []).some(function (m) {
      return Number(m.memberRowId) !== rowId && String(m.name || '').trim() === name;
    });
    if (dup) {
      this.setData({ guestRenameError: '本家已有同名成员「' + name + '」，请换一个称呼' });
      return;
    }
    const epoch = this._epoch;
    this.setData({ guestRenameBusy: true, guestRenameError: '' });
    store.renameGuestMember(rowId, name).then(function (r) {
      // 保存期间切过家：丢弃回写并关闭弹层，防止旧家目标在新家触发刷新覆盖
      if (epoch !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== epoch) {
        self.setData({ guestRenameBusy: false, guestRenameOpen: false });
        return;
      }
      if (!r || r.error) {
        self.setData({ guestRenameBusy: false, guestRenameError: (r && r.error && r.error.message) || '修改失败，请稍后重试' });
        return;
      }
      self.setData({ guestRenameOpen: false, guestRenameBusy: false, guestRenameRowId: 0, guestRenameError: '' });
      wx.showToast({ title: '称呼已修改', icon: 'success' });
      self.load();
    }).catch(function () {
      self.setData({ guestRenameBusy: false, guestRenameError: '修改失败，请检查网络后重试' });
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

  // ---------- 统一「＋加家人」半屏层（与建家 v2.4 同口径） ----------
  openAddMember() {
    if (this.data.demoMode) {
      wx.showToast({ title: '演示模式不支持添加家人', icon: 'none' });
      return;
    }
    this._epoch = typeof store.getFamilyEpoch === 'function' ? store.getFamilyEpoch() : this._epoch;
    this.setData({
      addMemberOpen: true, addMemberRows: [], addMemberChips: preset.chipsState([]),
      addMemberFreeText: '', addMemberError: '', addMemberBusy: false,
    });
  },

  closeAddMember() {
    if (this.data.addMemberBusy) return;
    this.setData({ addMemberOpen: false, addMemberError: '' });
  },

  _addMemberCap() { return Math.max(0, preset.MAX_PRESET_ROWS - Number(this.data.virtualCount || 0)); },

  _syncAddRows(rows) {
    this.setData({ addMemberRows: rows, addMemberChips: preset.chipsState(rows), addMemberError: '' });
  },

  tapAddMemberChip(e) {
    const label = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.label;
    const rows = this.data.addMemberRows || [];
    const idx = rows.findIndex(function (r) { return r.type === label; });
    if (idx >= 0) {
      this._syncAddRows(preset.removeRow(rows, rows[idx].id));
      return;
    }
    if (rows.length >= this._addMemberCap()) {
      this.setData({ addMemberError: '最多预置 10 位待加入家人' });
      return;
    }
    this._syncAddRows(rows.concat([preset.makeRow(label)]));
  },

  addAnotherChildRow() {
    const rows = this.data.addMemberRows || [];
    if (rows.length >= this._addMemberCap()) {
      this.setData({ addMemberError: '最多预置 10 位待加入家人' });
      return;
    }
    const last = rows[rows.length - 1];
    this._syncAddRows(rows.concat([preset.makeRow(last ? last.type : '孩子')]));
  },

  onAddMemberName(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const v = e && e.detail && e.detail.value;
    this._syncAddRows(preset.setRowName(this.data.addMemberRows, id, v));
  },

  removeAddMemberRow(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    this._syncAddRows(preset.removeRow(this.data.addMemberRows, id));
  },

  onAddMemberFreeText(e) {
    this.setData({ addMemberFreeText: (e && e.detail && e.detail.value) || '', addMemberError: '' });
  },

  submitAddMembers() {
    const self = this;
    if (this.data.addMemberBusy || !this.data.addMemberOpen) return;
    if (this.data.demoMode) { this.setData({ addMemberError: '演示模式不支持添加家人' }); return; }
    const rows = this.data.addMemberRows || [];
    const freeText = this.data.addMemberFreeText || '';
    if (preset.hasOverlongName(rows, freeText)) {
      this.setData({ addMemberError: '称呼需为 1–12 个字' });
      return;
    }
    const cap = this._addMemberCap();
    const used = {};
    (this.data.members || []).forEach(function (m) {
      const n = String((m && m.name) || '').trim();
      if (n) used[n] = true;
    });
    const ctx = store.getFamilyContext() || {};
    if (ctx.meName) used[String(ctx.meName).trim()] = true;
    const cand = [];
    const push = function (raw) {
      const n = String(raw || '').trim();
      if (!n || used[n] || preset.cpLen(n) > preset.MEMBER_NAME_MAX || cand.indexOf(n) !== -1) return;
      if (cand.length < cap) cand.push(n);
    };
    rows.forEach(function (r) { push(r && r.name); });
    preset.parseInviteNames(freeText, '', cap).forEach(push);
    if (!cand.length) {
      this.setData({ addMemberError: '请至少填写一位家人称呼（且不与现有成员重名）' });
      return;
    }
    const epoch = this._epoch;
    this.setData({ addMemberBusy: true, addMemberError: '' });
    const okNames = [];
    const failed = [];
    const step = function (i) {
      if (epoch !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== epoch) {
        self.setData({ addMemberBusy: false, addMemberOpen: false });
        return;
      }
      if (i >= cand.length) {
        self.setData({
          addMemberBusy: false, addMemberOpen: false, addMemberRows: [],
          addMemberChips: preset.chipsState([]), addMemberFreeText: '', addMemberError: '',
        });
        wx.showToast({
          title: failed.length ? '已添加 ' + okNames.length + ' 位，' + failed.length + ' 位失败' : '已添加 ' + okNames.length + ' 位待加入',
          icon: 'none', duration: 2000,
        });
        self.load();
        return;
      }
      Promise.resolve(store.addGuestMember(cand[i])).then(function (r) {
        if (r && !r.error && r.data) okNames.push(cand[i]); else failed.push(cand[i]);
        step(i + 1);
      }).catch(function () { failed.push(cand[i]); step(i + 1); });
    };
    step(0);
  },

  // 一键整批撤销：先汇总名下未完成任务数做量化确认，再逐条移除并释放任务
  clearAllVirtual() {
    const self = this;
    if (this.data.clearGuestsBusy || this.data.demoMode) return;
    const guests = (this.data.members || []).filter(function (m) { return m && m.isVirtual; });
    if (!guests.length) return;
    const names = guests.map(function (m) { return m.name || '家人'; }).join('、');
    this._epoch = typeof store.getFamilyEpoch === 'function' ? store.getFamilyEpoch() : this._epoch;
    const epoch = this._epoch;
    this.setData({ clearGuestsBusy: true });
    Promise.all(guests.map(function (m) {
      return Promise.resolve(store.countAssigneeTasks(m.id)).then(function (r) {
        return (r && !r.error && Number(r.data)) || 0;
      }).catch(function () { return 0; });
    })).then(function (counts) {
      if (epoch !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== epoch) {
        self.setData({ clearGuestsBusy: false });
        return;
      }
      const total = counts.reduce(function (a, b) { return a + b; }, 0);
      self.setData({ clearGuestsBusy: false });
      wx.showModal({
        title: '清空所有「待加入」占位',
        content: '共 ' + guests.length + ' 个占位将被移除；名下 ' + total + ' 条未完成任务会变成「待认领」。\n\n' + names,
        confirmText: '确认清空',
        confirmColor: '#b42318',
        success: function (r) {
          if (!r || !r.confirm) return;
          const ep = self._epoch;
          self.setData({ clearGuestsBusy: true });
          let released = 0, done = 0, failed = 0;
          const step = function (i) {
            if (ep !== undefined && typeof store.getFamilyEpoch === 'function' && store.getFamilyEpoch() !== ep) {
              self.setData({ clearGuestsBusy: false });
              return;
            }
            if (i >= guests.length) {
              self.setData({ clearGuestsBusy: false });
              wx.showToast({
                title: failed ? '已移除 ' + done + ' 个，' + failed + ' 个失败'
                  : '已移除 ' + done + ' 个占位，释放 ' + released + ' 条任务',
                icon: 'none', duration: 2000,
              });
              self.load();
              return;
            }
            Promise.resolve(store.removeGuestMember(guests[i].memberRowId)).then(function (res) {
              if (res && !res.error) {
                done++;
                released += (res.data && res.data.tasksReleased != null) ? Number(res.data.tasksReleased) : (counts[i] || 0);
              } else failed++;
              step(i + 1);
            }).catch(function () { failed++; step(i + 1); });
          };
          step(0);
        },
      });
    }).catch(function () { self.setData({ clearGuestsBusy: false }); });
  },

  onShareAppMessage() {
    const code = this.data.inviteCode || '';
    return {
      title: '邀请你加入家庭协作，共同跟进家事安排',
      path: code ? '/pages/join/join?inviteCode=' + encodeURIComponent(code) : '/pages/index/index',
    };
  },
});
