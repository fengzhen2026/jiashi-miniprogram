// 家藏页面：纯记录物品/信息放在哪里。非待办，无负责人、无截止。
// 交互：搜索（含旧位置）、按空间浏览、录入（默认私密）、批量整理、整批撤销。
const home = require('../../utils/home-store');

const VIS_LABEL = { only_me: '仅自己', core_family: '核心家人', family: '全家可见' };

Page({
  data: {
    keyword: '',
    all: [],
    items: [],
    oldRows: [],
    spaces: home.allSpaces(),
    totalCount: 0,
    activeSpace: 'all',
    loading: false,
    emptyReason: 'none',

    // 录入弹层
    editorOpen: false,
    editId: null,
    form: { title: '', location: '', space: '其他', category: '', note: '', visibility: 'only_me' },
    visibilityOptions: [
      { key: 'only_me', label: '仅自己', desc: '只有你能看到' },
      { key: 'core_family', label: '核心家人', desc: '家庭成员可见' },
      { key: 'family', label: '全家可见', desc: '家庭成员可见' },
    ],
    spaceIndex: 8,
    categoryOptions: home.CATEGORY_PRESETS,
    titleSuggestions: [],
    locationSuggestions: [],
    categorySuggestion: '',
    // 图标 + 智能推荐（纯本地推导，见 home-store iconView/suggestDefaultTitles）
    titleIcon: null,
    titleIconText: '',
    spaceSuggestion: '',
    categoryIconMap: {},
    spaceIconMap: {},
    defaultSuggests: [],
    members: [],
    showRecommend: false,
    // 变更历史与收口菜单
    activeMenuId: null,
    historyOpen: false,
    historyList: [],
    historyOwnerName: '',
    historyLoading: false,
    showCustomSpace: false,
    customSpaceName: '',
    noteOpen: false,

    // 整理模式
    reorgOpen: false,
    reorgTarget: '储物间',
    reorgList: [],
    reorgSpaceIndex: 7,
    lastBatchId: '',
    undoVisible: false,
  },

  onLoad() { this.resetForm(); },
  onShow() {
    const recent = home.readRecentTags();
    const catOpts = home.orderByRecent(home.allCategories(), recent.categories);
    const spOpts1 = home.orderByRecent(home.allSpaces(), recent.spaces);
    this.setData({
      spaces: spOpts1,
      categoryOptions: catOpts,
      categoryIconMap: this._catIconMap(catOpts),
      spaceIconMap: this._spaceIconMap(spOpts1),
    });
    this.load();
  },

  load() {
    const self = this;
    this.setData({ loading: true });
    home.createStore().list().then(function (res) {
      if (res.error) {
        self.setData({ loading: false, all: [], items: [], emptyReason: 'error', showRecommend: false });
        wx.showToast({ title: res.error.message || '加载失败', icon: 'none' });
        return null;
      }
      const items = res.data || [];
      const recent = home.readRecentTags();
      // 筛选 tab 与录入 chip 共用 spaces：词表 ∪ 条目实际空间，避免词表淘汰/换设备后 tab 缺项；最近使用置前。
      const spOpts2 = home.orderByRecent(home.withUsedSpaces(home.allSpaces(), items), recent.spaces);
      self.setData({
        all: items, loading: false, totalCount: items.length,
        spaces: spOpts2,
        categoryOptions: home.orderByRecent(home.allCategories(), recent.categories),
        categoryIconMap: self._catIconMap(home.allCategories()),
        spaceIconMap: self._spaceIconMap(spOpts2),
      });
      self.refreshSuggests();
      self.loadMembersBestEffort();
      return home.createStore().listOld();
    }).then(function (oldRes) {
      if (!oldRes || oldRes.error) return;
      self.setData({ oldRows: oldRes.data || [] });
      self.applyView();
    });
  },

  // 视图 = 空间筛选 + 关键词搜索（纯客户端，私密不落本地）
  applyView() {
    const self = this;
    const store = home.createStore();
    let list = self.data.all;
    if (self.data.activeSpace !== 'all') {
      const active = self.data.activeSpace;
      list = list.filter(function (it) {
        return it.space === active || (active !== '其他' && it.space.indexOf(active) === 0);
      });
    }
    const searched = store.search(self.data.keyword, list, self.data.oldRows).data || [];
    const decorated = searched.map(function (it) {
      const out = Object.assign({}, it);
      out.visibilityLabel = VIS_LABEL[it.visibility] || '仅自己';
      out.private = it.visibility === 'only_me';
      out.iconView = home.iconView(it.title, it.category);
      out.spaceIconView = home.spaceIconView(it.space);
      out.isInfo = it.type === 'info';
      if (out.isInfo) {
        const localVal = it.value || home.getSecretValue(it.id);
        out.valueMissing = !localVal;
        out.valueShown = self.data.revealedId === it.id;
        out.displayValue = out.valueShown ? localVal : (out.valueMissing ? '值仅存于原设备' : '••••••');
        out.expire = home.expireLabel(it.expireAt);
        out.matchedValueText = it.matchedValue ? '内容命中' : '';
      }
      out.matchedOldText = it.matchedOld ? ('记忆中的位置：' + it.matchedOld + ' · 已移动') : '';
      out.stale = it.verifiedAt ? self.isStale(it.verifiedAt) : false;
      out.canEdit = it.canEdit === true;
      out.updatedMeta = self.formatMeta(it);
      return out;
    });
    // 列表页推荐行（R3）：全部 tab · 无搜索词 · 列表非空 · 非弹层/加载态
    const showRec = !self.data.loading && self.data.activeSpace === 'all' && !self.data.keyword
      && decorated.length > 0 && !self.data.editorOpen && !self.data.reorgOpen && !self.data.historyOpen;
    self.setData({ items: decorated, emptyReason: decorated.length ? 'none' : (self.data.all.length ? 'filter' : 'empty'), showRecommend: showRec });
  },

  // 智能推荐数据：标题为空时的 chip 内容（列表行与录入弹层共用同一打分结果）
  refreshSuggests() {
    const rows = home.suggestDefaultTitles(this.data.all, { members: this.data.members }).map(function (s) {
      s.iconView = home.iconView(s.text);
      return s;
    });
    this.setData({ defaultSuggests: rows });
  },

  // 家庭成员查询（R4 best-effort）：页面生命周期内最多 1 次，失败/无家庭静默降级为无成员信号
  loadMembersBestEffort() {
    if (this._membersQueried) return;
    this._membersQueried = true;
    const self = this;
    try {
      require('../../utils/cloud-store').listMembers().then(function (list) {
        const members = (Array.isArray(list) ? list : []).map(function (m) {
          return { name: m && m.name, role: m && m.role };
        });
        if (!members.length) return;
        self.setData({ members: members });
        self.refreshSuggests();
      });
    } catch (e) {}
  },

  // 卡片底部元信息：创建/最后修改人 + 时间（存量数据回退创建人）
  formatMeta(it) {
    const who = it.updatedByName || it.ownerName || '';
    const when = it.updatedAt || it.createdAt || '';
    const d = this.fmtDate(when);
    if (!who && !d) return '';
    return (d ? d + ' · ' : '') + (who ? '由 ' + who + ' 更新' : '已更新');
  },
  fmtDate(iso) {
    const t = Date.parse(iso);
    if (!t || isNaN(t)) return '';
    const d = new Date(t);
    const p = (n) => n < 10 ? '0' + n : '' + n;
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  },

  // 「⋯」收口菜单：默认不显示修改/删除，点开才出现
  toggleMenu(e) {
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ activeMenuId: this.data.activeMenuId === id ? null : id });
  },
  closeMenu() { this.setData({ activeMenuId: null }); },

  openEditFromMenu(e) {
    this.setData({ activeMenuId: null });
    this.openEdit(e);
  },
  removeFromMenu(e) {
    this.setData({ activeMenuId: null });
    this.removeItem(e);
  },

  // 变更历史弹层（只读）
  openHistory(e) {
    const id = Number(e.currentTarget.dataset.id);
    const item = (this.data.all || []).find(function (x) { return Number(x.id) === id; }) || {};
    this.setData({
      activeMenuId: null, historyOpen: true, historyLoading: true,
      historyList: [], historyOwnerName: item.ownerName || '',
    });
    const self = this;
    home.createStore().listHistory(id).then(function (res) {
      const list = (res && res.data) || [];
      const rows = list.map(function (h) {
        return {
          id: h.id,
          kind: h.kind,
          label: h.kind === 'create' ? '创建' : (h.kind === 'move' ? '整理' : '修改'),
          text: h.text || '',
          actor: h.actorName || self.data.historyOwnerName || '',
          time: self.fmtDate(h.createdAt),
        };
      });
      self.setData({
        historyList: rows, historyLoading: false,
        historyWarning: res && res.warning ? res.warning : '',
      });
    });
  },
  closeHistory() { this.setData({ historyOpen: false }); },

  isStale(iso) {
    const t = Date.parse(iso);
    if (!t || isNaN(t)) return false;
    return Date.now() - t > 90 * 24 * 60 * 60 * 1000;
  },

  onKeyword(e) {
    this.setData({ keyword: e.detail.value }, () => this.applyView());
  },

  clearKeyword() {
    this.setData({ keyword: '' }, () => this.applyView());
  },

  switchSpace(e) {
    this.setData({ activeSpace: e.currentTarget.dataset.space }, () => this.applyView());
  },

  // ---------- 录入 / 编辑 ----------
  // chip 图标映射：分类走 iconView（emoji/首字色块），空间走 spaceIconView；三处口径统一
  _catIconMap(list) {
    const map = {};
    (list || []).forEach(function (c) { map[c] = home.iconView('', c); });
    return map;
  },
  _spaceIconMap(list) {
    const map = {};
    (list || []).forEach(function (s) { map[s] = home.spaceIconView(s); });
    return map;
  },

  resetForm() {
    const recent = home.readRecentTags();
    const spaces = home.orderByRecent(home.allSpaces(), recent.spaces);
    let si = spaces.indexOf('其他');
    const catOpts = home.orderByRecent(home.allCategories(), recent.categories);
    this.setData({
      form: { title: '', location: '', space: '其他', category: '', note: '', visibility: 'only_me', value: '', expireAt: '' },
      formMode: recent.lastType === 'info' ? 'info' : 'item',
      secretShared: false, revealedId: null, isSensitiveCat: false,
      spaces: spaces,
      categoryOptions: catOpts,
      categoryIconMap: this._catIconMap(catOpts),
      spaceIconMap: this._spaceIconMap(spaces),
      spaceIndex: si >= 0 ? si : spaces.length - 1,
      editId: null,
      titleIcon: null, titleIconText: '',
      spaceSuggestion: '',
      titleSuggestions: [], locationSuggestions: [], categorySuggestion: '',
      showCustomSpace: false, customSpaceName: '', noteOpen: false,
    });
    this.refreshSuggests();
  },

  openEditor() { this.resetForm(); this.setData({ editorOpen: true }); },

  openEdit(e) {
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.all.find(function (x) { return x.id === id; });
    if (!it) return;
    const si = this.data.spaces.indexOf(it.space);
    this.setData({
      editorOpen: true,
      editId: it.id,
      titleIcon: home.iconView(it.title, it.category),
      form: {
        title: it.title, location: it.location, space: it.space || '其他',
        category: it.category || '', note: it.note || '', visibility: it.visibility,
        value: it.type === 'info' ? (it.value || home.getSecretValue(it.id) || '') : '',
        expireAt: it.expireAt || '',
      },
      formMode: it.type === 'info' ? 'info' : 'item',
      isSensitiveCat: home.isSensitiveCategory(it.category),
      secretShared: !!(it.type === 'info' && it.value),
      revealedId: null,
      spaceIndex: si >= 0 ? si : 8,
      spaceSuggestion: '',
    });
  },

  closeEditor() {
    clearTimeout(this._suggestTimer);
    this.setData({ editorOpen: false, titleSuggestions: [], locationSuggestions: [] });
  },
  noop() {},

  onField(e) {
    const key = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const patch = {};
    patch['form.' + key] = value;
    if (key === 'category') patch.categorySuggestion = '';
    this.setData(patch);
    if (key !== 'title' && key !== 'location') return;

    const self = this;
    clearTimeout(this._suggestTimer);
    this._suggestTimer = setTimeout(function () {
      if (key === 'title') {
        self.setData({
          titleIcon: home.iconView(value, ''),
          titleSuggestions: home.suggestTitles(value, self.data.all, 5).map(function (s) {
            s.iconView = home.iconView(s.text);
            return s;
          }),
          locationSuggestions: [],
          categorySuggestion: home.guessCategory(value),
        });
        // 标题清空后恢复推荐 chips（点过 chip 后 defaultSuggests 已被清空）
        if (!home._norm(value)) self.refreshSuggests();
      } else {
        const next = {
          locationSuggestions: home.suggestLocations(value, self.data.all, 5),
          titleSuggestions: [],
        };
        if (!self.data.form.space || self.data.form.space === '其他') {
          next.spaceSuggestion = self._pickSpaceGuess(home.guessSpace(value, self.data.spaces));
        }
        self.setData(next);
      }
    }, 150);
  },

  pickDefaultSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.defaultSuggests[idx];
    if (!s) return;
    // 列表页推荐行入口：自动打开录入弹层再预填（弹层内入口则弹层已开）
    if (!this.data.editorOpen) this.openEditor();
    this.setData({
      'form.title': s.text,
      titleIcon: s.iconView || home.iconView(s.text, ''),
      defaultSuggests: [],
      categorySuggestion: home.guessCategory(s.text),
      spaceSuggestion: this._pickSpaceGuess(home.guessSpace(s.text, this.data.spaces)),
    });
  },

  pickTitleSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.titleSuggestions[idx];
    if (!s) return;
    const patch = { 'form.title': s.text, titleSuggestions: [], locationSuggestions: [], titleIcon: s.iconView || home.iconView(s.text) };
    if (s.source === 'history' && s.item) {
      patch['form.location'] = s.item.location || '';
      patch['form.category'] = s.item.category || '';
      patch.spaceSuggestion = this._pickSpaceGuess(s.item.space);
    } else {
      patch.spaceSuggestion = this._pickSpaceGuess(home.guessSpace(s.text, this.data.spaces));
    }
    patch.categorySuggestion = home.guessCategory(s.text);
    this.setData(patch);
  },

  pickLocationSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.locationSuggestions[idx];
    if (!s) return;
    const patch = { 'form.location': s.text, locationSuggestions: [], titleSuggestions: [] };
    patch.spaceSuggestion = this._pickSpaceGuess(s.space);
    this.setData(patch);
  },

  // 空间推荐只提示不预填（B 增强版）：来源记录的空间与关键词猜测一律走显式「点此采用」，
  // 避免静默改空间导致「以为选了 A 实际存了 B」并连带污染 MRU。
  _pickSpaceGuess(raw) {
    const s = home._norm(raw);
    if (!s || s === this.data.form.space) return '';
    return this.data.spaces.indexOf(s) >= 0 ? s : '';
  },

  applySpaceSuggestion() {
    const s = this.data.spaceSuggestion;
    if (!s) return;
    const si = this.data.spaces.indexOf(s);
    if (si < 0) return;
    this.setData({ 'form.space': s, spaceIndex: si, spaceSuggestion: '' });
  },

  applyCategorySuggestion() {
    const c = this.data.categorySuggestion;
    if (!c) return;
    this.setData({ 'form.category': c, categorySuggestion: '' });
  },

  onCategoryTap(e) {
    const c = e.currentTarget.dataset.cat;
    const turnOff = this.data.form.category === c;
    const patch = { 'form.category': turnOff ? '' : c, isSensitiveCat: !turnOff && home.isSensitiveCategory(c) };
    if (turnOff) { this.setData(patch); return; }
    // 分类驱动（决策 2）：信息类分类自动切信息模式；非信息类分类从信息模式回落物品模式
    if (home.isInfoCategory(c)) {
      patch.formMode = 'info';
    } else if (this.data.formMode === 'info') {
      if (this.data.form.value) return this._confirmDropValue();
      patch.formMode = 'item';
      patch.secretShared = false;
    }
    this.setData(patch);
  },

  // §4.3 模式切换字段冲突：信息→物品时内容值须确认清空
  _confirmDropValue() {
    const self = this;
    wx.showModal({
      title: '切换为物品模式？',
      content: '将清空已填写的内容值',
      success: function (r) {
        if (r.confirm) self.setData({ formMode: 'item', 'form.value': '', secretShared: false, isSensitiveCat: false });
      },
    });
  },

  switchFormMode(e) {
    const m = e.currentTarget.dataset.mode;
    if (m === this.data.formMode) return;
    if (m === 'item' && this.data.form.value) return this._confirmDropValue();
    this.setData({ formMode: m, secretShared: m === 'info' ? this.data.secretShared : false, isSensitiveCat: m === 'info' ? this.data.isSensitiveCat : false });
  },

  onValueInput(e) { this.setData({ 'form.value': e.detail.value }); },
  onValueBlur(e) {
    const red = home.checkValueRedline(e.detail.value);
    if (red) wx.showToast({ title: red.message, icon: 'none' });
  },
  toggleSecretShared() { this.setData({ secretShared: !this.data.secretShared }); },
  onExpireDate(e) { this.setData({ 'form.expireAt': e.detail.value }); },
  clearExpire() { this.setData({ 'form.expireAt': '' }); },

  // 卡片脱敏：点按显示，15 秒自动回隐（防旁人瞟屏残留）
  toggleValueReveal(e) {
    const id = Number(e.currentTarget.dataset.id);
    const idx = Number(e.currentTarget.dataset.index);
    const it = this.data.items[idx];
    if (!it || !it.isInfo) return;
    clearTimeout(this._revealTimer);
    if (this.data.revealedId === id) {
      this.setData({ revealedId: null, ['items[' + idx + '].valueShown']: false, ['items[' + idx + '].displayValue']: '••••••' });
      return;
    }
    this.setData({ revealedId: id, ['items[' + idx + '].valueShown']: true, ['items[' + idx + '].displayValue']: it.value || home.getSecretValue(id) });
    const self = this;
    this._revealTimer = setTimeout(function () {
      self.setData({ revealedId: null, ['items[' + idx + '].valueShown']: false, ['items[' + idx + '].displayValue']: '••••••' });
    }, 15000);
  },

  copyValue(e) {
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.all.find(function (x) { return x.id === id; });
    if (!it) return;
    const val = it.value || home.getSecretValue(id);
    if (!val) { wx.showToast({ title: '这条没有可复制的内容', icon: 'none' }); return; }
    wx.setClipboardData({
      data: val,
      success: function () { wx.showToast({ title: '已复制，注意粘贴安全', icon: 'none' }); },
    });
  },

  toggleNote() { this.setData({ noteOpen: !this.data.noteOpen }); },

  onCustomSpaceInput(e) { this.setData({ customSpaceName: e.detail.value }); },

  toggleCustomSpace() {
    this.setData({ showCustomSpace: !this.data.showCustomSpace, customSpaceName: '' });
  },

  addCustomSpace() {
    const self = this;
    const res = home.addCustomVocab('space', this.data.customSpaceName);
    if (res.error) { wx.showToast({ title: res.error.message, icon: 'none' }); return; }
    const spaces = res.data;
    const name = res.savedName || home._norm(self.data.customSpaceName).slice(0, 12);
    const si = spaces.indexOf(name);
    self.setData({
      spaces: spaces, spaceIndex: si >= 0 ? si : 0,
      'form.space': name, showCustomSpace: false, customSpaceName: '',
    });
    wx.showToast({ title: res.exists ? '已存在该空间' : '已添加空间', icon: 'none' });
  },

  onSpaceChange(e) {
    const idx = Number(e.detail.value);
    this.setData({ spaceIndex: idx, 'form.space': this.data.spaces[idx] || '其他' });
  },

  onSpaceChip(e) {
    const space = e.currentTarget.dataset.space;
    const idx = this.data.spaces.indexOf(space);
    this.setData({ 'form.space': space, spaceIndex: idx >= 0 ? idx : 0, spaceSuggestion: '' });
  },

  onVisibility(e) {
    this.setData({ 'form.visibility': e.currentTarget.dataset.key });
  },

  submitEditor() {
    const self = this;
    const f = this.data.form;
    const isInfo = this.data.formMode === 'info';
    if (!home._norm(f.title) || (!isInfo && !home._norm(f.location))) {
      wx.showToast({ title: isInfo ? '请填写名称' : '请填写名称和位置', icon: 'none' });
      return;
    }
    const red = home.checkValueRedline(f.value);
    if (red) { wx.showToast({ title: red.message, icon: 'none' }); return; }
    const payload = Object.assign({}, f, {
      title: home._norm(f.title), location: home._norm(f.location),
      category: home._norm(f.category), note: home._norm(f.note),
      type: isInfo ? 'info' : 'item',
      value: isInfo ? home._norm(f.value) : '',
      expireAt: f.expireAt || '',
      // 敏感分级（决策 3/9）：敏感分类且未开共享 → 值只存本地，云端行 value 置空
      secretLocal: !!(isInfo && home.isSensitiveCategory(f.category) && !this.data.secretShared),
    });
    if (payload.category) home.addCustomVocab('category', payload.category);
    const store = home.createStore();
    let task;
    if (self.data.editId) {
      // 显式编辑：保留用户主动修改可见性的能力
      task = store.update(self.data.editId, payload);
    } else {
      const same = home.findSameTitle(payload.title, self.data.all);
      if (same && same.canEdit) {
        wx.showModal({
          title: '已有同名记录',
          content: '「' + same.title + '」已在「' + (same.location || '未填位置') + '」。更新原记录，还是新建一条？',
          confirmText: '更新原记录',
          cancelText: '新建一条',
          success: function (r) {
            const t = r.confirm
              ? store.updateLocked(same.id, payload)
              : store.create(payload);
            t.then(function (res2) { self._afterSave(res2, payload); });
          },
        });
        return;
      }
      task = store.create(payload);
    }
    task.then(function (res) {
      self._afterSave(res, payload);
    });
  },

  _afterSave(res, payload) {
    const self = this;
    if (res.error) {
      wx.showToast({ title: res.error.message || '保存失败', icon: 'none' });
      return;
    }
    // 需求 #15：这次选过的空间/分类/模式记入 MRU，下次录入 chip 置顶
    // （敏感值本地 secret 的写入已下沉到数据层 create/update，页面不重复落盘）
    home.touchRecentTags(payload.space, payload.category, payload.type);
    self.setData({ editorOpen: false });
    const hint = (payload.visibility === 'only_me' && !self.data.editId) ? '已记下（仅自己可见）' : '已记下';
    wx.showToast({ title: hint, icon: 'success' });
    self.load();
  },

  removeItem(e) {
    const self = this;
    const id = Number(e.currentTarget.dataset.id);
    wx.showModal({
      title: '删除这条记录？',
      content: '删除后无法恢复。',
      success: function (r) {
        if (!r.confirm) return;
        home.createStore().remove(id).then(function (res) {
          if (res.error) { wx.showToast({ title: res.error.message || '删除失败', icon: 'none' }); return; }
          wx.showToast({ title: '已删除', icon: 'success' });
          self.load();
        });
      },
    });
  },

  markVerified(e) {
    const self = this;
    const id = Number(e.currentTarget.dataset.id);
    home.createStore().update(id, { verifiedAt: new Date().toISOString() }).then(function (res) {
      if (!res.error) { wx.showToast({ title: '已确认仍在', icon: 'success' }); self.load(); }
    });
  },

  // ---------- 批量整理 ----------
  openReorg() {
    const self = this;
    // 决策 4：整理范围 = 私密 + 物品类（信息类无位置，不参与挪位置）
    const editable = home.organizableItems(self.data.all);
    if (!editable.length) { wx.showToast({ title: '暂无可整理的记录', icon: 'none' }); return; }
    self.setData({
      reorgOpen: true,
      reorgList: editable.map(function (it) {
        return {
          id: it.id, title: it.title, visibility: it.visibility,
          fromLocation: it.location, fromSpace: it.space,
          toLocation: '', checked: false,
        };
      }),
    });
  },
  closeReorg() { this.setData({ reorgOpen: false }); },

  onReorgSpace(e) {
    const idx = Number(e.detail.value);
    this.setData({ reorgSpaceIndex: idx, reorgTarget: this.data.spaces[idx] || '其他' });
  },

  toggleReorg(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = this.data.reorgList.slice();
    list[idx].checked = !list[idx].checked;
    this.setData({ reorgList: list });
  },

  onReorgLocation(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = this.data.reorgList.slice();
    list[idx].toLocation = e.detail.value;
    this.setData({ reorgList: list });
  },

  submitReorg() {
    const self = this;
    const picked = this.data.reorgList.filter(function (r) { return r.checked && home._norm(r.toLocation); });
    if (!picked.length) { wx.showToast({ title: '请勾选并填写新位置', icon: 'none' }); return; }
    const changes = picked.map(function (r) {
      return {
        id: r.id, title: r.title, visibility: r.visibility,
        fromLocation: r.fromLocation, fromSpace: r.fromSpace,
        toLocation: home._norm(r.toLocation), toSpace: self.data.reorgTarget,
      };
    });
    home.createStore().moveBatch(changes).then(function (res) {
      if (res.error) {
        wx.showToast({ title: res.error.message || '整理失败', icon: 'none' });
        return;
      }
      self.setData({
        reorgOpen: false, lastBatchId: res.data.batchId, undoVisible: true,
      });
      wx.showToast({ title: '已整理 ' + res.data.applied + ' 件', icon: 'success' });
      self.load();
    });
  },

  undoLast() {
    const self = this;
    if (!this.data.lastBatchId) return;
    wx.showModal({
      title: '撤销这次整理？',
      content: '这些物品会回到整理前的位置。',
      success: function (r) {
        if (!r.confirm) return;
        home.createStore().undoBatch(self.data.lastBatchId).then(function (res) {
          if (res.error) { wx.showToast({ title: res.error.message || '撤销失败', icon: 'none' }); return; }
          self.setData({ undoVisible: false, lastBatchId: '' });
          wx.showToast({ title: '已撤销', icon: 'success' });
          self.load();
        });
      },
    });
  },
});
