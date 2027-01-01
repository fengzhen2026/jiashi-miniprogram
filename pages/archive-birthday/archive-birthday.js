// 档案 · 重要日子：只读 tasks 投影（kind='birthday'，meta.eventType 区分四类），不回写、不迁移（A-2）。
// 识别只认 kind；旧行 kind 为空但标题含「生日」→ 给「标为重要日子」手动兜底（A-1 / A-7）。
// meta.eventType 缺省（存量）按 birthday 渲染，行为零变化。
const store = require('../../utils/store');
const lunar = require('../../utils/lunar');
const archiveLink = require('../../utils/archive-link');
const taskStore = store.createTaskStore();

const REL_LABEL = {
  self: '自己', spouse: '配偶', child: '孩子', parent: '父母',
  friend: '朋友/闺蜜', colleague: '同事/领导', other: '其他',
};
// 非生日类型的行内小标（生日行沿用 rel 标签，不加 typeTag）；里程碑 key 仍为 other
const TYPE_LABEL = { anniversary: '纪念日', memorial: '忌日', other: '里程碑' };
// 行首图标：忌日专属（🕯️ 带 VS16 保证小色块里彩色渲染），其余类型仍用首字色块
const ROW_ICON = { memorial: archiveLink.EVENT_TAG.memorial.icon };

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 下次日子：不依赖 dueAt 的旧年份 —— 公历取月日滚动到今年/明年；农历按 meta 月日换算公历。
// 里程碑（eventType=other）：一次性节点，取 dueAt 当天固定日期，不滚动到明年；已过仍返回（由列表标注「已过」）。
function nextBirthday(t, now, evType) {
  const meta = t.meta || {};
  if (evType === 'other') {
    const due = Number(t.dueAt) || 0;
    if (!due) return null;
    const d = new Date(due);
    if (isNaN(d.getTime())) return null;
    return {
      ts: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
      fixed: true, year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
    };
  }
  const lunarMonth = Number(meta.lunarMonth) || Number(t.lunarMonth) || 0;
  const lunarDay = Number(meta.lunarDay) || Number(t.lunarDay) || 0;
  const isLunar = (meta.calendarType || t.calendarType) === 'lunar' && lunarMonth > 0 && lunarDay > 0;
  const today = startOfToday();
  const y0 = new Date(now).getFullYear();
  if (isLunar) {
    for (let y = y0; y <= y0 + 2; y++) {
      const conv = lunar.lunar2solar(y, lunarMonth, lunarDay, !!meta.isLeapMonth);
      if (!conv) continue;
      const ts = new Date(conv.cYear, conv.cMonth - 1, conv.cDay, 0, 0, 0).getTime();
      if (ts >= today) return { ts: ts, lunar: true, lunarMonth: lunarMonth, lunarDay: lunarDay };
    }
    return null;
  }
  const base = new Date(Number(t.dueAt) || now);
  if (isNaN(base.getTime())) return null;
  const m = base.getMonth();
  const d = base.getDate();
  let ts = new Date(y0, m, d, 0, 0, 0).getTime();
  if (ts < today) ts = new Date(y0 + 1, m, d, 0, 0, 0).getTime();
  return { ts: ts, lunar: false, month: m + 1, day: d };
}

Page({
  data: {
    viewState: 'loading',
    list: [],
    legacy: [],
  },

  onShow() { this.load(); },

  load() {
    const self = this;
    this.setData({ viewState: 'loading' });
    Promise.resolve(taskStore.list()).then(function (r) {
      const tasks = (r && r.data) || [];
      const now = Date.now();
      const today = startOfToday();
      const rows = [];
      const legacy = [];
      tasks.forEach(function (t) {
        if (!t) return;
        // 已完成 / 已婉拒的往期不显示（周期生日的下一期由引擎另建，不在此重复展示）
        if (t.state === 'done' || t.state === 'declined') return;
        if (!t.kind && /生日/.test(t.title || '')) {
          legacy.push({ id: t.id, title: t.title || '' });
          return;
        }
        if (t.kind !== 'birthday') return;
        const meta = t.meta || {};
        const rel = REL_LABEL[meta.relation || t.relation] || '';
        const evType = archiveLink.eventTypeOf(t);
        const nb = nextBirthday(t, now, evType);
        const typeTag = evType !== 'birthday' && TYPE_LABEL[evType] ? TYPE_LABEL[evType] : '';
        let dateText = '';
        if (nb && nb.fixed) dateText = nb.year + '年' + nb.month + '月' + nb.day + '日';
        else if (nb && nb.lunar) dateText = '每年农历' + nb.lunarMonth + '月' + nb.lunarDay + '日';
        else if (nb) dateText = nb.month + '月' + nb.day + '日';
        // 第 N 周年：纪念日/忌日填了起始年份，按本次发生年份计算（里程碑/生日不显示）
        const annivText = (nb && !nb.fixed)
          ? archiveLink.anniversaryText(evType, meta.sinceYear, new Date(nb.ts).getFullYear())
          : '';
        const days = nb ? Math.round((nb.ts - today) / 86400000) : 0;
        // 未来按临近升序；已过的一次性里程碑沉底（最近过的在前）
        const sortKey = days >= 0 ? days : 100000 - days;
        rows.push({
          id: t.id,
          title: t.title || '',
          initial: (t.title || '生').charAt(0),
          icon: ROW_ICON[evType] || '',
          rel: rel,
          typeTag: typeTag,
          dateText: dateText,
          annivText: annivText,
          days: days,
          sortKey: sortKey,
          whenText: !nb ? '' : (days === 0 ? '今天' : (days === 1 ? '明天' : (days > 1 ? '还有 ' + days + ' 天' : '已过 ' + (-days) + ' 天'))),
          soon: !!nb && days >= 0 && days <= 7,
          past: !!nb && days < 0,
          vis: t.visibility === 'only_me' ? '仅自己' : '家人可见',
        });
      });
      rows.sort(function (a, b) { return a.sortKey - b.sortKey; });
      self.setData({
        viewState: rows.length ? 'ready' : (legacy.length ? 'ready' : 'empty'),
        list: rows,
        legacy: legacy,
      });
    }).catch(function () {
      self.setData({ viewState: 'error', list: [], legacy: [] });
    });
  },

  // 固定入口：带参直达收集页生日弹层（不碰 NLP 草稿）；保存成功自动返回，onShow 刷新
  goAdd() {
    wx.navigateTo({ url: '/pages/collect/collect?open=birthday' });
  },

  openDetail(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    wx.navigateTo({ url: '/pages/detail/detail?id=' + encodeURIComponent(id) });
  },

  // 兜底：旧行手动标为重要日子（一次性写 kind + 空 meta；不回填假数据）
  markBirthday(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    const self = this;
    Promise.resolve(taskStore.update(id, {
      kind: 'birthday',
      meta: { eventType: 'birthday', relation: '', calendarType: 'solar', lunarMonth: 0, lunarDay: 0, isLeapMonth: false, advanceDays: 0 },
    })).then(function (r) {
      if (r && r.error) { wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' }); return; }
      wx.showToast({ title: '已标为重要日子', icon: 'success' });
      self.load();
    }).catch(function () {
      wx.showToast({ title: '没保存成功，请再试一次', icon: 'none' });
    });
  },
});
