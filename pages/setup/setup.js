const store = require('../../utils/cloud-store');
// 只读设备本地状态（模式 / 是否已引导），不触发任何云端请求。
const facade = require('../../utils/store');
const fkeys = require('../../utils/family-keys');
const preset = require('../../utils/setup-preset');
const nameKit = require('../../utils/family-name-kit');

const randomInvite = preset.randomInvite;

// 兼容既有静态约束：自由输入解析与本地待邀请名单入口保留
function parseInviteNames(text, selfName) { return preset.parseInviteNames(text, selfName); }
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
    activeTemplate: '我们的家',
    familyNameLen: preset.cpLen('我们的家'),
    nameCursor: '我们的家'.length,
    nameFocus: false,
    stickerMoreOpen: false,
    familyIcon: '',
    badgeOptions: [{ value: '', label: '色块' }].concat(preset.ICON_ALLOWED.map(function (v) { return { value: v, label: v }; })),
    badgePreview: preset.familyBadge('', '我们的家'),
    dupName: '',
    dupHint: '',
    dupSuggestion: '',
    dupTemplate: '',
    templates: preset.TEMPLATES,
    stickers: preset.STICKERS,
    stickersMore: preset.STICKERS_MORE,
    chips: preset.chipsState([]),
    presetRows: [],
    rowCount: 0,
    inviteCode: '',
    inviteDisplay: '',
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
    // 从家庭页「新建或加入另一个家庭」直达（?mode=add）：保留当前 ctx，展示建家/加入表单
    addMode: false,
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
        self._addMode = false;
        self.setData({ loading: false, session: null, ctx: null, addMode: false });
        return;
      }
      const ctx = store.getFamilyContext();
      // 渲染优先级：session → addMode(仅当本地已有 ctx) → 已有 ctx 短路 → 云端恢复/强制选家
      // _addMode 一次性消费：onShow 重入不覆盖 addMode，也不因 ctx 存在而复活导入弹层
      if (self._addMode && ctx && ctx.familyId) {
        self._addMode = false;
        const pending = readPendingInvites(ctx.familyId);
        self.setData({
          loading: false, session: session, ctx: ctx, addMode: true,
          needPickFamily: false, familyPicker: [],
          displayName: self.data.displayName || ctx.meName || '',
          pendingInviteNames: pending,
          pendingInviteText: pending.join('、'),
        });
        // 被身份守卫踢来、会话已静默恢复 → 无感回首页，不再显示登录按钮
        if (typeof store.takeLoginGuard === 'function' && store.takeLoginGuard()) {
          self.setData({ addMode: false });
          wx.reLaunch({ url: '/pages/index/index' });
          return;
        }
        return;
      }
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
        if (!self.data.addMode) self.maybeImportPending(ctx);
        return;
      }
      // 本地无家庭上下文，尝试从云端恢复（≥2 家且 needPickFamily 优先于 addMode）
      store.restoreFamily().then(function (r) {
        if (r && r.error && r.error.code === 'NEED_FAMILY_SELECT' && Array.isArray(r.families) && r.families.length) {
          self._addMode = false;
          self.setData({
            loading: false, session: session, ctx: null, familyError: '', addMode: false,
            needPickFamily: true, familyPicker: self._decoratePicker(r.families),
          });
          return;
        }
        const ctx2 = r && r.data ? r.data : null;
        self.setData({
          loading: false, session: session, ctx: ctx2,
          needPickFamily: false, familyPicker: [],
          familyError: r && r.error && r.error.code !== 'NO_FAMILY' && r.error.code !== 'NEED_FAMILY_SELECT' ? r.error.message : '',
        });
        if (!self.data.addMode && ctx2) self.maybeImportPending(ctx2);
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

  // ---------- 家庭名：模板整体替换 + 贴纸光标处插入 + 重名硬拦 + 徽章 ----------
  _decoratePicker(list) {
    return (Array.isArray(list) ? list : []).map(function (x) {
      const b = nameKit.familyBadge(x.familyIcon, x.familyName || '我的家');
      return Object.assign({}, x, { badgeIcon: b.icon, badgeChar: b.char, badgeColor: b.color });
    });
  },
  _knownFamilies() {
    const list = (typeof facade.getFamilyList === 'function' ? facade.getFamilyList() : fkeys.readList()) || [];
    return list.map(function (x) {
      return { id: x.familyId, name: x.familyName || x.name || '' };
    });
  },
  _syncBadgePreview() {
    this.setData({ badgePreview: preset.familyBadge(this.data.familyIcon, this.data.familyName) });
  },
  // 本人家庭内完全同名硬拦（归一化口径）；命中给「加 · N」与「换模板」一键动作
  _checkDuplicate(name) {
    const v = nameKit.normalizeName(name == null ? this.data.familyName : name);
    const known = this._knownFamilies();
    const dup = v ? nameKit.findDuplicateFamilyName(known, v) : null;
    if (!dup) {
      this.setData({ dupName: '', dupHint: '', dupSuggestion: '', dupTemplate: '' });
      return false;
    }
    const dupName = nameKit.normalizeName(dup.name || dup.familyName || '');
    let tpl = '';
    for (let i = 0; i < preset.TEMPLATES.length; i++) {
      const t = preset.TEMPLATES[i];
      if (nameKit.normalizeName(t) !== v && !nameKit.findDuplicateFamilyName(known, t)) { tpl = t; break; }
    }
    this.setData({
      dupName: dupName,
      dupHint: '你已有一个叫「' + dupName + '」的家啦，换个名字，或加个小后缀区分一下？',
      dupSuggestion: nameKit.suggestUniqueName(known, v),
      dupTemplate: tpl,
    });
    return true;
  },
  onFamilyName(e) {
    const d = e && e.detail || {};
    const v = String(d.value || '');
    this.setData({
      familyName: v,
      familyNameLen: preset.cpLen(v),
      nameCursor: d.cursor == null ? v.length : preset.normalizeCursor(v, d.cursor),
      activeTemplate: '',
      familyError: '',
      dupName: '',
      dupHint: '',
      dupSuggestion: '',
      dupTemplate: '',
    });
    this._syncBadgePreview();
  },
  onFamilyFocus(e) {
    const d = e && e.detail || {};
    this.setData({
      nameFocus: true,
      nameCursor: d.cursor == null ? this.data.familyName.length : preset.normalizeCursor(this.data.familyName, d.cursor),
    });
  },
  onFamilyBlur() {
    this.setData({ nameFocus: false });
    this._checkDuplicate();
  },
  onFamilySelection(e) {
    const d = e && e.detail || {};
    if (d.cursor != null) {
      this.setData({ nameCursor: preset.normalizeCursor(this.data.familyName, d.cursor) });
    }
  },
  tapTemplate(e) {
    const tpl = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value;
    const r = preset.applyTemplate(tpl);
    const patch = { familyName: r.familyName, activeTemplate: tpl, familyNameLen: preset.cpLen(r.familyName), nameCursor: r.cursor, nameFocus: true, familyError: '' };
    const icon = preset.iconForTemplate(tpl);
    if (icon) patch.familyIcon = icon;
    this.setData(patch);
    this._syncBadgePreview();
    this._checkDuplicate(r.familyName);
  },
  // 失焦前锁定光标：用 catchtouchstart 抢在 input blur 之前记录位置
  lockCursor() {
    this._lockedCursor = this.data.nameCursor;
  },
  tapSticker(e) {
    const st = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value;
    const cur = this._lockedCursor != null ? this._lockedCursor : this.data.nameCursor;
    const r = preset.insertSticker(this.data.familyName, st, cur);
    this._lockedCursor = null;
    if (!r.ok) {
      this.setData({ familyError: r.error, nameCursor: r.cursor });
      return;
    }
    this.setData({
      familyName: r.familyName,
      activeTemplate: '',
      familyNameLen: preset.cpLen(r.familyName),
      nameCursor: r.cursor,
      nameFocus: true,
      familyError: '',
    });
    this._syncBadgePreview();
    this._checkDuplicate(r.familyName);
  },
  toggleStickerMore() { this.setData({ stickerMoreOpen: !this.data.stickerMoreOpen }); },
  tapBadge(e) {
    const v = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.value) || '';
    if (v !== '' && preset.iconOrDefault(v) === '') return;
    this.setData({ familyIcon: v, familyError: '' });
    this._syncBadgePreview();
  },
  applyDupSuggestion() {
    const s = this.data.dupSuggestion;
    if (!s) return;
    this.setData({
      familyName: s, familyNameLen: preset.cpLen(s), nameCursor: s.length, activeTemplate: '',
      familyError: '', dupName: '', dupHint: '', dupSuggestion: '', dupTemplate: '',
    });
    this._syncBadgePreview();
  },
  applyDupTemplate() {
    const t = this.data.dupTemplate;
    if (!t) return;
    const r = preset.applyTemplate(t);
    const patch = {
      familyName: r.familyName, activeTemplate: t, familyNameLen: preset.cpLen(r.familyName),
      nameCursor: r.cursor, nameFocus: true,
      familyError: '', dupName: '', dupHint: '', dupSuggestion: '', dupTemplate: '',
    };
    const icon = preset.iconForTemplate(t);
    if (icon) patch.familyIcon = icon;
    this.setData(patch);
    this._syncBadgePreview();
  },

  // ---------- 家里还有谁：chips 可编辑行 + 行内加孩子 ----------
  _syncRows(rows) {
    this.setData({ presetRows: rows, rowCount: rows.length, chips: preset.chipsState(rows), familyError: '' });
  },
  tapChip(e) {
    const label = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.label;
    const rows = this.data.presetRows || [];
    const idx = rows.findIndex(function (r) { return r.type === label; });
    if (idx >= 0) {
      this._syncRows(preset.removeRow(rows, rows[idx].id));
      return;
    }
    if (rows.length >= preset.MAX_PRESET_ROWS) {
      this.setData({ familyError: '最多预置 10 位待加入家人' });
      return;
    }
    this._syncRows(rows.concat([preset.makeRow(label)]));
  },
  addChildRow() {
    const rows = this.data.presetRows || [];
    if (rows.length >= preset.MAX_PRESET_ROWS) {
      this.setData({ familyError: '最多预置 10 位待加入家人' });
      return;
    }
    const last = rows[rows.length - 1];
    this._syncRows(rows.concat([preset.makeRow(last ? last.type : '孩子')]));
  },
  onPresetName(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const v = e && e.detail && e.detail.value;
    this._syncRows(preset.setRowName(this.data.presetRows, id, v));
  },
  removePresetRow(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    this._syncRows(preset.removeRow(this.data.presetRows, id));
  },
  onFamilyMembers(e) { this.setData({ familyMembersText: e.detail.value }); },

  // 邀请码改为服务端一致的随机 6 位码，去掉自选输入：简单自选码可被穷举猜中。
  shuffleInvite() {
    const code = randomInvite();
    this.setData({ inviteCode: code, inviteDisplay: preset.formatInviteCode(code) });
  },
  copyInvite() {
    const code = this.data.inviteCode;
    if (!code) return;
    wx.setClipboardData({ data: code, success() { wx.showToast({ title: '邀请码已复制', icon: 'success' }); } });
  },
  onJoinCode(e) { this.setData({ joinCode: e.detail.value.trim().toUpperCase() }); },
  onDisplayName(e) { this.setData({ displayName: e.detail.value }); },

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
    const famName = nameKit.normalizeName(this.data.familyName);
    const who = nameKit.normalizeName(this.data.displayName);
    if (!famName || Array.from(famName).length > 20) {
      this.setData({ familyError: '家庭名需为 1–20 个字' });
      return;
    }
    if (this._checkDuplicate(famName)) {
      this.setData({ busy: false, familyError: '你已有一个同名的家，请先换个名字或加个小后缀' });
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
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      this.setData({ familyError: '邀请码需为 6 位字母或数字' });
      return;
    }
    // chips 可编辑行 + 自由输入合并：按最终称呼去重、排除本人、≤10 软上限、≤12 字
    if (preset.hasOverlongName(this.data.presetRows, this.data.familyMembersText)) {
      this.setData({ familyError: '家人称呼需为 1–12 个字' });
      return;
    }
    const names = preset.collectNames(this.data.presetRows, this.data.familyMembersText, who);
    this.setData({ busy: true, familyError: '', familyName: famName, displayName: who });
    store.createFamily(famName, code, who, this.data.familyIcon).then(function (r) {
      if (r.error) {
        self.setData({ busy: false, familyError: r.error.message || '创建失败，邀请码可能已被占用' });
        return;
      }
      // 待邀请名单按家庭分键存本地；同时按名单批量建云端 guest 占位（可被派活/改名/认领合并）。
      savePendingInvites(r.data.familyId, names);
      const step = function (i, ok, failed) {
        if (i >= names.length) {
          const addMode = !!self.data.addMode;
          self.setData({
            busy: false, ctx: r.data, addMode: false, needPickFamily: false, familyPicker: [],
            pendingInviteNames: ok.map(function (x) { return x.name; }),
            pendingInviteText: ok.map(function (x) { return x.name; }).join('、'),
          });
          if (addMode) {
            const tip = '已创建并切换到「' + (r.data.familyName || '新家') + '」'
              + (failed.length ? '，' + failed.length + ' 个占位失败' : '');
            wx.showToast({ title: tip, icon: 'none', duration: 1800 });
            wx.reLaunch({ url: '/pages/index/index' });
            return;
          }
          if (failed.length) {
            wx.showToast({ title: '已建 ' + ok.length + ' 个占位，' + failed.length + ' 个失败', icon: 'none', duration: 2000 });
          }
          self.maybeImportPending(r.data);
          return;
        }
        Promise.resolve(store.addGuestMember(names[i])).then(function (gr) {
          if (gr && !gr.error && gr.data) ok.push(gr.data); else failed.push(names[i]);
          step(i + 1, ok, failed);
        }).catch(function () {
          failed.push(names[i]);
          step(i + 1, ok, failed);
        });
      };
      step(0, [], []);
    }).catch(function () {
      self.setData({ busy: false, familyError: '创建失败，请稍后重试' });
    });
  },

  joinFamily() {
    const self = this;
    this._confirmAddFamily(function () { self._doJoinFamily(); });
  },

  _doJoinFamily() {
    const self = this;
    const code = preset.normalizeInviteCode(this.data.joinCode);
    if (!code) {
      this.setData({ familyError: '请输入邀请码' });
      return;
    }
    if (!preset.isValidInviteCode(code)) {
      this.setData({ familyError: '邀请码格式不正确（应为 6 位字母数字）' });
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
      const addMode = !!self.data.addMode;
      self.setData({ busy: false, ctx: r.data, addMode: false, needPickFamily: false, familyPicker: [] });
      if (addMode) {
        wx.showToast({ title: '已加入「' + (r.data.familyName || '新家') + '」', icon: 'none', duration: 1800 });
        wx.reLaunch({ url: '/pages/index/index' });
        return;
      }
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

  onLoad(options) {
    // 启动页哨兵：即使 app.json 首页被改回本页，未引导用户或演示模式用户也不会被困在登录页。
    // 正式模式已引导的正常路径（onboarding → setup）不拦截。
    if (facade.isDemoMode() || !facade.isOnboarded()) {
      this._redirected = true;
      wx.reLaunch({ url: '/pages/onboarding/onboarding' });
      return;
    }
    // 一次性 addMode 标志：仅正式模式带 ?mode=add 时置位，bootstrap 消费后清除
    this._addMode = !!(options && options.mode === 'add');
    if (!this.data.inviteCode) {
      const code = randomInvite();
      this.setData({ inviteCode: code, inviteDisplay: preset.formatInviteCode(code) });
    }
  },
});
