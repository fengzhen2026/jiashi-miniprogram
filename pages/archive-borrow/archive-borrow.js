// 档案 · 借阅卡：卡面 = home_items(type=info, category=卡券, scene='borrow')；
// 当前借阅 = tasks(kind='return', sourceId=卡面 id)；已还 = 完成待办；续借 = 原地更新同一待办 due（L-04）。
const store = require('../../utils/store');
const home = require('../../utils/home-store');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const LEVEL_CLASS = { expired: 'red', danger: 'red', warn: 'amber' };

function bookLeft(dueAt, now) {
  const ds = archiveLink.tsToDate(dueAt);
  const n = archiveLink.daysUntil(ds, now);
  if (n === null) return { text: '', cls: 'gray', days: 0, dateStr: ds };
  if (n < 0) return { text: '已逾期 ' + (-n) + ' 天', cls: 'red', days: n, dateStr: ds };
  if (n === 0) return { text: '今天到期', cls: 'amber', days: 0, dateStr: ds };
  if (n <= 3) return { text: '还剩 ' + n + ' 天', cls: 'amber', days: n, dateStr: ds };
  return { text: '还剩 ' + n + ' 天', cls: 'gray', days: n, dateStr: ds };
}

function isOpenTask(t) {
  return !!t && t.kind === 'return' && !archiveLink.isClosedTask(t);
}

Page({
  data: {
    viewState: 'loading',
    cards: [],
    sheetVisible: false,
    sheetKind: '',
    cardForm: { title: '', issuer: '', value: '', expireAt: '' },
    bookForm: { cardId: '', cardTitle: '', book: '', dueDate: '' },
    renewForm: { taskId: '', book: '', dueDate: '' },
  },

  onShow() { this.load(); },

  load() {
    const self = this;
    if (!this.data.cards.length) this.setData({ viewState: 'loading' });
    return Promise.all([
      Promise.resolve(home.createStore().list({ familyId: (store.getFamilyContext() || {}).familyId })),
      Promise.resolve(taskStore.list()).catch(function () { return { data: [] }; }),
    ]).then(function (pair) {
      const hres = pair[0];
      if (!hres || hres.error) {
        if (hres && hres.error && store.guardError && store.guardError(hres.error)) return;
        self.setData({ viewState: 'error', cards: [] });
        return;
      }
      const allItems = (hres.data || []).filter(function (it) { return it && it.type === 'info' && it.scene === 'borrow'; });
      self._cards = allItems;
      const idSet = {};
      allItems.forEach(function (it) { idSet[String(it.id)] = true; });
      const tasks = ((pair[1] && pair[1].data) || []).filter(function (t) {
        return isOpenTask(t) && idSet[String(t.sourceId || '')];
      });
      const now = Date.now();
      const cards = allItems.map(function (it) {
        const exp = home.expireLabel(it.expireAt) || null;
        const books = tasks.filter(function (t) { return String(t.sourceId) === String(it.id); }).map(function (t) {
          const meta = t.meta || {};
          const lf = bookLeft(t.dueAt, now);
          return {
            id: t.id,
            book: meta.book || String(t.title || '').replace(/^《|》还书$/g, ''),
            dueText: lf.dateStr ? (lf.dateStr + ' 应还') : '未设应还日',
            leftText: lf.text,
            leftCls: lf.cls,
            dueDate: lf.dateStr,
          };
        }).sort(function (a, b) { return (archiveLink.daysUntil(a.dueDate, now) || 0) - (archiveLink.daysUntil(b.dueDate, now) || 0); });
        return {
          id: it.id,
          title: it.title || '',
          initial: (it.title || '卡').charAt(0),
          issuer: it.issuer || '',
          value: it.value || '',
          expireAt: it.expireAt || '',
          expireLabel: exp ? exp.label : '',
          levelClass: exp ? (LEVEL_CLASS[exp.level] || 'gray') : 'gray',
          expired: !!(exp && exp.days < 0),
          canEdit: !!it.canEdit,
          vis: it.visibility === 'only_me' ? '仅自己' : '家人可见',
          books: books,
          count: books.length,
        };
      });
      self.setData({ viewState: cards.length ? 'ready' : 'empty', cards: cards });
    }).catch(function () {
      self.setData({ viewState: 'error', cards: [] });
    });
  },

  // ---------- 新建借阅卡 ----------
  openNewCard() {
    this.setData({
      sheetVisible: true, sheetKind: 'card',
      cardForm: { title: '', issuer: '', value: '', expireAt: '' },
    });
  },
  onCardInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ ['cardForm.' + f]: e.detail.value });
  },
  onCardDate(e) { this.setData({ 'cardForm.expireAt': e.detail.value }); },
  saveCard() {
    const self = this;
    const f = this.data.cardForm;
    if (!String(f.title || '').trim()) { wx.showToast({ title: '请填写借阅卡名称', icon: 'none' }); return; }
    if (!String(f.value || '').trim()) { wx.showToast({ title: '请填写证号 / 卡号', icon: 'none' }); return; }
    if (!f.expireAt) { wx.showToast({ title: '请选择有效期', icon: 'none' }); return; }
    return Promise.resolve(home.createStore().create({
      type: 'info', title: f.title, issuer: f.issuer, value: f.value, expireAt: f.expireAt,
      category: '卡券', scene: 'borrow', visibility: 'only_me',
      location: '', space: '其他', note: '',
    })).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '借阅卡已建好', icon: 'success' });
      self.setData({ sheetVisible: false, sheetKind: '' });
      self.load();
    }).catch(function () { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); });
  },

  // ---------- 记一本借的书 ----------
  openAddBook(e) {
    const id = e.currentTarget.dataset.id;
    const card = (this._cards || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!card) return;
    if (!card.canEdit) { wx.showToast({ title: '家人共享的卡只有创建者能记借阅', icon: 'none' }); return; }
    this.setData({
      sheetVisible: true, sheetKind: 'book',
      bookForm: { cardId: card.id, cardTitle: card.title || '', book: '', dueDate: '' },
    });
  },
  onBookInput(e) { this.setData({ 'bookForm.book': e.detail.value }); },
  onBookDate(e) { this.setData({ 'bookForm.dueDate': e.detail.value }); },
  saveBook() {
    const self = this;
    const f = this.data.bookForm;
    if (!String(f.book || '').trim()) { wx.showToast({ title: '请填写书名', icon: 'none' }); return; }
    if (!f.dueDate) { wx.showToast({ title: '请选择应还日', icon: 'none' }); return; }
    const card = (this._cards || []).filter(function (x) { return String(x.id) === String(f.cardId); })[0];
    if (!card) { wx.showToast({ title: '这张卡可能已被删除', icon: 'none' }); return; }
    const ctx = store.getFamilyContext() || {};
    return archiveLink.createReturnTask(taskStore, {
      card: card, book: f.book, dueDate: f.dueDate,
      meId: ctx.meId || '', meName: ctx.meName || '我', demo: store.isDemoMode(),
    }).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没记上，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '已记下，还书日前 1 天提醒', icon: 'success' });
      self.setData({ sheetVisible: false, sheetKind: '' });
      self.load();
    }).catch(function () { wx.showToast({ title: '没记上，请再试一次', icon: 'none' }); });
  },

  // ---------- 已还 ----------
  markReturned(e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    return archiveLink.completeReturnTask(taskStore, id).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: '没更新成功，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '已还，从当前借阅移除', icon: 'success' });
      self.load();
    }).catch(function () { wx.showToast({ title: '没更新成功，请再试一次', icon: 'none' }); });
  },

  // ---------- 续借 ----------
  openRenew(e) {
    const ds = e.currentTarget.dataset || {};
    const cardId = ds.card;
    const taskId = ds.task;
    const card = (this._cards || []).filter(function (x) { return String(x.id) === String(cardId); })[0];
    if (card && !card.canEdit) { wx.showToast({ title: '家人共享的卡只有创建者能续借', icon: 'none' }); return; }
    let book = '';
    let dueDate = '';
    (this.data.cards || []).forEach(function (c) {
      (c.books || []).forEach(function (b) {
        if (String(b.id) === String(taskId)) { book = b.book; dueDate = b.dueDate; }
      });
    });
    this.setData({ sheetVisible: true, sheetKind: 'renew', renewForm: { taskId: taskId, book: book, dueDate: dueDate } });
  },
  onRenewDate(e) { this.setData({ 'renewForm.dueDate': e.detail.value }); },
  saveRenew() {
    const self = this;
    const f = this.data.renewForm;
    if (!f.taskId || !f.dueDate) { wx.showToast({ title: '请选择新的应还日', icon: 'none' }); return; }
    return archiveLink.renewReturnTask(taskStore, f.taskId, f.dueDate).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: '没更新成功，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '已续借，还书日已更新', icon: 'success' });
      self.setData({ sheetVisible: false, sheetKind: '' });
      self.load();
    }).catch(function () { wx.showToast({ title: '没更新成功，请再试一次', icon: 'none' }); });
  },

  // ---------- 删卡（级联删还书待办，由 home-store.remove 统一处理） ----------
  deleteCard(e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    const card = (this.data.cards || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!card) return;
    if (!card.canEdit) { wx.showToast({ title: '家人共享的卡只有创建者能删', icon: 'none' }); return; }
    wx.showModal({
      title: '删除这张借阅卡？',
      content: card.count > 0
        ? '卡面与名下 ' + card.count + ' 条在借记录会一起移入回收站，30 天内可恢复。'
        : '卡面（证号、有效期）会移入回收站，30 天内可恢复。',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(home.createStore().remove(id)).then(function (res) {
          if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没删成功，请再试一次', icon: 'none' }); return; }
          wx.showToast({ title: '已删除', icon: 'success' });
          self.load();
        }).catch(function () { wx.showToast({ title: '没删成功，请再试一次', icon: 'none' }); });
      },
    });
  },

  closeSheet() { this.setData({ sheetVisible: false, sheetKind: '' }); },
  noop() {},

  _bookLeft: bookLeft,
});

module.exports = { bookLeft: bookLeft };
