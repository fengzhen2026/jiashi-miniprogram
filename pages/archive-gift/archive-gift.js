// 家庭档案 P2-① · 压岁钱礼薄：表 archive_gift（无金额列）+ 本机金额
// 金额只存本机；合计口径 ①：筛选结果内全部由我录入才显示数值，混入家人记录显示「—」+「含家人记录」。
// 不派生待办、不进 NLP；页面与模块文案避开 Q-07 列出的禁用词（测试做源码扫描）。
const store = require('../../utils/store');
const gift = require('../../utils/gift-store');
const amountHistory = require('../../utils/amount-history');

const AMOUNT_LOCAL_TIP_KEY = 'jiashi_amount_local_tip_v1';

/** 修改记录时间戳 → M/D 展示 */
function fmtMD(ts) {
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function todayStr(nowTs) {
  const d = new Date(nowTs || Date.now());
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}

function shortDate(ds) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(ds || ''));
  if (!m) return ds || '';
  return ('0' + Number(m[2])).slice(-2) + '-' + ('0' + Number(m[3])).slice(-2);
}

/** 按年份 / 孩子 / 方向筛选（childKey='all' 全部；'' 不指定；其它为成员 id；dirKey='in'/'out' 缺省不过滤方向） */
function filterItems(all, year, childKey, dirKey) {
  const arr = Array.isArray(all) ? all : [];
  let rows = arr.filter(function (g) { return String(g.giftDate || '').slice(0, 4) === String(year); });
  if (dirKey === 'in' || dirKey === 'out') {
    rows = rows.filter(function (g) { return (g.direction === 'out' ? 'out' : 'in') === dirKey; });
  }
  if (childKey === 'all' || childKey === undefined || childKey === null) return rows;
  return rows.filter(function (g) { return String(g.belongTo || '') === String(childKey); });
}

/** 年份范围：有数据的年份 ∪ 今年，连续展开 */
function yearRange(all, nowYear) {
  const set = {};
  set[Number(nowYear)] = 1;
  (all || []).forEach(function (g) {
    const y = Number(String(g.giftDate || '').slice(0, 4));
    if (y) set[y] = 1;
  });
  const ys = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  const min = ys[0];
  const max = ys[ys.length - 1];
  const out = [];
  for (let y = min; y <= max; y++) out.push(y);
  return out;
}

Page({
  data: {
    viewState: 'loading',
    year: new Date().getFullYear(),
    minYear: new Date().getFullYear(),
    maxYear: new Date().getFullYear(),
    dirKey: 'in',
    dirChips: [],
    childChips: [],
    childKey: 'all',
    summary: { head: '', totalText: '—', totalVisible: false, note: '' },
    list: [],
    belongChips: [{ id: '', name: '不指定' }],
    sheetVisible: false,
    sheetMode: 'new',
    form: { id: '', direction: 'in', belongTo: '', belongName: '', giver: '', amount: '', giftDate: '', note: '' },
  },

  onLoad(options) {
    const now = new Date();
    this.setData({ year: now.getFullYear() });
    if (options && options.open === 'add') {
      this.openNew();
    }
    this.loadMembers();
  },

  onShow() { this.load(); },

  loadMembers() {
    const self = this;
    const done = function (chips) {
      self.setData({ belongChips: chips });
      const kid = chips.filter(function (c) { return c.isKid; })[0];
      if (kid && self.data.sheetMode === 'new' && self.data.form.direction !== 'out' && self.data.form.giver === '' && !self.data.form.belongTo) {
        self.setData({ 'form.belongTo': kid.id, 'form.belongName': kid.name });
      }
    };
    const fallback = function () { done([{ id: '', name: '不指定' }]); };
    try {
      require('../../utils/cloud-store').listMembers().then(function (list) {
        const arr = Array.isArray(list) ? list : [];
        if (!arr.length) { fallback(); return; }
        const chips = arr.map(function (m) {
          return { id: m.id || '', name: m.isVirtual ? (m.name + '（待加入）') : m.name, isKid: m.role === '孩子' };
        });
        done(chips.concat([{ id: '', name: '不指定' }]));
      }, fallback).catch(fallback);
    } catch (e) { fallback(); }
  },

  load() {
    const self = this;
    if (!this._all) this.setData({ viewState: 'loading' });
    const fam = store.getFamilyContext() || {};
    return Promise.resolve(gift.createStore().list({ familyId: fam.familyId })).then(function (res) {
      if (!res || res.error) {
        if (res && res.error && store.guardError && store.guardError(res.error)) return;
        self._all = null;
        self.setData({ viewState: 'error', list: [] });
        return;
      }
      self._all = res.data || [];
      self.render();
    }).catch(function () {
      self._all = null;
      self.setData({ viewState: 'error', list: [] });
    });
  },

  render() {
    const all = this._all || [];
    const fam = store.getFamilyContext() || {};
    const meId = fam.meId || '';
    const map = gift.readAmounts();
    const now = new Date();
    const years = yearRange(all, now.getFullYear());
    let year = Number(this.data.year);
    if (year < years[0] || year > years[years.length - 1]) year = now.getFullYear();
    // 方向三档：收到（默认）/ 给出 / 全部；三档均先按年份收敛
    const dirKey = this.data.dirKey === 'out' || this.data.dirKey === 'all' ? this.data.dirKey : 'in';
    const inYear = filterItems(all, year, 'all');
    const inAll = filterItems(all, year, 'all', 'in');
    const outAll = filterItems(all, year, 'all', 'out');
    const dirChips = [
      { key: 'in', label: '收到', count: inAll.length },
      { key: 'out', label: '给出', count: outAll.length },
      { key: 'all', label: '全部', count: inYear.length },
    ];
    // 孩子 chips：收到档按收到口径（与旧版一致）；全部档含给出记录（归「不指定」）；给出档不展示
    const chipBase = dirKey === 'all' ? inYear : inAll;
    const childChips = dirKey === 'out' ? [] : gift.groupByChild(chipBase).map(function (c) {
      return { key: c.key, label: c.label, count: c.count };
    });
    let childKey = this.data.childKey;
    const hasKey = childChips.some(function (c) { return String(c.key) === String(childKey); });
    if (!hasKey) childKey = 'all';
    const filtered = dirKey === 'out'
      ? outAll
      : (dirKey === 'all' ? filterItems(all, year, childKey) : filterItems(all, year, childKey, 'in'));
    const chipLabel = childChips.filter(function (c) { return String(c.key) === String(childKey); })[0];
    let summary;
    if (dirKey === 'all') {
      // 全部档：收 / 给各自按口径①分别求和（不给跨方向净额）
      const inSub = filtered.filter(function (g) { return g.direction !== 'out'; });
      const outSub = filtered.filter(function (g) { return g.direction === 'out'; });
      const si = gift.sumOf(inSub, meId, map);
      const so = gift.sumOf(outSub, meId, map);
      const parts = [];
      if (si.count > 0) parts.push({ key: 'in', label: '收到', text: si.totalText, note: si.mixed ? '含家人记录' : (si.missing ? '有记录缺金额' : '') });
      if (so.count > 0) parts.push({ key: 'out', label: '给出', text: so.totalText, note: so.mixed ? '含家人记录' : (so.missing ? '有记录缺金额' : '') });
      summary = {
        head: year + ' 年 · 全部 · ' + (chipLabel && chipLabel.key !== 'all' ? chipLabel.label + ' · ' : '') + filtered.length + ' 笔',
        dual: true,
        parts: parts,
        totalText: '—',
        totalVisible: false,
        note: '',
      };
    } else {
      const sum = gift.sumOf(filtered, meId, map);
      const headParts = [year + ' 年', dirKey === 'out' ? '给出' : '收到'];
      if (dirKey !== 'out' && chipLabel && chipLabel.key !== 'all') headParts.push(chipLabel.label);
      headParts.push(sum.count + ' 笔');
      summary = {
        head: headParts.join(' · '),
        dual: false,
        parts: [],
        totalText: sum.totalText,
        totalVisible: !!sum.totalVisible,
        note: sum.mixed ? '含家人记录' : (sum.missing ? '金额只存本机，有记录缺金额' : ''),
      };
    }
    const rows = filtered.map(function (g) {
      const isMine = String(g.ownerId || '') === String(meId);
      const amountText = gift.amountOf(g, meId, map);
      const isOut = g.direction === 'out';
      return {
        id: g.id,
        dir: isOut ? 'out' : 'in',
        giver: g.giver || '未填',
        initial: (g.giver || '礼').charAt(0),
        showTo: !isOut,
        toLabel: g.belongTo ? (g.belongName || '家人') : '不指定',
        dateText: shortDate(g.giftDate),
        note: g.note || '',
        amountText: amountText,
        amountMuted: !isMine || amountText === '—',
        canEdit: !!g.canEdit,
        ownerTag: isMine ? '' : ('记录人：' + (g.ownerName || '家人') + ' · 仅可查看'),
        giftDate: g.giftDate || '',
      };
    });
    rows.sort(function (a, b) {
      if (a.giftDate !== b.giftDate) return String(b.giftDate).localeCompare(String(a.giftDate));
      return String(b.id).localeCompare(String(a.id));
    });
    this.setData({
      viewState: all.length ? 'ready' : 'empty',
      year: year,
      minYear: years[0],
      maxYear: years[years.length - 1],
      dirKey: dirKey,
      dirChips: dirChips,
      childChips: childChips,
      childKey: childKey,
      summary: summary,
      list: rows,
    });
  },

  changeYear(step) {
    const y = Number(this.data.year) + step;
    if (y < this.data.minYear || y > this.data.maxYear) return;
    this.setData({ year: y, childKey: 'all' });
    this.render();
  },
  prevYear() { this.changeYear(-1); },
  nextYear() { this.changeYear(1); },

  tapChild(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ childKey: key === undefined ? 'all' : String(key) });
    this.render();
  },

  // 方向档切换：收到 / 给出 / 全部；切换后孩子筛选归「全部」
  pickDir(e) {
    const raw = String(e.currentTarget.dataset.key || 'in');
    this.setData({ dirKey: (raw === 'out' || raw === 'all') ? raw : 'in', childKey: 'all' });
    this.render();
  },

  openNew() {
    const chips = this.data.belongChips || [];
    const kid = chips.filter(function (c) { return c.isKid; })[0];
    const dir = this.data.dirKey === 'out' ? 'out' : 'in';
    const useKid = dir === 'in' && !!kid;
    this.setData({
      sheetVisible: true,
      sheetMode: 'new',
      amountHist: [],
      form: {
        id: '', direction: dir,
        belongTo: useKid ? kid.id : '', belongName: useKid ? kid.name : '',
        giver: '', amount: '', giftDate: todayStr(), note: '',
      },
    });
  },

  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const raw = (this._all || []).filter(function (g) { return String(g.id) === String(id); })[0];
    if (!raw) return;
    if (!raw.canEdit) {
      wx.showToast({ title: '家人记录的条目只有记录人能改', icon: 'none' });
      return;
    }
    const amt = gift.getAmount(raw.id);
    // 金额修改记录（仅本机、仅自己可见）：新→旧，最多展示 10 条
    const amountHist = amountHistory.list('g', raw.id).map(function (e) {
      return { text: gift.fmtYuan(e.f) + ' → ' + gift.fmtYuan(e.t), dateText: fmtMD(e.at) };
    });
    this.setData({
      sheetVisible: true,
      sheetMode: 'edit',
      amountHist: amountHist,
      form: {
        id: raw.id,
        direction: raw.direction === 'out' ? 'out' : 'in',
        belongTo: raw.belongTo || '',
        belongName: raw.belongName || '',
        giver: raw.giver || '',
        amount: amt > 0 ? String(amt) : '',
        giftDate: raw.giftDate || todayStr(),
        note: raw.note || '',
      },
    });
  },

  closeSheet() { this.setData({ sheetVisible: false }); },

  onInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ ['form.' + f]: e.detail.value });
  },
  onDate(e) { this.setData({ 'form.giftDate': e.detail.value }); },
  pickChild(e) {
    const ds = e.currentTarget.dataset;
    const id = ds.id === undefined ? '' : String(ds.id);
    this.setData({ 'form.belongTo': id, 'form.belongName': id ? (ds.name || '') : '' });
  },

  // 抽屉内方向切换：切给出清空孩子；切回收到且未选孩子时补选第一个孩子
  pickDirForm(e) {
    const dir = e.currentTarget.dataset.key === 'out' ? 'out' : 'in';
    const patch = { 'form.direction': dir };
    if (dir === 'out') {
      patch['form.belongTo'] = '';
      patch['form.belongName'] = '';
    } else if (!this.data.form.belongTo) {
      const kid = (this.data.belongChips || []).filter(function (c) { return c.isKid; })[0];
      if (kid) { patch['form.belongTo'] = kid.id; patch['form.belongName'] = kid.name; }
    }
    this.setData(patch);
  },

  save() {
    const self = this;
    const f = this.data.form;
    const isOut = f.direction === 'out';
    if (!String(f.giver || '').trim()) { wx.showToast({ title: isOut ? '请填写给谁的' : '请填写谁给的', icon: 'none' }); return; }
    const pa = gift.parseAmount(f.amount);
    if (!pa.ok) { wx.showToast({ title: pa.message, icon: 'none' }); return; }
    if (!f.giftDate) { wx.showToast({ title: '请选择日期', icon: 'none' }); return; }
    const payload = {
      direction: isOut ? 'out' : 'in',
      giver: f.giver, amount: f.amount, giftDate: f.giftDate,
      belongTo: isOut ? '' : f.belongTo, belongName: isOut ? '' : f.belongName, note: f.note,
    };
    const isNew = this.data.sheetMode === 'new';
    const p = isNew
      ? Promise.resolve(gift.createStore().create(payload))
      : Promise.resolve(gift.createStore().update(f.id, payload));
    return p.then(function (res) {
      if (!res || res.error) {
        wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' });
        return;
      }
      // 首次保存成功：一次性轻提示「金额与修改记录仅存本机」（触点①，只出一次）
      let tipped = false;
      try { tipped = !!wx.getStorageSync(AMOUNT_LOCAL_TIP_KEY); } catch (e0) {}
      if (!tipped) {
        try { wx.setStorageSync(AMOUNT_LOCAL_TIP_KEY, 1); } catch (e1) {}
        wx.showToast({ title: '已保存 · 金额与修改记录仅存本机', icon: 'none', duration: 2200 });
      } else {
        wx.showToast({ title: '已保存', icon: 'success' });
      }
      const y = Number(String(f.giftDate || '').slice(0, 4)) || self.data.year;
      // 保存后落到该方向档并回到记录年份，保证刚记的那笔立刻可见
      self.setData({ sheetVisible: false, year: y, dirKey: payload.direction, childKey: 'all' });
      self.load();
    }).catch(function () { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); });
  },

  remove() {
    const self = this;
    const f = this.data.form;
    if (!f.id) return;
    wx.showModal({
      title: '删除这笔记录？',
      content: '条目会移入回收站，30 天内可恢复；这台手机上的金额在彻底删除后才清除。',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(gift.createStore().remove(f.id)).then(function (res) {
          if (!res || res.error) {
            wx.showToast({ title: (res && res.error && res.error.message) || '没删成功，请再试一次', icon: 'none' });
            return;
          }
          wx.showToast({ title: '已删除', icon: 'success' });
          self.setData({ sheetVisible: false });
          self.load();
        }).catch(function () { wx.showToast({ title: '没删成功，请再试一次', icon: 'none' }); });
      },
    });
  },
});

module.exports = { todayStr: todayStr, shortDate: shortDate, filterItems: filterItems, yearRange: yearRange };
