// 档案 · 摇号记录：新表 archive_lottery；status pending/won/lost 手动改，不改可见性；
// 摇号日提醒 → 派生 1 条一次性待办（tasks kind='draw'），走 archive-link 的同一套同步/替换规则。
const store = require('../../utils/store');
const lottery = require('../../utils/lottery-store');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const STATUS_TABS = [
  { v: 'pending', label: '待出结果' },
  { v: 'won', label: '已中签' },
  { v: 'lost', label: '未中签' },
];
const STATUS_CLASS = { pending: 'blue', won: 'green', lost: 'gray' };
const LOT_LEAD = [
  { v: 0, label: '当天' },
  { v: 1, label: '提前 1 天' },
  { v: 3, label: '提前 3 天' },
  { v: 7, label: '提前 7 天' },
];

function emptyForm() {
  return { id: '', title: '', code: '', drawDate: '', status: 'pending', note: '', visibility: 'only_me', belongTo: '', remindOn: true, remindBefore: 1 };
}

function dateShow(ds) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(ds || ''));
  if (!m) return ds || '';
  return m[1] + '年' + Number(m[2]) + '月' + Number(m[3]) + '日';
}

function countdown(it, now) {
  if (it.status !== 'pending') return { text: '', cls: 'gray' };
  const n = archiveLink.daysUntil(it.drawDate, now);
  if (n === null) return { text: '', cls: 'gray' };
  if (n < 0) return { text: '已过摇号日 · 待补结果', cls: 'amber' };
  if (n === 0) return { text: '今天摇号', cls: 'amber' };
  return { text: '还有 ' + n + ' 天', cls: n <= 3 ? 'amber' : 'gray' };
}

Page({
  data: {
    viewState: 'loading',
    list: [],
    sheetVisible: false,
    sheetMode: 'new',
    form: emptyForm(),
    statusTabs: STATUS_TABS,
    leadOptions: LOT_LEAD,
    belongChips: [{ id: '', name: '不指定' }],
  },

  onShow() { this.load(); this.loadMembers(); },

  /** 归属人 chips（成员 + 不指定）；加载失败静默兜底为「不指定」，不阻断表单 */
  loadMembers() {
    const self = this;
    const fallback = function () { self.setData({ belongChips: [{ id: '', name: '不指定' }] }); };
    try {
      require('../../utils/cloud-store').listMembers().then(function (list) {
        const arr = Array.isArray(list) ? list : [];
        if (!arr.length) { fallback(); return; }
        const chips = arr.map(function (m) {
          return { id: m.id || '', name: m.isVirtual ? (m.name + '（待加入）') : m.name };
        });
        self.setData({ belongChips: chips.concat([{ id: '', name: '不指定' }]) });
      }, fallback).catch(fallback);
    } catch (e) { fallback(); }
  },

  load() {
    const self = this;
    if (!this.data.list.length) this.setData({ viewState: 'loading' });
    return Promise.resolve(lottery.createStore().list()).then(function (res) {
      if (!res || res.error) {
        if (res && res.error && store.guardError && store.guardError(res.error)) return;
        self.setData({ viewState: 'error', list: [] });
        return;
      }
      const now = Date.now();
      const rows = (res.data || []).map(function (it) {
        const cd = countdown(it, now);
        const on = it.remindBefore !== null && it.remindBefore !== undefined && !it.remindOff;
        const lead = on ? (Number(it.remindBefore) > 0 ? '提前 ' + Number(it.remindBefore) + ' 天' : '当天') : (it.remindOff ? '已关闭提醒' : '未设提醒');
        return {
          id: it.id,
          title: it.title || '',
          initial: (it.title || '摇').charAt(0),
          code: it.code || '',
          drawDate: it.drawDate || '',
          dateText: dateShow(it.drawDate),
          status: it.status || 'pending',
          statusLabel: it.statusLabel || '待出结果',
          statusClass: STATUS_CLASS[it.status] || 'gray',
          cdText: cd.text,
          cdCls: cd.cls,
          remindOn: on,
          remindBefore: on ? (Number(it.remindBefore) || 0) : null,
          remindText: on ? ('摇号日提醒 · ' + lead) : lead,
          note: it.note || '',
          canEdit: !!it.canEdit,
          vis: it.visibility === 'only_me' ? '仅自己' : '家人可见',
        };
      });
      // D-01：待出结果排前面（摇号日升序），已出结果按摇号日倒序
      rows.sort(function (a, b) {
        const ap = a.status === 'pending' ? 0 : 1;
        const bp = b.status === 'pending' ? 0 : 1;
        if (ap !== bp) return ap - bp;
        if (ap === 0) return String(a.drawDate).localeCompare(String(b.drawDate));
        return String(b.drawDate).localeCompare(String(a.drawDate));
      });
      self.setData({ viewState: rows.length ? 'ready' : 'empty', list: rows });
    }).catch(function () {
      self.setData({ viewState: 'error', list: [] });
    });
  },

  openNew() {
    this.setData({ sheetVisible: true, sheetMode: 'new', form: emptyForm() });
  },

  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const row = (this.data.list || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!row) return;
    if (!row.canEdit) { wx.showToast({ title: '家人共享的记录只有创建者能改', icon: 'none' }); return; }
    const on = row.remindOn;
    this.setData({
      sheetVisible: true, sheetMode: 'edit',
      form: {
        id: row.id, title: row.title, code: row.code, drawDate: row.drawDate,
        status: row.status, note: row.note, visibility: row.vis === '仅自己' ? 'only_me' : 'family',
        belongTo: row.belongTo || '',
        remindOn: on, remindBefore: on ? (row.remindBefore === null || row.remindBefore === undefined ? 1 : row.remindBefore) : 1,
      },
    });
  },

  _leadOf(row) {
    const text = row.remindText || '';
    if (text.indexOf('当天') >= 0) return 0;
    const m = /提前\s*(\d+)\s*天/.exec(text);
    return m ? Number(m[1]) : 1;
  },

  closeSheet() { this.setData({ sheetVisible: false }); },
  onInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ ['form.' + f]: e.detail.value });
  },
  onDate(e) { this.setData({ 'form.drawDate': e.detail.value }); },
  pickStatus(e) { this.setData({ 'form.status': e.currentTarget.dataset.v }); },
  pickVisibility(e) { this.setData({ 'form.visibility': e.currentTarget.dataset.v }); },
  pickBelong(e) { this.setData({ 'form.belongTo': e.currentTarget.dataset.id || '' }); },
  pickLead(e) { this.setData({ 'form.remindBefore': Number(e.currentTarget.dataset.v) || 0 }); },
  toggleRemind(e) { this.setData({ 'form.remindOn': !!e.detail.value }); },

  save() {
    const self = this;
    const f = this.data.form;
    if (!String(f.title || '').trim()) { wx.showToast({ title: '请填写摇号事项名', icon: 'none' }); return; }
    if (!f.drawDate) { wx.showToast({ title: '请选择摇号日', icon: 'none' }); return; }
    const payload = {
      title: f.title, code: f.code, drawDate: f.drawDate, status: f.status, note: f.note,
      visibility: f.visibility,
      belongTo: f.belongTo || '',
      remindBefore: f.remindOn ? Number(f.remindBefore) || 0 : null,
      remindOff: false,
    };
    const ctx = store.getFamilyContext() || {};
    const isNew = this.data.sheetMode === 'new';
    const p = isNew
      ? Promise.resolve(lottery.createStore().create(payload))
      : Promise.resolve(lottery.createStore().update(f.id, payload));
    return p.then(function (res) {
      if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' }); return; }
      return archiveLink.syncDrawTask(taskStore, res.data, {
        meId: ctx.meId || '', meName: ctx.meName || '我', demo: store.isDemoMode(),
      }).then(function (sr) {
        if (sr && sr.error) wx.showToast({ title: '已保存，但摇号日提醒待办没同步成功', icon: 'none' });
        else if (f.remindOn) wx.showToast({ title: '已保存，摇号日会提醒', icon: 'success' });
        else wx.showToast({ title: '已保存', icon: 'success' });
        self.setData({ sheetVisible: false });
        self.load();
      });
    }).catch(function () { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); });
  },

  remove() {
    const self = this;
    const f = this.data.form;
    if (!f.id) return;
    wx.showModal({
      title: '删除这条摇号记录？',
      content: '记录和关联的摇号日提醒待办会一起移入回收站，30 天内可恢复。',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(lottery.createStore().remove(f.id)).then(function (res) {
          if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没删成功，请再试一次', icon: 'none' }); return; }
          return archiveLink.removeDerivedBySource(taskStore, String(f.id), 'draw').then(function () {
            wx.showToast({ title: '已删除', icon: 'success' });
            self.setData({ sheetVisible: false });
            self.load();
          });
        }).catch(function () { wx.showToast({ title: '没删成功，请再试一次', icon: 'none' }); });
      },
    });
  },

  _dateShow: dateShow,
  _countdown: countdown,
});

module.exports = { dateShow: dateShow, countdown: countdown };
