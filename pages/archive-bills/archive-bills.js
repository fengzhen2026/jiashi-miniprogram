// 档案 · 账单与订阅：新表 archive_bills；金额落本机金额 map 的 b:<id>、尾号落本机独立键；
// 保存后按条件派生 1 条待办（tasks kind='bill'），走 archive-link 同一套同步/替换规则。
const store = require('../../utils/store');
const bill = require('../../utils/bill-store');
const gift = require('../../utils/gift-store');
const archiveLink = require('../../utils/archive-link');
const amountHistory = require('../../utils/amount-history');
const taskStore = store.createTaskStore();

const AMOUNT_LOCAL_TIP_KEY = 'jiashi_amount_local_tip_v1';

/** 修改记录时间戳 → M/D 展示 */
function fmtMD(ts) {
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '/' + d.getDate();
}

const TYPE_TABS = [
  { v: 'subscription', label: '订阅' },
  { v: 'utility', label: '生活缴费' },
];
const PERIOD_TABS = [
  { v: 'monthly', label: '每月' },
  { v: 'quarterly', label: '每季' },
  { v: 'yearly', label: '每年' },
];
const LEAD_OPTIONS = [
  { v: 0, label: '当天' },
  { v: 1, label: '提前 1 天' },
  { v: 3, label: '提前 3 天' },
  { v: 7, label: '提前 7 天' },
  { v: 15, label: '提前 15 天' },
  { v: 30, label: '提前 30 天' },
];
const CHANNEL_TABS = [
  { v: '', label: '不用' },
  { v: 'wechat', label: '微信' },
  { v: 'alipay', label: '支付宝' },
  { v: 'bank', label: '银行' },
  { v: 'phone', label: '话费' },
];
const VIS_TABS = [
  { v: 'only_me', label: '仅自己' },
  { v: 'family', label: '家人可见' },
];

function emptyForm() {
  return {
    id: '', billType: 'subscription', title: '', issuer: '', period: 'monthly',
    nextDate: '', trialEnd: '', remindOn: true, remindBefore: 3, autoDebit: false,
    channel: '', tail: '', amount: '', note: '', visibility: 'only_me', status: 'active',
    belongTo: '', belongName: '',
  };
}

function dateShow(ds) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(ds || ''));
  if (!m) return ds || '';
  return m[1] + '年' + Number(m[2]) + '月' + Number(m[3]) + '日';
}

function periodText(it) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String((it && it.nextDate) || ''));
  if (!m) return '';
  const mon = Number(m[2]);
  const day = Number(m[3]);
  if (it.period === 'yearly') return '每年 ' + mon + ' 月 ' + day + ' 日';
  if (it.period === 'quarterly') return '每季 ' + day + ' 日';
  return '每月 ' + day + ' 日';
}

function countdown(it, now) {
  if (!it) return { text: '', cls: 'gray' };
  if (it.status === 'stopped') return { text: '已停用', cls: 'gray' };
  if (it.autoDebit) return { text: '免提醒', cls: 'gray' };
  if (it.remindOff) return { text: '提醒已关', cls: 'gray' };
  const n = archiveLink.daysUntil(it.nextDate, now);
  if (n === null) return { text: '', cls: 'gray' };
  if (n < 0) return { text: '已逾期 ' + (-n) + ' 天', cls: 'red' };
  if (n === 0) return { text: '今天', cls: 'amber' };
  return { text: '还有 ' + n + ' 天', cls: n <= 3 ? 'amber' : 'blue' };
}

function remindLineOf(it) {
  if (it.status === 'stopped') return '已停用 · 不再提醒';
  if (it.autoDebit) return '代扣 · 免提醒';
  if (it.remindOff) return '提醒已关';
  const lead = Number(it.remindBefore) > 0 ? '提前 ' + Number(it.remindBefore) + ' 天' : '当天提醒';
  return lead;
}

Page({
  data: {
    viewState: 'loading',
    list: [],
    stoppedList: [],
    stoppedOpen: false,
    sheetVisible: false,
    sheetMode: 'new',
    form: emptyForm(),
    typeTabs: TYPE_TABS,
    periodTabs: PERIOD_TABS,
    leadOptions: LEAD_OPTIONS,
    belongChips: [{ id: '', name: '不指定' }],
    channelTabs: CHANNEL_TABS,
    visTabs: VIS_TABS,
  },

  onLoad(options) {
    if (options && options.open === 'add') this.setData({ sheetVisible: true, sheetMode: 'new', form: emptyForm() });
  },

  onShow() { this.load(); this.loadMembers(); },

  /** 归属人 chips（成员 + 不指定）；失败静默兜底，不阻断表单 */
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
    if (!this.data.list.length && !this.data.stoppedList.length) this.setData({ viewState: 'loading' });
    const fam = store.getFamilyContext() || {};
    const meId = fam.meId || '';
    return Promise.resolve(bill.listBills({ familyId: fam.familyId })).then(function (res) {
      if (!res || res.error) {
        if (res && res.error && store.guardError && store.guardError(res.error)) return;
        self.setData({ viewState: 'error', list: [], stoppedList: [] });
        return;
      }
      const now = Date.now();
      const map = gift.readAmounts();
      const rows = (res.data || []).map(function (it) {
        const cd = countdown(it, now);
        const mine = String(it.ownerId || '') === String(meId);
        const amtVal = mine ? bill.localAmountOf(it.id) : 0;
        const tailVal = mine ? bill.localTailOf(it.id) : '';
        return Object.assign({}, it, {
          initial: String(it.issuer || it.title || '账').charAt(0),
          name: it.title || '',
          issuerText: it.issuer || '',
          periodText: periodText(it),
          dateText: dateShow(it.nextDate),
          trialText: it.trialEnd ? ('试用到 ' + dateShow(it.trialEnd)) : '',
          amountText: bill.amountTextOf(it, meId, map),
          tailText: tailVal ? ('尾号 ' + tailVal) : '',
          visText: it.visibility === 'only_me' ? '仅自己' : '家人可见',
          typeLabel: it.billType === 'utility' ? '生活缴费' : '订阅',
          cdText: cd.text,
          cdCls: cd.cls,
          remindLine: remindLineOf(it),
          localAmount: amtVal || 0,
          localTail: tailVal || '',
          canEdit: !!it.canEdit,
        });
      });
      const active = rows.filter(function (x) { return x.status !== 'stopped'; });
      const stopped = rows.filter(function (x) { return x.status === 'stopped'; });
      const byDate = function (a, b) { return String(a.nextDate).localeCompare(String(b.nextDate)); };
      active.sort(byDate);
      stopped.sort(byDate);
      self.setData({ viewState: rows.length ? 'ready' : 'empty', list: active, stoppedList: stopped });

      // 试用期已过的账单：打开页面时自动把待办切回周期提醒（幂等，无变化时不改写）
      rows.forEach(function (it) {
        if (it.status !== 'active' || it.autoDebit || it.remindOff) return;
        if (!it.trialEnd || archiveLink.daysUntil(it.trialEnd, now) >= 0) return;
        archiveLink.syncBillTask(taskStore, it, {
          meId: meId, meName: fam.meName || '我', demo: store.isDemoMode(), now: now,
        });
      });
    }).catch(function () {
      self.setData({ viewState: 'error', list: [], stoppedList: [] });
    });
  },

  openNew() {
    this.setData({ sheetVisible: true, sheetMode: 'new', form: emptyForm() });
  },

  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const all = (this.data.list || []).concat(this.data.stoppedList || []);
    const row = all.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!row) return;
    if (!row.canEdit) { wx.showToast({ title: '家人共享的记录只有创建者能改', icon: 'none' }); return; }
    // 金额修改记录（仅本机、仅自己可见）：新→旧，最多展示 10 条
    const amountHist = amountHistory.list('b', row.id).map(function (e) {
      return { text: gift.fmtYuan(e.f) + ' → ' + gift.fmtYuan(e.t), dateText: fmtMD(e.at) };
    });
    this.setData({
      sheetVisible: true,
      sheetMode: 'edit',
      amountHist: amountHist,
      form: {
        id: row.id,
        billType: row.billType,
        title: row.title,
        issuer: row.issuer || '',
        period: row.period,
        nextDate: row.nextDate || '',
        trialEnd: row.trialEnd || '',
        remindOn: !row.remindOff,
        remindBefore: Number(row.remindBefore) || 0,
        autoDebit: !!row.autoDebit,
        channel: row.channel || '',
        tail: row.localTail || '',
        amount: row.localAmount ? String(row.localAmount) : '',
        note: row.note || '',
        visibility: row.visibility === 'family' ? 'family' : 'only_me',
        status: row.status || 'active',
        belongTo: row.belongTo || '',
        belongName: row.belongName || '',
      },
    });
  },

  closeSheet() { this.setData({ sheetVisible: false }); },
  toggleStopped() { this.setData({ stoppedOpen: !this.data.stoppedOpen }); },

  onInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ ['form.' + f]: e.detail.value });
  },
  onDate(e) { this.setData({ 'form.nextDate': e.detail.value }); },
  onTrialDate(e) { this.setData({ 'form.trialEnd': e.detail.value }); },
  clearTrial() { this.setData({ 'form.trialEnd': '' }); },
  pickType(e) {
    const v = e.currentTarget.dataset.v;
    const patch = { 'form.billType': v };
    if (v === 'subscription') patch['form.visibility'] = 'only_me';
    this.setData(patch);
  },
  pickPeriod(e) { this.setData({ 'form.period': e.currentTarget.dataset.v }); },
  pickLead(e) { this.setData({ 'form.remindBefore': Number(e.currentTarget.dataset.v) || 0 }); },
  pickChannel(e) { this.setData({ 'form.channel': e.currentTarget.dataset.v || '' }); },
  pickVisibility(e) { this.setData({ 'form.visibility': e.currentTarget.dataset.v }); },
  pickBelong(e) { this.setData({ 'form.belongTo': e.currentTarget.dataset.id || '', 'form.belongName': e.currentTarget.dataset.name || '' }); },
  toggleRemind(e) { this.setData({ 'form.remindOn': !!e.detail.value }); },
  toggleAuto(e) { this.setData({ 'form.autoDebit': !!e.detail.value }); },

  save() {
    const self = this;
    const f = this.data.form;
    if (!String(f.title || '').trim()) { wx.showToast({ title: '请填写名称，如：视频会员 / 电费', icon: 'none' }); return; }
    if (!f.nextDate) { wx.showToast({ title: '请选择下次扣费或缴费日期', icon: 'none' }); return; }
    if (f.trialEnd && f.trialEnd > f.nextDate) { wx.showToast({ title: '试用截止日要早于下次日期', icon: 'none' }); return; }

    // 本机字段先校验：金额、尾号（都不上云）
    let amt = 0;
    if (String(f.amount == null ? '' : f.amount).trim()) {
      const pa = gift.parseAmount(f.amount);
      if (!pa.ok) { wx.showToast({ title: pa.message, icon: 'none' }); return; }
      amt = pa.value;
    }
    const pt = bill.parseTail(f.tail);
    if (!pt.ok) { wx.showToast({ title: pt.message, icon: 'none' }); return; }
    const redCheck = bill.checkCardNo(f.title) || bill.checkCardNo(f.issuer) || bill.checkCardNo(f.note)
      || bill.checkRedline(f.title) || bill.checkRedline(f.issuer) || bill.checkRedline(f.note);
    if (redCheck) { wx.showToast({ title: redCheck.message, icon: 'none' }); return; }

    const payload = {
      billType: f.billType,
      title: f.title,
      issuer: f.issuer,
      period: f.period,
      nextDate: f.nextDate,
      trialEnd: f.trialEnd || '',
      autoDebit: !!f.autoDebit,
      remindBefore: Number(f.remindBefore) || 0,
      remindOff: !f.remindOn,
      channel: f.channel,
      belongTo: f.belongTo || '',
      belongName: f.belongName || '',
      visibility: f.billType === 'subscription' ? 'only_me' : f.visibility,
      status: f.status,
      note: f.note,
    };
    const fam = store.getFamilyContext() || {};
    const isNew = this.data.sheetMode === 'new';
    // 编辑且填了金额：云端更新前取本机旧值（record 内部自判有效性）
    const oldAmt = (!isNew && amt > 0) ? bill.localAmountOf(f.id) : 0;
    const p = isNew ? bill.createBill(payload) : bill.updateBill(f.id, payload);
    return Promise.resolve(p).then(function (res) {
      if (!res || res.error) {
        wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' });
        return;
      }
      const saved = res.data;
      // 云成功后再写本机（金额共用金额 map 的 b:<id>，尾号独立键）；修改记录随金额一并只落本机
      if (!isNew && amt > 0) amountHistory.record('b', saved.id, oldAmt, amt);
      bill.setLocalAmount(saved.id, amt);
      bill.setLocalTail(saved.id, pt.value);
      return archiveLink.syncBillTask(taskStore, saved, {
        meId: fam.meId || '', meName: fam.meName || '我', demo: store.isDemoMode(),
      }).then(function (sr) {
        if (sr && sr.error) wx.showToast({ title: '已保存，但扣费提醒待办没同步成功', icon: 'none' });
        else if (payload.remindOff === false && !payload.autoDebit && payload.status === 'active') wx.showToast({ title: '已保存，到期会提醒', icon: 'success' });
        else {
          // 首次保存成功：一次性轻提示「金额与修改记录仅存本机」（触点①，只出一次）
          let tipped = false;
          try { tipped = !!wx.getStorageSync(AMOUNT_LOCAL_TIP_KEY); } catch (e0) {}
          if (!tipped) {
            try { wx.setStorageSync(AMOUNT_LOCAL_TIP_KEY, 1); } catch (e1) {}
            wx.showToast({ title: '已保存 · 金额与修改记录仅存本机', icon: 'none', duration: 2200 });
          } else {
            wx.showToast({ title: '已保存', icon: 'success' });
          }
        }
        self.setData({ sheetVisible: false });
        self.load();
      });
    }).catch(function () { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); });
  },

  toggleStatus() {
    const self = this;
    const f = this.data.form;
    if (!f.id) return;
    const toStop = f.status !== 'stopped';
    wx.showModal({
      title: toStop ? '停用这条账单？' : '重新启用？',
      content: toStop ? '停用后不再提醒，并折叠到「已停用」；以后可以重新启用。' : '重新启用后按下次日期恢复提醒。',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(bill.updateBill(f.id, { status: toStop ? 'stopped' : 'active' })).then(function (res) {
          if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没改成功，请再试一次', icon: 'none' }); return; }
          const fam = store.getFamilyContext() || {};
          return archiveLink.syncBillTask(taskStore, res.data, {
            meId: fam.meId || '', meName: fam.meName || '我', demo: store.isDemoMode(),
          }).then(function () {
            wx.showToast({ title: toStop ? '已停用' : '已重新启用', icon: 'success' });
            self.setData({ sheetVisible: false });
            self.load();
          });
        }).catch(function () { wx.showToast({ title: '没改成功，请再试一次', icon: 'none' }); });
      },
    });
  },

  remove() {
    const self = this;
    const f = this.data.form;
    if (!f.id) return;
    wx.showModal({
      title: '删除这条账单？',
      content: '关联的扣费提醒待办会一起移入回收站，30 天内可恢复；彻底删除后才清掉本机的金额和尾号。',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(bill.removeBill(f.id)).then(function (res) {
          if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没删成功，请再试一次', icon: 'none' }); return; }
          return archiveLink.removeDerivedBySource(taskStore, String(f.id), 'bill').then(function () {
            // 软删期间保留本机金额与尾号（回收站二期 Q3）：彻底删除 / 过期清理时才清
            wx.showToast({ title: '已删除', icon: 'success' });
            self.setData({ sheetVisible: false });
            self.load();
          });
        }).catch(function () { wx.showToast({ title: '没删成功，请再试一次', icon: 'none' }); });
      },
    });
  },

  _dateShow: dateShow,
  _periodText: periodText,
  _countdown: countdown,
  _remindLineOf: remindLineOf,
});

module.exports = { dateShow: dateShow, periodText: periodText, countdown: countdown, remindLineOf: remindLineOf };
