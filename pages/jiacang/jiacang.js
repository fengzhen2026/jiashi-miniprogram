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
    spaces: home.SPACES,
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

    // 整理模式
    reorgOpen: false,
    reorgTarget: '储物间',
    reorgList: [],
    reorgSpaceIndex: 7,
    lastBatchId: '',
    undoVisible: false,
  },

  onLoad() { this.resetForm(); },
  onShow() { this.load(); },

  load() {
    const self = this;
    this.setData({ loading: true });
    home.createStore().list().then(function (res) {
      if (res.error) {
        self.setData({ loading: false, all: [], items: [], emptyReason: 'error' });
        wx.showToast({ title: res.error.message || '加载失败', icon: 'none' });
        return null;
      }
      self.setData({ all: res.data || [], loading: false });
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
      list = list.filter(function (it) { return it.space === self.data.activeSpace; });
    }
    const searched = store.search(self.data.keyword, list, self.data.oldRows).data || [];
    const decorated = searched.map(function (it) {
      const out = Object.assign({}, it);
      out.visibilityLabel = VIS_LABEL[it.visibility] || '仅自己';
      out.private = it.visibility === 'only_me';
      out.matchedOldText = it.matchedOld ? ('记忆中的位置：' + it.matchedOld + ' · 已移动') : '';
      out.stale = it.verifiedAt ? self.isStale(it.verifiedAt) : false;
      out.canEdit = it.canEdit === true;
      return out;
    });
    self.setData({ items: decorated, emptyReason: decorated.length ? 'none' : (self.data.all.length ? 'filter' : 'empty') });
  },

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
  resetForm() {
    this.setData({
      form: { title: '', location: '', space: '其他', category: '', note: '', visibility: 'only_me' },
      spaceIndex: home.SPACES.indexOf('其他') >= 0 ? home.SPACES.indexOf('其他') : 8,
      editId: null,
    });
  },

  openEditor() { this.resetForm(); this.setData({ editorOpen: true }); },

  openEdit(e) {
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.all.find(function (x) { return x.id === id; });
    if (!it) return;
    const si = home.SPACES.indexOf(it.space);
    this.setData({
      editorOpen: true,
      editId: it.id,
      form: {
        title: it.title, location: it.location, space: it.space || '其他',
        category: it.category || '', note: it.note || '', visibility: it.visibility,
      },
      spaceIndex: si >= 0 ? si : 8,
    });
  },

  closeEditor() { this.setData({ editorOpen: false }); },
  noop() {},

  onField(e) {
    const key = e.currentTarget.dataset.field;
    const patch = {};
    patch['form.' + key] = e.detail.value;
    this.setData(patch);
  },

  onSpaceChange(e) {
    const idx = Number(e.detail.value);
    this.setData({ spaceIndex: idx, 'form.space': home.SPACES[idx] || '其他' });
  },

  onVisibility(e) {
    this.setData({ 'form.visibility': e.currentTarget.dataset.key });
  },

  submitEditor() {
    const self = this;
    const f = this.data.form;
    if (!home._norm(f.title) || !home._norm(f.location)) {
      wx.showToast({ title: '请填写名称和位置', icon: 'none' });
      return;
    }
    const payload = Object.assign({}, f, {
      title: home._norm(f.title), location: home._norm(f.location),
      category: home._norm(f.category), note: home._norm(f.note),
    });
    const store = home.createStore();
    const task = this.data.editId
      ? store.update(this.data.editId, payload)
      : store.create(payload);
    task.then(function (res) {
      if (res.error) {
        wx.showToast({ title: res.error.message || '保存失败', icon: 'none' });
        return;
      }
      self.setData({ editorOpen: false });
      wx.showToast({ title: self.data.editId ? '已更新' : '已记下', icon: 'success' });
      self.load();
    });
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
    // 只把自己可见的条目纳入整理（共享条目他人不可改）
    const editable = self.data.all.filter(function (it) { return it.private; });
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
    this.setData({ reorgSpaceIndex: idx, reorgTarget: home.SPACES[idx] || '其他' });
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
