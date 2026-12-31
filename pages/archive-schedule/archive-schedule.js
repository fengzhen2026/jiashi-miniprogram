// 家庭档案 P2-③ · 课程表：按周只读查看孩子的课（一行 = 一节课：孩子 / 学期 / 星期 / 节次 / 课程 / 教室 / 老师 / 时间）。
// 课前提醒可选（默认关）：开了才派生 1 条跟进待办（tasks kind='course'），完成待办后滚动到下一周同一节课；
// 删除课程 → 课程行与派生待办一起移入回收站，30 天内恢复课程会级联恢复被一起删掉的提醒待办。
const store = require('../../utils/store');
const schedule = require('../../utils/schedule-store');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const WEEK_DAYS = [
  { v: 1, label: '周一' }, { v: 2, label: '周二' }, { v: 3, label: '周三' }, { v: 4, label: '周四' },
  { v: 5, label: '周五' }, { v: 6, label: '周六' }, { v: 7, label: '周日' },
];
const LEAD_OPTIONS = [
  { v: 0, label: '当天' },
  { v: 1, label: '提前 1 天' },
  { v: 2, label: '提前 2 天' },
  { v: 3, label: '提前 3 天' },
];
const VIS_TABS = [
  { v: 'family', label: '家人可见' },
  { v: 'only_me', label: '仅自己' },
];

function emptyForm() {
  return {
    id: '', childId: '', childName: '', term: '', weekday: 1, period: 1, subject: '', room: '', teacher: '',
    startTime: '', remindOn: false, remindBefore: 1, visibility: 'family', note: '',
  };
}

/** 按名字找成员 id（手输孩子名时的兜底绑定）；找不到返回 ''（投影层走名字弱匹配） */
function resolveChildId(name, chips) {
  const n = String(name || '').trim();
  if (!n || !Array.isArray(chips)) return '';
  for (let i = 0; i < chips.length; i++) {
    if (chips[i].id && chips[i].name === n) return chips[i].id;
  }
  return '';
}

/** 网格构建（纯函数）：按孩子过滤后的课程 → 节次行 × 7 天单元格；空格子也给占位便于点按新增 */
function buildGrid(courses, maxPeriod) {
  const list = Array.isArray(courses) ? courses : [];
  let max = Number(maxPeriod) || 0;
  list.forEach(function (c) { const p = Number(c.period) || 0; if (p > max) max = p; });
  max = Math.max(4, Math.min(schedule.PERIOD_MAX, max));
  const rows = [];
  for (let p = 1; p <= max; p++) {
    const cells = [];
    for (let w = 1; w <= 7; w++) {
      const hit = list.filter(function (c) { return Number(c.weekday) === w && Number(c.period) === p; })[0];
      cells.push(hit ? {
        wk: w, weekday: w, period: p, has: true, id: hit.id,
        subject: hit.subject || '', room: hit.room || '', mine: !!hit.canEdit,
      } : { wk: w, weekday: w, period: p, has: false, id: '', subject: '', room: '', mine: true });
    }
    rows.push({ period: p, cells: cells });
  }
  return rows;
}

/** 孩子筛选项：按出现顺序去重 */
function childList(courses) {
  const seen = {};
  const out = [];
  (courses || []).forEach(function (c) {
    const name = String(c.childName || '').trim();
    if (!name || seen[name]) return;
    seen[name] = 1;
    out.push({ key: name, label: name });
  });
  return out;
}

function termTextOf(courses) {
  const seen = {};
  const out = [];
  (courses || []).forEach(function (c) {
    const t = String(c.term || '').trim();
    if (!t || seen[t]) return;
    seen[t] = 1;
    out.push(t);
  });
  return out.join(' / ') || '按周查看';
}

function remindTextOf(c) {
  if (!c || c.remindOff || c.remindBefore === null || c.remindBefore === undefined) return '不提醒';
  const n = Number(c.remindBefore) || 0;
  return n > 0 ? ('提前 ' + n + ' 天提醒') : '当天提醒';
}

Page({
  data: {
    viewState: 'loading',
    childChips: [],
    memberChips: [],
    childKey: '',
    termText: '',
    weekDays: WEEK_DAYS,
    periodRows: [],
    countText: '',
    sheetVisible: false,
    sheetMode: 'new',
    form: emptyForm(),
    weekdayTabs: WEEK_DAYS,
    leadOptions: LEAD_OPTIONS,
    visTabs: VIS_TABS,
  },

  onLoad(options) {
    this.loadMembers();
    if (options && options.open === 'add') {
      this.openNew({});
    }
  },

  onShow() { this.load(); },

  load() {
    const self = this;
    if (!this._all) this.setData({ viewState: 'loading' });
    const fam = store.getFamilyContext() || {};
    return Promise.resolve(schedule.listCourses({ familyId: fam.familyId })).then(function (res) {
      if (!res || res.error) {
        if (res && res.error && store.guardError && store.guardError(res.error)) return;
        self._all = null;
        self.setData({ viewState: 'error', periodRows: [], childChips: [] });
        return;
      }
      self._all = res.data || [];
      self.render();
    }).catch(function () {
      self._all = null;
      self.setData({ viewState: 'error', periodRows: [], childChips: [] });
    });
  },

  render() {
    const all = this._all || [];
    const chips = childList(all);
    let childKey = this.data.childKey;
    if (!chips.some(function (c) { return c.key === childKey; })) childKey = chips.length ? chips[0].key : '';
    const mine = all.filter(function (c) { return c.childName === childKey; });
    const rows = buildGrid(mine, 4);
    const remindOn = mine.filter(function (c) { return !c.remindOff && c.remindBefore !== null && c.remindBefore !== undefined; }).length;
    this.setData({
      viewState: all.length ? 'ready' : 'empty',
      childChips: chips,
      childKey: childKey,
      termText: termTextOf(mine),
      periodRows: rows,
      countText: mine.length ? (mine.length + ' 节课' + (remindOn ? ' · ' + remindOn + ' 节有课前提醒' : '')) : '',
    });
  },

  onChip(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.childKey) return;
    this.setData({ childKey: key }, this.render.bind(this));
  },

  openNew(prefill) {
    const p = prefill || {};
    const fam = store.getFamilyContext() || {};
    const f = emptyForm();
    f.childName = p.childName !== undefined ? p.childName : (this.data.childKey || '');
    f.childId = resolveChildId(f.childName, this.data.memberChips);
    f.weekday = Number(p.weekday) || 1;
    f.period = Number(p.period) || 1;
    const mine = (this._all || []).filter(function (c) { return c.childName === f.childName; })[0];
    f.term = mine && mine.term ? mine.term : '';
    f.visibility = fam.familyId ? 'family' : 'only_me';
    this.setData({ sheetVisible: true, sheetMode: 'new', form: f });
  },

  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const row = (this._all || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!row) return;
    if (!row.canEdit) { wx.showToast({ title: '家人共享的记录只有创建者能改', icon: 'none' }); return; }
    const hasRemind = !row.remindOff && row.remindBefore !== null && row.remindBefore !== undefined;
    this.setData({
      sheetVisible: true,
      sheetMode: 'edit',
      form: {
        id: row.id,
        childId: row.childId || resolveChildId(row.childName, this.data.memberChips),
        childName: row.childName || '',
        term: row.term || '',
        weekday: Number(row.weekday) || 1,
        period: Number(row.period) || 1,
        subject: row.subject || '',
        room: row.room || '',
        teacher: row.teacher || '',
        startTime: row.startTime || '',
        remindOn: hasRemind,
        remindBefore: hasRemind ? Number(row.remindBefore) || 0 : 1,
        visibility: row.visibility === 'only_me' ? 'only_me' : 'family',
        note: row.note || '',
      },
    });
  },

  onCellTap(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.id) { this.openEdit(e); return; }
    this.openNew({ childName: this.data.childKey, weekday: Number(ds.weekday) || 1, period: Number(ds.period) || 1 });
  },

  closeSheet() { this.setData({ sheetVisible: false }); },

  onInput(e) {
    const f = e.currentTarget.dataset.field;
    // 手输孩子名覆盖成员绑定：清 childId（保存时若名字仍能精确匹配成员，openNew/下一次保存会重新绑定）
    if (f === 'childName') {
      const patch = { 'form.childName': e.detail.value };
      if (this.data.form.childId) patch['form.childId'] = '';
      this.setData(patch);
      return;
    }
    this.setData({ ['form.' + f]: e.detail.value });
  },
  pickMemberChip(e) {
    this.setData({ 'form.childId': e.currentTarget.dataset.id || '', 'form.childName': e.currentTarget.dataset.name || '' });
  },
  /** 家庭成员 chips（表单归属用，与页签 childChips 无关）；失败静默兜底为空（纯手输） */
  loadMembers() {
    const self = this;
    const fallback = function () { self.setData({ memberChips: [] }); };
    try {
      require('../../utils/cloud-store').listMembers().then(function (list) {
        const arr = Array.isArray(list) ? list : [];
        if (!arr.length) { fallback(); return; }
        self.setData({ memberChips: arr.map(function (m) {
          return { id: m.id || '', name: m.isVirtual ? (m.name + '（待加入）') : m.name };
        }) });
      }, fallback).catch(fallback);
    } catch (e) { fallback(); }
  },
  pickWeekday(e) { this.setData({ 'form.weekday': Number(e.currentTarget.dataset.v) || 1 }); },
  pickLead(e) { this.setData({ 'form.remindBefore': Number(e.currentTarget.dataset.v) || 0 }); },
  pickVisibility(e) { this.setData({ 'form.visibility': e.currentTarget.dataset.v === 'only_me' ? 'only_me' : 'family' }); },
  toggleRemind(e) { this.setData({ 'form.remindOn': !!e.detail.value }); },
  onTime(e) { this.setData({ 'form.startTime': e.detail.value || '' }); },
  clearTime() { this.setData({ 'form.startTime': '' }); },
  stepPeriod(e) {
    const d = Number(e.currentTarget.dataset.d) || 0;
    const cur = schedule.normPeriod(this.data.form.period) || 1;
    const next = Math.min(schedule.PERIOD_MAX, Math.max(schedule.PERIOD_MIN, cur + d));
    this.setData({ 'form.period': next });
  },

  save() {
    const self = this;
    const f = this.data.form;
    if (!String(f.childName || '').trim()) { wx.showToast({ title: '请填写孩子，如：女儿', icon: 'none' }); return; }
    if (!String(f.subject || '').trim()) { wx.showToast({ title: '请填写课程，如：语文', icon: 'none' }); return; }
    const clock = schedule.parseClock(f.startTime);
    if (!clock.ok) { wx.showToast({ title: clock.message, icon: 'none' }); return; }
    const payload = {
      childId: f.childId || '',
      childName: f.childName,
      term: f.term,
      weekday: Number(f.weekday) || 1,
      period: schedule.normPeriod(f.period) || 1,
      subject: f.subject,
      room: f.room,
      teacher: f.teacher,
      startTime: clock.value,
      remindBefore: f.remindOn ? (Number(f.remindBefore) || 0) : null,
      remindOff: !f.remindOn,
      visibility: f.visibility === 'only_me' ? 'only_me' : 'family',
      note: f.note,
    };
    const fam = store.getFamilyContext() || {};
    const isNew = this.data.sheetMode === 'new';
    const p = isNew ? schedule.createCourse(payload) : schedule.updateCourse(f.id, payload);
    return Promise.resolve(p).then(function (res) {
      if (!res || res.error) {
        wx.showToast({ title: (res && res.error && res.error.message) || '没保存成功，请再试一次', icon: 'none' });
        return;
      }
      const saved = res.data;
      return archiveLink.syncCourseTask(taskStore, saved, {
        meId: fam.meId || '', meName: fam.meName || '我', demo: store.isDemoMode(),
      }).then(function (sr) {
        if (sr && sr.error) wx.showToast({ title: '已保存，但课前提醒待办没同步成功', icon: 'none' });
        else if (f.remindOn) wx.showToast({ title: '已保存，上课前会提醒', icon: 'success' });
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
      title: '删除这节课？',
      content: '这节课和关联的课前提醒待办会一起移入回收站，30 天内可恢复。',
      confirmColor: '#b42318',
      success: function (r) {
        if (!r.confirm) return;
        Promise.resolve(schedule.removeCourse(f.id)).then(function (res) {
          if (!res || res.error) { wx.showToast({ title: (res && res.error && res.error.message) || '没删成功，请再试一次', icon: 'none' }); return; }
          return archiveLink.removeDerivedBySource(taskStore, String(f.id), 'course').then(function () {
            wx.showToast({ title: '已移入回收站', icon: 'success' });
            self.setData({ sheetVisible: false });
            self.load();
          });
        }).catch(function () { wx.showToast({ title: '没删成功，请再试一次', icon: 'none' }); });
      },
    });
  },

  _buildGrid: buildGrid,
  _childList: childList,
  _termTextOf: termTextOf,
  _remindTextOf: remindTextOf,
});

module.exports = {
  buildGrid: buildGrid,
  childList: childList,
  termTextOf: termTextOf,
  remindTextOf: remindTextOf,
  WEEK_DAYS: WEEK_DAYS,
  LEAD_OPTIONS: LEAD_OPTIONS,
};
