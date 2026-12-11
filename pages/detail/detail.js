const store = require('../../utils/store');
const ai = require('../../utils/ai');
const due = require('../../utils/due');
const taskStore = store.createTaskStore();

const VIEW_META = {
  todo: { label: '待我处理', cls: 'tag-blue' },
  wait_other: { label: '等对方', cls: 'tag-amber' },
  follow_up: { label: '需跟进', cls: 'tag-purple' },
  done: { label: '已完成', cls: 'tag-green' },
};
const STATE_LABEL = {
  draft: '草稿', pending: '待接下', active: '进行中', done: '已完成', declined: '已婉拒',
};
const VIS_LABEL = { only_me: '仅自己', core_family: '核心家人', family: '全家可见' };

Page({
  data: {
    task: null, taskId: '',
    members: [], activeMemberId: '', activeMemberName: '',
    meId: '', meName: '',
    liveMode: false, canSwitch: false, isProxy: false, signerName: '', switching: false,
    viewLabel: '', viewClass: '', stateLabel: '', visibilityLabel: '',
    isOverdue: false, logViews: [],
    dueDate: '', dueDateLabel: '', dueTime: '', hasClock: false,
    doneText: '',
    // 页面栈仅一层时（扫码/分享直达），系统导航栏没有返回箭头，
    // 必须先渲染一个显式出口，否则用户无法离开详情页。
    needHomeEntry: false,
  },

  onLoad(options) {
    const live = !store.isDemoMode();
    const ctx = store.getFamilyContext() || {};
    this.setData({
      taskId: options.id || '',
      liveMode: live,
      meId: live ? (ctx.meId || '') : '',
      meName: live ? (ctx.meName || '我') : '',
      // 两种模式都可切换：正式模式切到家人即「代操作」，轨迹强制双重署名。
      canSwitch: true,
      needHomeEntry: !canGoBack(),
    });
  },

  // 以谁的名义执行：决定负责人归属（正式模式可切到家人，即代操作）。
  actingAs() {
    return { id: this.data.activeMemberId, name: this.data.activeMemberName };
  },
  // 兼容旧调用：实际执行身份 = 当前视角。
  actor() { return this.actingAs(); },
  // 真实操作者：正式模式取登录上下文，演示模式即当前视角。
  realActor() {
    if (!store.isDemoMode()) {
      const ctx = store.getFamilyContext() || {};
      return { id: ctx.meId || '', name: ctx.meName || '我' };
    }
    return this.actingAs();
  },
  // 日志署名：真实操作者；若以他人名义执行，追加「（代 X）」，避免冒名。
  signerName() {
    const demo = store.isDemoMode();
    const meId = this.data.meId;
    const meName = this.data.meName || '我';
    const target = this.actingAs();
    const proxy = !demo && !!meId && !!target.id && meId !== target.id;
    if (proxy) return meName + '（代 ' + target.name + '）';
    return demo ? target.name : (meName || target.name);
  },
  // 身份条衍生态：是否代理、署名文案。
  refreshIdentity() {
    const demo = store.isDemoMode();
    const meId = this.data.meId;
    const activeId = this.data.activeMemberId;
    const proxy = !demo && !!meId && !!activeId && meId !== activeId;
    this.setData({ isProxy: proxy, signerName: this.signerName() });
  },

  // 必须在 onShow 拉成员：从「我的」页设完头像返回时页面实例被复用，
  // 只刷任务不刷成员会让头像一直是旧的（姓名首字）。首次 onShow 也会触发，无副作用。
  onShow() { this.refreshMembers(); },

  refreshMembers() {
    const self = this;
    const prevId = this.data.activeMemberId;
    return store.listMembers().then(function (members) {
      const list = members || [];
      const me = list.filter(function (m) { return m.isMe; })[0];
      // 保留当前视角：用户切到家人后从别页返回，不应被重置成「我」。
      const chosen = list.filter(function (m) { return m.id === prevId; })[0];
      const first = chosen || me || list[0] || { id: '', name: '我' };
      self.setData({
        members: list,
        activeMemberId: first.id,
        activeMemberName: first.name,
      }, function () {
        self.refreshIdentity();
        self.loadTask();
      });
    });
  },

  loadTask() {
    const self = this;
    taskStore.list().then(result => {
      const tasks = result.data || [];
      let found = null;
      for (let i = 0; i < tasks.length; i++) {
        if (tasks[i].id === self.data.taskId) { found = tasks[i]; break; }
      }
      if (!found) { self.setData({ task: null }); return; }
      // 视图分组按当前选中身份重算：切视角后「待我处理 / 等对方」应同步变化。
      const vm = VIEW_META[viewTypeFor(found, self.data.activeMemberId)] || VIEW_META.todo;
      const logs = Array.isArray(found.logs) ? found.logs : [];
      // 视图层兜底：相邻且文案相同、间隔 <60s 的日志折叠为一条（清理历史重复数据）
      const deduped = [];
      logs.forEach(function (l) {
        const prev = deduped[deduped.length - 1];
        if (prev && prev.text === l.text && (l.at - prev.at) < 60000) return;
        deduped.push(l);
      });
      const byId = {};
      (self.data.members || []).forEach(function (m) { byId[m.id] = m; });
      const logViews = deduped.map(function (l) {
        const m = l.actorId ? byId[l.actorId] : null;
        return {
          id: l.id || (String(l.at) + '_' + l.text),
          text: l.text,
          timeText: formatTime(l.at),
          avatarUrl: m ? (m.avatarUrl || '') : '',
          initial: m ? String(m.name || '').charAt(0) : '',
          color: m ? (m.color || '#98a2b3') : '#98a2b3',
        };
      }).reverse();
      // 已完成态：取最后一条完成日志时间，供顶部左标签使用，避免与右侧「已完成」重复。
      let doneText = '';
      if (found.state === 'done') {
        let doneAt = found.updatedAt || 0;
        for (let j = logs.length - 1; j >= 0; j--) {
          if (logs[j].type === 'complete') { doneAt = logs[j].at; break; }
        }
        doneText = doneAt ? formatTime(doneAt) : '';
      }
      const taskView = Object.assign({}, found, { dueText: store.dueTextOf(found) });
      self.setData({
        task: taskView,
        viewLabel: vm.label, viewClass: vm.cls,
        stateLabel: STATE_LABEL[found.state] || found.state,
        doneText: doneText,
        visibilityLabel: VIS_LABEL[found.visibility] || '核心家人',
        // 与列表红字口径一致：以当前时刻为准，当天已过时刻也算「已过」
        isOverdue: !!(found.dueAt && found.dueAt < Date.now() && found.state !== 'done'),
        logViews: logViews,
        dueDate: due.toDateStr(found.dueAt),
        dueDateLabel: due.toDateLabel(found.dueAt),
        dueTime: due.toTimeStr(found.dueAt),
        hasClock: due.probeHasClock(taskView.dueText),
      });
    });
  },

  onDueDateChange(e) {
    if (!this.data.task || this.data.task.state === 'done') return;
    const hasClock = !!this.data.hasClock;
    const ts = due.compose(e.detail.value, this.data.dueTime || '09:00', hasClock);
    this._setDue(ts, hasClock);
  },

  onDueTimeChange(e) {
    if (!this.data.task || this.data.task.state === 'done') return;
    const dateStr = this.data.dueDate || due.todayStr();
    const ts = due.compose(dateStr, e.detail.value || '09:00', true);
    this._setDue(ts, true);
  },

  clearDue() {
    const task = this.data.task;
    if (!task || task.state === 'done') return;
    const self = this;
    // 周期事务清除时间会中断「完成时自动排下一次」（见 _completeWithRepeat），
    // 这是静默副作用，必须先说明再执行；普通事务清除可逆，不打断。
    if (task.repeat) {
      wx.showModal({
        title: '清除时间',
        content: '这是周期事务（' + task.repeat + '）。清除时间后，完成时将不再自动排下一次。确认清除？',
        confirmColor: '#b42318',
        success(res) { if (res.confirm) self._setDue(0, false); },
      });
      return;
    }
    this._setDue(0, false);
  },

  _setDue(ts, hasClock) {
    const self = this;
    // 已完成事务属归档态，不允许再改时间；要改须先「重新打开」。
    if (!this.data.task || this.data.task.state === 'done') return;
    const dueText = ai.formatDue(ts, hasClock, '');
    taskStore.update(this.data.taskId, { dueAt: ts, dueText: dueText })
      .then(function () {
        const signer = self.signerName();
        const actorId = self.realActor().id;
        const logText = ts
          ? signer + ' 将时间改为 ' + dueText
          : signer + ' 清除了时间';
        return taskStore.addLog(self.data.taskId, logText, 'due', actorId);
      })
      .then(function () {
        // 清除与修改是两种结果，toast 需区分，避免用户误判操作是否生效。
        wx.showToast({ title: ts ? '时间已更新' : '时间已清除', icon: 'success' });
        self.loadTask();
      });
  },

  switchView(e) {
    const id = e.currentTarget.dataset.id;
    if (id === this.data.activeMemberId) return;
    let name = '';
    this.data.members.forEach(function (m) { if (m.id === id) name = m.name; });
    if (!name) return;
    const self = this;
    this.setData({ activeMemberId: id, activeMemberName: name, switching: true });
    this.refreshIdentity();
    this.loadTask();
    if (this._switchTimer) clearTimeout(this._switchTimer);
    this._switchTimer = setTimeout(function () { self.setData({ switching: false }); }, 240);
  },

  accept() {
    if (this._busy) return;
    const task = this.data.task;
    // 幂等前置校验：只有 pending 才能接下；重复点击直接丢弃，避免轨迹重复写入。
    if (!task || task.state !== 'pending') return;
    const self = this;
    const who = this.actingAs();
    this._busy = true;
    // 乐观更新：立即隐藏「接下」按钮，消除「已写完但视图未刷新」的二次点击窗口。
    this.setData({ 'task.state': 'active' });
    // 负责人绑定到当前视角成员 uid；若为代操作，轨迹署名自动带「（代 X）」。
    this.updateWithLog(
      { state: 'active', assignee: who.name, assigneeId: who.id },
      this.signerName() + ' 接下了这件事',
      'accept'
    ).then(function () {
      self._busy = false;
    }, function () {
      self._busy = false;
      self.loadTask(); // 失败时回滚乐观状态
    });
  },
  decline() {
    const self = this;
    wx.showModal({
      title: '婉拒', content: '婉拒后将回到创建者重新指派，确认吗？',
      confirmColor: '#3157d5',
      success(res) {
        if (res.confirm) self.updateWithLog({ state: 'declined' }, self.signerName() + ' 婉拒了', 'decline');
      },
    });
  },
  transfer() {
    const self = this;
    const names = this.data.members.map(function (m) { return m.name; });
    wx.showActionSheet({
      itemList: names,
      success(res) {
        const name = names[res.tapIndex];
        const signer = self.signerName();
        // 转交同样要绑定目标成员 uid，否则新负责人只是字符串。
        store.findMemberByName(name).then(function (uid) {
          self.updateWithLog(
            { assignee: name, assigneeId: uid || '', state: 'pending' },
            signer + ' 转交给 ' + name,
            'transfer'
          );
        });
      },
      fail() {},
    });
  },
  complete() {
    const self = this;
    wx.showModal({
      title: '完成事务',
      content: '',
      confirmColor: '#137a54',
      editable: true,
      placeholderText: '可不填，例如：已缴清 / 已接到',
      success(res) {
        if (res.confirm) {
          const receipt = (res.content || '').trim() || '已完成';
          self._completeWithRepeat(receipt);
        }
      },
    });
  },

  // 完成事务；若为周期性事务，自动排下一次（force 绕过同标题判重）。
  _completeWithRepeat(receipt) {
    if (this._busy) return;
    const self = this;
    const task = this.data.task;
    const who = this.actingAs();
    const logText = this.signerName() + ' 完成，回执：' + receipt;
    // 无人接就完成时，把负责人补成当前执行身份，避免留下无主的已完成事务。
    const patch = { state: 'done' };
    if (!task.assigneeId) { patch.assignee = who.name; patch.assigneeId = who.id; }
    this._busy = true;
    taskStore.update(this.data.taskId, patch)
      .then(function () { return taskStore.addLog(self.data.taskId, logText, 'complete', self.realActor().id); })
      .then(function () {
        if (!task.repeat || !task.dueAt) return null;
        var next = store.nextDueAt(task.dueAt, task.repeat);
        var guard = 0;
        // 若原截止时间已过去，向后滚动到最近的未来周期，避免生成已过期的下次。
        while (next && next <= Date.now() && guard < 500) {
          next = store.nextDueAt(next, task.repeat);
          guard++;
        }
        if (!next) return null;
        return taskStore.create({
          title: task.title, note: task.note || '', location: task.location || '',
          assignee: task.assignee, assigneeId: task.assigneeId || '',
          visibility: task.visibility, viewType: 'todo',
          state: task.assigneeId && task.assigneeId === who.id ? 'active' : 'pending',
          dueAt: next, dueText: ai.formatDue(next, true, ''),
          repeat: task.repeat, rawText: task.rawText || '', force: true,
        });
      })
      .then(function (result) {
        self._busy = false;
        if (result && result.data && !result.data.conflict) {
          wx.showToast({ title: '已完成，下次已排', icon: 'none' });
        } else {
          wx.showToast({ title: '已更新', icon: 'success' });
        }
        self.loadTask();
      }, function () { self._busy = false; });
  },

  // 重新打开：把归档事务拉回进行中，恢复时间编辑与交接能力。
  // 演示模式按存库 viewType 分组，只改 state 会让事务仍留在「已完成」（首页已完成+1、
  // 详情页却显示进行中）。正式模式 viewerViewType 按 state 重算，回写 view_type='todo' 无副作用；
  // follow_up 是人工标记，必须保留，否则会丢失「需跟进」分类。
  reopen() {
    const self = this;
    if (this._busy) return;
    this._busy = true;
    const patch = { state: 'active' };
    if (this.data.task.viewType !== 'follow_up') patch.viewType = 'todo';
    this.updateWithLog(patch, this.signerName() + ' 重新打开', 'reopen')
      .then(function () { self._busy = false; }, function () { self._busy = false; });
  },

  updateWithLog(patch, logText, type) {
    const self = this;
    const actorId = this.realActor().id;
    return taskStore.update(this.data.taskId, patch).then(function (r) {
      // 更新失败时不再追加日志，避免「状态没变、轨迹却多一条」。
      if (!r || r.error) return r;
      return taskStore.addLog(self.data.taskId, logText, type, actorId);
    }).then(function (r) {
      if (r && r.error) {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' });
      } else {
        wx.showToast({ title: '已更新', icon: 'success' });
      }
      self.loadTask();
      return r;
    });
  },

  // 签名 URL 过期或对象已删时会加载失败：清掉该项头像，回落首字色块，
  // 不把破图留在界面上。下次进页面时 listMembers 会重新签名。
  onMemberAvatarError(e) {
    const idx = e.currentTarget.dataset.idx;
    if (idx === undefined || idx === null) return;
    this.setData({ ['members[' + idx + '].avatarUrl']: '' });
  },

  onLogAvatarError(e) {
    const idx = e.currentTarget.dataset.idx;
    if (idx === undefined || idx === null) return;
    this.setData({ ['logViews[' + idx + '].avatarUrl']: '' });
  },

  removeTask() {
    const self = this;
    wx.showModal({
      title: '删除事务', content: '删除后进入回收站，30 天内可恢复。确认删除？',
      confirmColor: '#b42318',
      success(res) {
        if (!res.confirm) return;
        taskStore.remove(self.data.taskId).then(function (r) {
          if (r.error) { wx.showToast({ title: '删除失败', icon: 'none' }); return; }
          // 页面栈仅一层时 navigateBack 会静默失败，事务已删却停在失效详情页，
          // 必须兜底回今日页（switchTab 可清空非 tab 栈）。
          wx.navigateBack({
            fail: function () { wx.switchTab({ url: '/pages/index/index' }); },
          });
        });
      },
    });
  },

  onUnload() {
    if (this._switchTimer) clearTimeout(this._switchTimer);
  },

  goHome() { wx.switchTab({ url: '/pages/index/index' }); },
});

// 页面栈是否还有上一页。getCurrentPages 在部分运行时（单元测试、分包 worker）
// 不可用，缺失时按「可返回」处理，避免为了兜底反而炸掉主流程。
function canGoBack() {
  try {
    if (typeof getCurrentPages !== 'function') return true;
    return getCurrentPages().length > 1;
  } catch (e) {
    return true;
  }
}

// 按「当前选中身份」重算视图分组：与云端 viewerViewType 同规则，
// 只多一个变量——以谁的视角在看，而不是恒以登录用户。
function viewTypeFor(task, memberId) {
  if (task.state === 'done') return 'done';
  if (task.viewType === 'follow_up') return 'follow_up';
  if (!task.assigneeId) return 'todo';
  return task.assigneeId === memberId ? 'todo' : 'wait_other';
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = function (v) { return v < 10 ? '0' + v : String(v); };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
