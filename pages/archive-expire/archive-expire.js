// 档案 · 到期提醒：只读 home_items（type=info 且有 expire_at）汇总展示；
// 提醒开关 / 提前天数 / 对象写回 home_items（remind_before/remind_to/remind_off），
// 派生待办由 home-store.update 内的 archive-link 联动生成/替换/关闭（INV-1~4）。
const store = require('../../utils/store');
const home = require('../../utils/home-store');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const LEAD_OPTIONS = [
  { v: 0, label: '当天' },
  { v: 3, label: '提前 3 天' },
  { v: 7, label: '提前 7 天' },
  { v: 15, label: '提前 15 天' },
  { v: 30, label: '提前 30 天' },
  { v: 90, label: '提前 90 天' },
];
// 关联查看：到期条目 → 家记定位该条（可编辑→修改弹层；仅可查看→只读详情）
function focusUrl(id) {
  if (id === undefined || id === null || id === '') return '';
  return '/pages/jiacang/jiacang?focus=' + encodeURIComponent(String(id));
}

const LEVEL_CLASS = { expired: 'red', danger: 'red', warn: 'amber' };

function remindTextOf(it, members) {
  if (it.remindBefore !== null && it.remindBefore !== undefined && it.remindOff) return '已关闭提醒（改期不自动重开）';
  if (it.remindBefore === null || it.remindBefore === undefined) return '未设提醒 · 点此开启';
  const d = Number(it.remindBefore) || 0;
  const lead = d > 0 ? ('提前 ' + d + ' 天') : '当天';
  let who = '仅自己';
  if (it.remindTo === 'family') who = '家人共享';
  else if (it.remindTo && it.remindTo !== 'owner') {
    const m = (members || []).filter(function (x) { return String(x.id) === String(it.remindTo); })[0];
    who = m ? m.name : '自己';
  }
  return lead + ' · ' + who;
}

Page({
  data: {
    viewState: 'loading',
    list: [],
    sheetVisible: false,
    sheet: null,
    leadOptions: LEAD_OPTIONS,
    leadPick: 7,
    targets: [],
    targetPick: 'owner',
  },

  onShow() { this.load(); },

  load() {
    const self = this;
    if (!this.data.list.length) this.setData({ viewState: 'loading' });
    const membersP = Promise.resolve(store.listMembers()).catch(function () { return []; });
    return Promise.resolve(home.createStore().list({ familyId: (store.getFamilyContext() || {}).familyId })).then(function (res) {
      if (!res || res.error) {
        if (res && res.error && store.guardError && store.guardError(res.error)) return;
        self.setData({ viewState: 'error', list: [] });
        return;
      }
      return membersP.then(function (members) {
        self._members = members || [];
        const rows = [];
        (res.data || []).forEach(function (it) {
          if (!it || it.type !== 'info' || !it.expireAt) return;
          const exp = home.expireLabel(it.expireAt) || { label: '', level: '', days: 0 };
          rows.push({
            id: it.id,
            title: it.title || '',
            initial: (it.title || '到').charAt(0),
            catLabel: it.category || '',
            issuer: it.issuer || '',
            dateText: it.expireAt,
            expireLabel: exp.label,
            expireDays: exp.days,
            levelClass: LEVEL_CLASS[exp.level] || 'gray',
            remindOn: it.remindBefore !== null && it.remindBefore !== undefined && !it.remindOff,
            remindOff: !!it.remindOff,
            remindText: remindTextOf(it, self._members),
            canEdit: !!it.canEdit,
            vis: it.visibility === 'only_me' ? '仅自己' : '家人可见',
          });
        });
        rows.sort(function (a, b) { return (Number(a.expireDays) || 0) - (Number(b.expireDays) || 0); });
        self.setData({ viewState: rows.length ? 'ready' : 'empty', list: rows });
      });
    }).catch(function () {
      self.setData({ viewState: 'error', list: [] });
    });
  },

  openRemind(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const row = (this.data.list || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!row) return;
    if (!row.canEdit) { wx.showToast({ title: '家人共享的条目只有创建者能改提醒', icon: 'none' }); return; }
    const self = this;
    let item = (this._items || []).filter(function (x) { return String(x.id) === String(id); })[0];
    // 以当前列表行还原最少信息：打开时重新拉一次列表保证 remindTo/visibility 最新
    Promise.resolve(home.createStore().list({ familyId: (store.getFamilyContext() || {}).familyId })).then(function (res) {
      const all = (res && res.data) || [];
      self._items = all;
      item = all.filter(function (x) { return String(x.id) === String(id); })[0];
      if (!item) { wx.showToast({ title: '这条记录可能已删除', icon: 'none' }); return; }
      const targets = archiveLink.allowedRemindTargets(item, self._members || []);
      const allowKeys = targets.map(function (t) { return t.key; });
      let pick = item.remindTo || 'owner';
      if (allowKeys.indexOf(pick) < 0) pick = 'owner';
      const leadPick = (item.remindBefore !== null && item.remindBefore !== undefined) ? Number(item.remindBefore) : 7;
      self.setData({
        sheetVisible: true,
        sheet: { id: item.id, title: item.title || '', expireAt: item.expireAt || '', remindOn: row.remindOn, remindOff: row.remindOff },
        targets: targets,
        targetPick: pick,
        leadPick: leadPick,
      });
    }).catch(function () { wx.showToast({ title: '没打开，请稍后再试', icon: 'none' }); });
  },

  closeSheet() { this.setData({ sheetVisible: false, sheet: null }); },

  pickLead(e) { this.setData({ leadPick: Number(e.currentTarget.dataset.v) || 0 }); },
  pickTarget(e) { this.setData({ targetPick: e.currentTarget.dataset.k || 'owner' }); },

  saveRemind() {
    const self = this;
    const sh = this.data.sheet;
    if (!sh || !sh.id) return;
    const patch = {
      remindBefore: this.data.leadPick,
      remindTo: this.data.targetPick,
      remindOff: false,
      remindMembers: this._members || [],
    };
    return Promise.resolve(home.createStore().update(sh.id, patch)).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' }); return; }
      const d = Number(patch.remindBefore) || 0;
      wx.showToast({ title: d > 0 ? ('已设提前 ' + d + ' 天提醒') : '已设当天提醒', icon: 'success' });
      if (res.warning) wx.showToast({ title: res.warning, icon: 'none' });
      self.setData({ sheetVisible: false, sheet: null });
      self.load();
    }).catch(function () { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); });
  },

  closeRemind() {
    const self = this;
    const sh = this.data.sheet;
    if (!sh || !sh.id) return;
    return Promise.resolve(home.createStore().update(sh.id, { remindBefore: null, remindTo: 'owner', remindOff: false })).then(function (res) {
      if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没关闭成功，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '已关闭提醒', icon: 'success' });
      self.setData({ sheetVisible: false, sheet: null });
      self.load();
    }).catch(function () { wx.showToast({ title: '没关闭成功，请再试一次', icon: 'none' }); });
  },

  goJiacang() { wx.navigateTo({ url: '/pages/jiacang/jiacang' }); },

  goRecord(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const url = focusUrl(id);
    if (!url) return;
    wx.navigateTo({ url: url });
  },

  goRecordFromSheet() {
    const sh = this.data.sheet;
    const url = focusUrl(sh && sh.id);
    if (!url) return;
    this.setData({ sheetVisible: false, sheet: null });
    wx.navigateTo({ url: url });
  },

  // 测试钩子：纯函数校验
  _remindTextOf: remindTextOf,
  _focusUrl: focusUrl,
});

module.exports = { remindTextOf: remindTextOf, LEAD_OPTIONS: LEAD_OPTIONS, focusUrl: focusUrl };
