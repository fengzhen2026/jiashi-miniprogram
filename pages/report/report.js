const store = require('../../utils/store');
const taskStore = store.createTaskStore();

const STATE_LABEL = { pending: '待接下', active: '进行中', declined: '已婉拒' };

Page({
  data: {
    weekLabel: '', doneCount: 0, unclosedCount: 0, activeCount: 0, memberCount: 0,
    doneList: [], riskList: [], hasData: false,
  },

  onLoad() { this.load(); },

  load() {
    const self = this;
    Promise.all([taskStore.list(), store.listMembers()]).then((pair) => {
      const result = pair[0];
      if (result.error) {
        // 正式模式未登录时 guardError 会接管跳转；演示模式恒 false，落空态。
        if (!store.guardError(result.error)) self.setData({ hasData: false });
        return;
      }
      const members = pair[1] || [];
      const tasks = result.data || [];
      const doneList = [], riskList = [];
      let done = 0, unclosed = 0, active = 0;
      tasks.forEach(function (t) {
        if (t.viewType === 'done') {
          done++;
          doneList.push({ id: t.id, title: t.title, assignee: t.assignee });
        } else if (t.state === 'pending' || t.state === 'declined') {
          unclosed++;
          riskList.push({ id: t.id, title: t.title, stateLabel: STATE_LABEL[t.state] || t.state });
        } else if (t.state === 'active') {
          active++;
        }
      });
      self.setData({
        weekLabel: weekRange(),
        hasData: tasks.length > 0,
        doneCount: done, unclosedCount: unclosed, activeCount: active,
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

function weekRange() {
  const now = new Date();
  const day = 86400000;
  const start = new Date(now.getTime() - 6 * day);
  return fmt(start) + ' — ' + fmt(now);
}
function fmt(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
