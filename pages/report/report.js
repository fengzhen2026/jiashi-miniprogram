// 家序 · 家庭周报：按自然周（周一 00:00 — 下周一 00:00）汇总，与家庭页「本周家事」同口径。
// 本周完成以 tasks.done_at（doneAt）为准；旧数据 / 未迁移库 doneAt=0 时回退 updated_at 近似。
const store = require('../../utils/store');
const taskStore = store.createTaskStore();

const STATE_LABEL = { pending: '待接下', active: '进行中', declined: '已婉拒' };

Page({
  data: {
    weekLabel: '', doneCount: 0, unclosedCount: 0, activeCount: 0, memberCount: 0,
    newCount: 0, homeNewCount: 0,
    doneList: [], riskList: [], hasData: false,
  },

  onLoad() { this.load(); },

  // 可传 nowMs 便于测试注入固定时间；返回 Promise 便于测试等待。
  load(nowMs) {
    const self = this;
    const win = weekWindow(nowMs || Date.now());
    // 本周新增家藏：与家庭页摘要同口径（createdAt 落在本周）；家藏不可用时静默计 0，不影响主统计。
    let homeP = Promise.resolve(0);
    try {
      const hs = require('../../utils/home-store').createStore();
      const ctx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      homeP = (hs && typeof hs.list === 'function')
        ? hs.list({ familyId: ctx.familyId }).then(function (r) {
            const items = (r && !r.error && Array.isArray(r.data)) ? r.data : [];
            return items.filter(function (it) {
              const c = it && it.createdAt ? Date.parse(it.createdAt) : 0;
              return c >= win.start && c < win.end;
            }).length;
          }).catch(function () { return 0; })
        : Promise.resolve(0);
    } catch (e) { homeP = Promise.resolve(0); }
    return Promise.all([taskStore.list(), store.listMembers(), homeP]).then((triple) => {
      const result = triple[0];
      if (result.error) {
        // 正式模式未登录时 guardError 会接管跳转；演示模式恒 false，落空态。
        if (!store.guardError(result.error)) self.setData({ hasData: false });
        return;
      }
      const members = triple[1] || [];
      const homeNew = triple[2] || 0;
      const tasks = result.data || [];
      const doneList = [], riskList = [];
      let done = 0, unclosed = 0, active = 0, fresh = 0;
      tasks.forEach(function (t) {
        if (t.viewType === 'done') {
          // 已完成只统计「自然周内完成」的：done_at 为准，旧数据回退 updated_at
          const doneMs = Number(t.doneAt) || Number(t.updatedAt) || 0;
          if (doneMs >= win.start && doneMs < win.end) {
            done++;
            doneList.push({ id: t.id, title: t.title, assignee: t.assignee, doneMs: doneMs, doneText: fmtDate(doneMs) + ' 完成' });
          }
        } else if (t.state === 'pending' || t.state === 'declined') {
          unclosed++;
          riskList.push({ id: t.id, title: t.title, stateLabel: STATE_LABEL[t.state] || t.state });
        } else if (t.state === 'active') {
          active++;
        }
        // 本周新建事务（周一 00:00 起）
        const born = Number(t.createdAt) || 0;
        if (born >= win.start && born < win.end) fresh++;
      });
      // 本周完成按完成时间倒序（最近完成的排前面）
      doneList.sort(function (a, b) { return b.doneMs - a.doneMs; });
      self.setData({
        weekLabel: win.label,
        hasData: tasks.length > 0,
        doneCount: done, unclosedCount: unclosed, activeCount: active,
        newCount: fresh, homeNewCount: homeNew,
        memberCount: members.length,
        doneList: doneList, riskList: riskList,
      });
    });
  },

  share() {
    const self = this;
    if (!this.data.hasData) {
      wx.showToast({ title: '记下第一件事后才有周报', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '分享卡',
      content: '家事回声 · 本周家庭周报\n完成 ' + this.data.doneCount + ' 件 · 待闭环 ' + this.data.unclosedCount +
        ' 件 · 家人 ' + this.data.memberCount + ' 位\n说过的事有人接，重要的人记得住。',
      confirmText: '复制文案',
      success(res) {
        if (res.confirm) {
          wx.setClipboardData({
            data: '家事回声 · 本周家庭周报｜完成 ' + self.data.doneCount + ' 件，待闭环 ' + self.data.unclosedCount + ' 件。说过的事有人接，重要的人记得住。',
          });
        }
      },
    });
  },
});

// 自然周窗口：周一 00:00（本地时间）为起点，到下周一 00:00 结束；label 为「周一 — 周日」。
function weekWindow(nowMs) {
  const now = new Date(nowMs);
  const dow = (now.getDay() + 6) % 7; // 周一 = 0 … 周日 = 6
  const startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
  const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow + 7);
  const sunday = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + 6);
  return {
    start: startDate.getTime(),
    end: endDate.getTime(),
    label: fmt(startDate) + ' — ' + fmt(sunday),
  };
}
function fmt(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
function fmtDate(ms) { return fmt(new Date(ms)); }
