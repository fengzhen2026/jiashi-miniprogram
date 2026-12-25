// 家记页面：纯记录物品/信息放在哪里。非待办，无负责人、无截止。
// 交互：搜索（含旧位置）、按空间浏览、录入（默认私密）、批量整理、整批撤销。
const home = require('../../utils/home-store');

const VIS_LABEL = { only_me: '仅自己', core_family: '核心家人', family: '全家可见' };

// 信息模式默认推荐词（与 home-store 的物品预设词池分离，避免信息模式推「冬季手套」）
// L1-L4 分层：按中国城市家庭覆盖率排序；营业执照按用户决策降 L4（仅企业主画像命中才推）。
// 结构 [{text,level}] —— home-store.suggestDefaultTitles 兼容字符串与对象两种格式。
const INFO_TITLE_PRESETS = [
  // L1 人人有（85%+）
  { text: '身份证号', level: 'L1' }, { text: 'WiFi 名称', level: 'L1' },
  { text: 'WiFi 密码', level: 'L1' }, { text: '社保卡号', level: 'L1' },
  { text: '医保卡号', level: 'L1' }, { text: '手机号', level: 'L1' },
  // L2 多数家庭（50-70%）
  { text: '驾驶证号', level: 'L2' }, { text: '常用邮箱', level: 'L2' },
  { text: '宽带账号', level: 'L2' }, { text: '车牌号', level: 'L2' },
  { text: '视频会员', level: 'L2' }, { text: '超市购物卡', level: 'L2' },
  { text: '公交卡', level: 'L2' }, { text: '电商会员', level: 'L2' },
  // L3 条件持有（20-50%，画像命中加权）
  { text: '房产证', level: 'L3' }, { text: '护照号', level: 'L3' },
  { text: '出生证明', level: 'L3' }, { text: '疫苗本', level: 'L3' },
  { text: '加油卡', level: 'L3' }, { text: 'ETC 卡', level: 'L3' },
  { text: '充电卡', level: 'L3' }, { text: '健身卡', level: 'L3' },
  { text: '体检卡', level: 'L3' },
  // L4 小众（<10%，仅企业主/赠送画像命中）
  { text: '营业执照号', level: 'L4' }, { text: '统一社会信用代码', level: 'L4' },
  { text: '对公账户', level: 'L4' }, { text: '礼品卡', level: 'L4' },
];

// 内容值占位：按分类给具体示例，帮助用户理解填什么（修复 F）
const VALUE_PLACEHOLDER_BY_CAT = {
  '证件': '如：1101011990XXXX1234',
  '账号': '如：WiFi 密码 / 宽带账号',
  '票据': '如：P2026-889 / 保单号',
  '文件': '如：合同编号 / 档案号',
  '卡券': '如：会员卡号 / 加油卡号 / 余额',
  '合同': '如：合同编号 / 签约方',
  '健康': '如：体检卡号 / 档案号',
};
function valuePlaceholder(category, sensitive) {
  if (category && VALUE_PLACEHOLDER_BY_CAT[category]) return VALUE_PLACEHOLDER_BY_CAT[category];
  return sensitive ? '如：WiFi 密码 / 宽带账号' : '如：保单号 / 车牌号 / 证件号';
}

// 信息模式标题图标：按分类/关键词映射到 💳/🔑/📄，与物品图标口径分离（修复 F 图标项）
function infoTitleIcon(text, category) {
  const t = home._norm(text);
  const c = home._norm(category);
  if (c === '账号' || /密码|账号|wifi|宽带|钥匙|PIN|口令/i.test(t)) return { type: 'emoji', emoji: '🔑' };
  if (c === '证件' || c === '票据' || /证件|身份证|护照|营业执照|卡|保单|票据|车牌/i.test(t)) return { type: 'emoji', emoji: '💳' };
  return { type: 'emoji', emoji: '📄' }; // 文件 / 兜底
}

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
      { key: 'only_me', label: '仅自己', desc: '只有你能看到', icon: '🔒️' },
      { key: 'core_family', label: '核心家人', desc: '家庭成员可见', icon: '👥️' },
      { key: 'family', label: '全家可见', desc: '家庭成员可见', icon: '🏠️' },
    ],
    spaceIndex: 8,
    categoryOptions: home.CATEGORY_PRESETS,
    titleSuggestions: [],
    locationSuggestions: [],
    categorySuggestion: '',
    valuePlaceholder: '如：保单号 / 车牌号 / 证件号',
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
  // 信息模式只推信息词池，物品模式用原物品词池（修复缺陷 I）
  refreshSuggests() {
    const isInfo = this.data.formMode === 'info';
    const preset = isInfo ? INFO_TITLE_PRESETS : null;
    const typeFilter = isInfo ? 'info' : null;
    const rows = home.suggestDefaultTitles(this.data.all, {
      members: this.data.members, presetTitles: preset, typeFilter: typeFilter,
      profileItems: this.data.all, // 画像反推取全量家记（含物品），不只信息类
    }).map(function (s) {
      s.iconView = isInfo ? infoTitleIcon(s.text) : home.iconView(s.text);
      return s;
    });
    this.setData({ defaultSuggests: rows });
  },

  // 分类写入的唯一入口：同步敏感标记 + 模式驱动 + 冲突确认原子性（修复 A/B/C）
  applyCategory(c, opts) {
    const self = this;
    const o = opts || {};
    const cur = home._norm(this.data.form.category);
    const next = home._norm(c);

    // toggle off：点已选 chip 取消分类，同步清敏感标记
    if (next && cur === next && !o.force) {
      this.setData({ 'form.category': '', isSensitiveCat: false, categorySuggestion: '', valuePlaceholder: valuePlaceholder('', false) });
      return;
    }

    const sensitive = !!next && home.isSensitiveCategory(next);
    const oldMode = this.data.formMode;
    const patch = {
      'form.category': next,
      isSensitiveCat: sensitive,
      valuePlaceholder: valuePlaceholder(next, sensitive),
      categorySuggestion: '',
    };

    // 分类驱动模式：信息类→info；非信息类且当前 info→item；手输则不改模式
    let want = oldMode;
    if (next && home.isInfoCategory(next)) want = 'info';
    else if (next && this.data.formMode === 'info') want = 'item';
    if (want !== this.data.formMode) {
      if (want === 'item' && this.data.form.value) {
        wx.showModal({
          title: '切换为物品模式？',
          content: '将清空已填写的内容值',
          success: function (r) {
            if (!r.confirm) return; // 取消：分类也不改，保持原子性
            self.setData(Object.assign({}, patch, {
              formMode: 'item', 'form.value': '', secretShared: false,
            }));
            self._afterModeChange('item');
          },
        });
        return;
      }
      patch.formMode = want;
      if (want === 'item') patch.secretShared = false;
    }
    this.setData(patch);
    if (want !== oldMode) this._afterModeChange(want);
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
      valuePlaceholder: '如：保单号 / 车牌号 / 证件号',
      showCustomSpace: false, customSpaceName: '', noteOpen: false,
    });
    this._refreshByMode(); // 按 lastType 收敛分类白名单 + 推荐词池（修复 G/I）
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
      titleIcon: it.type === 'info' ? infoTitleIcon(it.title, it.category) : home.iconView(it.title, it.category),
      form: {
        title: it.title, location: it.location, space: it.space || '其他',
        category: it.category || '', note: it.note || '', visibility: it.visibility,
        value: it.type === 'info' ? (it.value || home.getSecretValue(it.id) || '') : '',
        expireAt: it.expireAt || '',
      },
      formMode: it.type === 'info' ? 'info' : 'item',
      isSensitiveCat: home.isSensitiveCategory(it.category),
      valuePlaceholder: valuePlaceholder(it.category, home.isSensitiveCategory(it.category)),
      secretShared: !!(it.type === 'info' && it.value),
      revealedId: null,
      spaceIndex: si >= 0 ? si : 8,
      spaceSuggestion: '',
    });
    this._refreshByMode(); // 编辑时分类白名单按记录类型收敛（修复 G）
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
    if (key === 'category') {
      // 手输分类：逐字输入不驱动模式跳变，但敏感标记与占位实时同步（修复 A/F）
      const sensitive = !!value && home.isSensitiveCategory(value);
      patch.categorySuggestion = '';
      patch.isSensitiveCat = sensitive;
      patch.valuePlaceholder = valuePlaceholder(value, sensitive);
    }
    this.setData(patch);
    if (key !== 'title' && key !== 'location') return;

    const self = this;
    clearTimeout(this._suggestTimer);
    this._suggestTimer = setTimeout(function () {
      if (key === 'title') {
        const infoMode = self.data.formMode === 'info';
        self.setData({
          titleIcon: infoMode ? infoTitleIcon(value, self.data.form.category) : home.iconView(value, ''),
          titleSuggestions: home.suggestTitles(value, self.data.all, 5).map(function (s) {
            s.iconView = infoMode ? infoTitleIcon(s.text) : home.iconView(s.text);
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
      // 信息模式强制用信息图标，避免列表页(item模式)生成的 chip 图标带进信息弹层
      titleIcon: this.data.formMode === 'info' ? infoTitleIcon(s.text) : (s.iconView || home.iconView(s.text, '')),
      defaultSuggests: [],
      categorySuggestion: home.guessCategory(s.text),
      spaceSuggestion: this._pickSpaceGuess(home.guessSpace(s.text, this.data.spaces)),
    });
  },

  pickTitleSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.titleSuggestions[idx];
    if (!s) return;
    const patch = {
      'form.title': s.text, titleSuggestions: [], locationSuggestions: [],
      titleIcon: this.data.formMode === 'info' ? infoTitleIcon(s.text) : (s.iconView || home.iconView(s.text)),
    };
    if (s.source === 'history' && s.item) {
      patch['form.location'] = s.item.location || '';
      // 历史预填分类走统一入口：同步敏感标记 + 按分类驱动模式（修复 A/B）
      this.setData(patch);
      if (s.item.category) this.applyCategory(s.item.category, { force: true });
      this.setData({ spaceSuggestion: this._pickSpaceGuess(s.item.space) });
      return;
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
    this.applyCategory(c, { force: true }); // 走统一入口：敏感标记 + 模式驱动（修复 A/B）
  },

  onCategoryTap(e) {
    this.applyCategory(e.currentTarget.dataset.cat); // 收口到统一入口（修复 B/C）
  },

  // §4.3 模式切换字段冲突：信息→物品时内容值须确认清空
  // 修复 C：确认后同步清除信息类分类，避免下次点该分类 chip 又把模式切回信息（震荡）
  _confirmDropValue() {
    const self = this;
    wx.showModal({
      title: '切换为物品模式？',
      content: '将清空已填写的内容值',
      success: function (r) {
        if (!r.confirm) return; // 取消：保持原子性，什么都不改
        const c = self.data.form.category;
        const patch = { formMode: 'item', 'form.value': '', secretShared: false, isSensitiveCat: false };
        if (c && home.isInfoCategory(c)) patch['form.category'] = '';
        self.setData(patch);
        self._afterModeChange('item');
      },
    });
  },

  switchFormMode(e) {
    const m = e.currentTarget.dataset.mode;
    if (m === this.data.formMode) return;
    if (m === 'item' && this.data.form.value) return this._confirmDropValue();
    const patch = { formMode: m, secretShared: m === 'info' ? this.data.secretShared : false, isSensitiveCat: m === 'info' ? this.data.isSensitiveCat : false };
    // 手动切到物品：清信息类分类防震荡（修复 C）
    if (m === 'item') {
      const c = this.data.form.category;
      if (c && home.isInfoCategory(c)) patch['form.category'] = '';
    }
    this.setData(patch);
    this._afterModeChange(m);
  },

  // 模式切换后的统一副作用：即时记忆 lastType + 重算分类白名单/图标/推荐池（修复 D/G/I）
  _afterModeChange(mode) {
    home.setLastType(mode);
    this._refreshByMode();
  },

  // 按模式重算：分类选项收敛、图标映射、默认推荐词池（修复 G/I）
  _refreshByMode() {
    const isInfo = this.data.formMode === 'info';
    const allCats = home.allCategories();
    const base = isInfo
      ? allCats.filter(function (c) { return home.INFO_CATEGORIES.indexOf(c) >= 0; })
      : allCats.filter(function (c) { return home.INFO_CATEGORIES.indexOf(c) < 0; });
    const catOpts = home.orderByRecent(base, home.readRecentTags().categories);
    this.setData({ categoryOptions: catOpts, categoryIconMap: this._catIconMap(catOpts) });
    this.refreshSuggests();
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
      const same = home.findSameTitle(payload.title, self.data.all, payload.type); // 同名按类型隔离（修复 H）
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
    // 需求 #15：空间/分类 MRU 置顶；lastType 仅新建路径写，编辑保存不覆盖（修复 D）
    // 模式记忆已由 switchFormMode/applyCategory 的 setLastType 即时落盘，此处仅兜底新建场景
    home.touchRecentTags(payload.space, payload.category, self.data.editId ? null : payload.type);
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
