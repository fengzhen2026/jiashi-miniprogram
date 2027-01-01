const store = require('../../utils/store');
const ai = require('../../utils/ai');
const due = require('../../utils/due');
const weather = require('../../utils/weather');
const push = require('../../utils/push');
const remind = require('../../utils/remind');
const overdueUtil = require('../../utils/overdue');
const repeatEngine = require('../../utils/repeat');
const amountEngine = require('../../utils/amount');
const taskAmount = require('../../utils/task-amount');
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
const VIS_LABEL = { only_me: '仅自己', core_family: '家人可见', family: '家人可见' };

// 完成回执推荐：只读取事务已有字段，不依赖 ai.js，避免测试桩替换后调用失败。
// 三层匹配：L1 精确短语/模式 → L2 具体动作 → L3 泛化兜底；单组最多贡献 2 项，
// 并对反义方向做拦截（如「取件/退款到账」不再混入「已寄出」），固定输出 3 项。
const RECEIPT_RULES = [
  // ---- L1 · 精确短语 / 模式匹配 ----
  {
    id: 'pickup_person', tier: 1,
    pattern: /接.{0,8}(放学|下班|回家|下课|回来)/,
    words: ['接人', '接到', '接回', '去接', '接孩子', '接送'],
    list: ['已接到', '已接回'],
  },
  {
    id: 'pay', tier: 1,
    pattern: /(交|缴).{0,8}(费|款|保费|学费|物业|房租)/,
    words: ['缴费', '交费', '缴', '付费', '付款', '交钱'],
    list: ['已缴清', '已付款'],
  },
  { id: 'reserve', tier: 1, direction: 'reserve', words: ['预约', '挂号', '订号', '排号', '约好'], list: ['已预约', '已约好'] },
  { id: 'refund', tier: 1, direction: 'refund', words: ['退款', '到账', '退回', '返款', '理赔到'], list: ['已到账', '已收到'] },
  { id: 'fetch', tier: 1, direction: 'fetch', words: ['取回', '领取', '拿回', '去取', '取快递', '取件', '拿快递', '取包裹'], list: ['已取回', '已领到'] },
  {
    id: 'inquire', tier: 1,
    pattern: /(看看|问问|咨询|打听).{0,10}(老师|医生|价格|方案)/,
    words: ['问问', '咨询', '打听'],
    list: ['已问过', '已咨询'],
  },

  // ---- L2 · 具体动作组 ----
  { id: 'cook', tier: 2, words: ['买菜', '买米', '买油', '做饭', '煲汤', '备餐', '订餐'], list: ['已买好', '已做好'] },
  { id: 'medicine', tier: 2, words: ['买药', '取药', '拿药', '吃药', '复诊', '打疫苗', '换药'], list: ['已取药', '已复诊'] },
  { id: 'study', tier: 2, words: ['交作业', '写作业', '签到', '上兴趣班', '上毛笔字课', '交材料'], list: ['已交', '已上完'] },
  { id: 'utility', tier: 2, words: ['水费', '电费', '燃气费', '宽带', '话费', '网费'], list: ['已缴清', '已充值'] },
  { id: 'cert', tier: 2, words: ['办证', '续签', '年检', '换证', '保险', '投保', '报销'], list: ['已办妥', '已续好'] },
  { id: 'ship', tier: 2, direction: 'ship', words: ['寄出', '寄件', '发货', '邮寄', '退货寄回'], list: ['已寄出', '已发货'] },
  { id: 'fix', tier: 2, words: ['维修', '修好', '报修', '修理', '安装', '装好', '换灯泡', '通下水道'], list: ['已修好', '已装好'] },
  { id: 'pet', tier: 2, words: ['喂猫', '喂狗', '遛狗', '铲屎', '浇花', '换水'], list: ['已喂过', '已遛过', '已浇好'] },
  { id: 'repay', tier: 2, words: ['还款', '还钱', '还清'], list: ['已还清'] },
  { id: 'signup', tier: 2, words: ['报名', '提交', '递交', '交材料'], list: ['已报名', '已提交'] },
  { id: 'visit', tier: 2, direction: 'visit', words: ['看诊', '就诊', '体检', '医院', '挂号'], list: ['已就诊', '已体检'] },
  { id: 'reply', tier: 2, words: ['回复', '回话', '答复'], list: ['已回复', '已答复'] },
  { id: 'meeting', tier: 2, words: ['开会', '会议', '参会', '会面', '面谈'], list: ['已开会', '已沟通'] },
  { id: 'trip', tier: 2, words: ['航班', '飞机', '机票', '登机', '出发', '赶车', '车次'], list: ['已出发', '已到达'] },
  { id: 'clean', tier: 2, words: ['打扫', '清洁', '保洁', '洗衣服', '整理房间'], list: ['已打扫', '已收拾'] },

  // ---- L3 · 泛化兜底 ----
  { id: 'buy', tier: 3, words: ['买', '采购', '订购', '下单'], list: ['已买到', '已下单'] },
];
const DEFAULT_RECEIPTS = ['已完成', '已办妥', '已处理'];
// 反义方向拦截：命中方向 A 后，禁止后续组补充方向 B 的候选。
// 例：「取快递 / 等退款到账」不得补「已寄出 / 已发货」；「预约」不得补「已就诊 / 已体检」。
const DIRECTION_BLOCK = {
  fetch: ['ship'],
  refund: ['ship'],
  ship: ['fetch', 'refund'],
  reserve: ['visit'],
};

function ruleMatches(rule, text) {
  if (rule.pattern && rule.pattern.test(text)) return true;
  const words = rule.words || [];
  for (let i = 0; i < words.length; i++) {
    if (text.indexOf(words[i]) !== -1) return true;
  }
  return false;
}

function matchedReceiptRules(text) {
  const hits = [];
  for (let i = 0; i < RECEIPT_RULES.length; i++) {
    if (ruleMatches(RECEIPT_RULES[i], text)) hits.push(RECEIPT_RULES[i]);
  }
  // 按层排序，同层保持声明顺序；以声明序号兜底，避免污染规则常量。
  const ordered = hits.map(function (rule, i) { return { rule: rule, order: i }; });
  ordered.sort(function (a, b) {
    return (a.rule.tier || 2) - (b.rule.tier || 2) || a.order - b.order;
  });
  return ordered.map(function (item) { return item.rule; });
}

function buildReceiptSuggestions(task) {
  const text = task
    ? [task.title, task.note, task.rawText].filter(Boolean).join(' ')
    : '';
  const picked = [];
  if (text) {
    const blocked = {};
    matchedReceiptRules(text).forEach(function (rule) {
      if (picked.length >= 3) return;
      if (rule.direction && blocked[rule.direction]) return;
      let added = 0;
      for (let i = 0; i < rule.list.length && picked.length < 3 && added < 2; i++) {
        const word = rule.list[i];
        if (picked.indexOf(word) === -1) {
          picked.push(word);
          added++;
        }
      }
      if (rule.direction) {
        (DIRECTION_BLOCK[rule.direction] || []).forEach(function (dir) {
          blocked[dir] = true;
        });
      }
    });
  }
  DEFAULT_RECEIPTS.forEach(function (word) {
    if (picked.length < 3 && picked.indexOf(word) === -1) picked.push(word);
  });
  return picked.slice(0, 3);
}

// 任务文本是否命中任一回执规则词：用于把推荐标签区分为「按这件事推荐」（命中）
// 与「常用回执」（全兜底）。纯函数只读 task 字段，与 buildReceiptSuggestions 同源。
function hasReceiptMatch(task) {
  const text = task
    ? [task.title, task.note, task.rawText].filter(Boolean).join(' ')
    : '';
  return matchedReceiptRules(text).length > 0;
}

Page({
  data: {
    task: null, taskId: '',
    // 加载态必须与「确实不存在」区分：初始 task:null 或读取失败都不能直接报「事务不存在」。
    taskLoading: true, taskError: '',
    members: [], activeMemberId: '', activeMemberName: '',
    meId: '', meName: '',
    liveMode: false, canSwitch: false, isProxy: false, signerName: '', switching: false,
    viewLabel: '', viewClass: '', stateLabel: '', visibilityLabel: '',
    isOverdue: false, logViews: [],
    dueDate: '', dueDateLabel: '', dueTime: '', hasClock: false, dueDisplay: '',
    doneText: '',
    // 目的地天气：合并进「地点」行；失败整段不渲染，超 7 天只给一句提醒。
    tripWeather: '', tripHint: '', tripCandidates: [],
    tripChoiceVisible: false, tripEditing: false, tripInput: '',
    // 完成事务回执弹层：自定义弹窗替代原生 showModal，支持推荐 chip、浅色 placeholder、一键清空。
    // keyboardHeight 用于键盘弹起时把弹层推到键盘上方，避免「确定完成」按钮被遮挡。
    completeVisible: false, receiptText: '', receiptSuggestions: [], receiptSuggestLabel: '推荐', keyboardHeight: 0,
    // 周期任务完成后：下期已创建 → 显示「开启下期提醒」入口（绑定下期 taskId）
    nextRemind: null,
    // 删除成功回执：自绘弹层，给出回收站入口；删除后不再立即返回。
    deleteDoneVisible: false,
    // 任务转交：自绘带头像成员抽屉，替代 wx.showActionSheet（纯文本/含自己/最多 6 项）。
    transferVisible: false, transferCandidates: [],
    // 回执提示文案：命中词表时提示「已按这件事预填」，用户一编辑就切回通用提示。
    receiptHint: '写一句回执让家人知道结果，不填记为「已完成」',
    // 页面栈仅一层时（扫码/分享直达），系统导航栏没有返回箭头，
    // 必须先渲染一个显式出口，否则用户无法离开详情页。
    needHomeEntry: false,
    // 删除/「不再需要」权限：仅创建者、负责人或无人负责时开放；演示模式不限制。
    canRemove: false,
  },

  onLoad(options) {
    const live = !store.isDemoMode();
    const ctx = store.getFamilyContext() || {};
    let id = (options && options.id) || '';
    // 与 collect.js 的 encodeURIComponent 配对；非法编码保持原值，不阻断加载。
    try { id = decodeURIComponent(id); } catch (e) {}
    // P2 会话内「完成 / 改期」文字链动作参数，由小程序在登录态下执行。
    this._p2Action = (options && options.action) || '';
    this._p2Due = Number((options && options.due) || 0) || 0;
    this._p2ActionApplied = false;
    this.setData({
      taskId: id,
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
  // 同时重算日期展示：页面跨天停留后「今天/明天/周几」需按新 now 刷新，避免陈旧。
  onShow() {
    // 成员与事务并行加载：成员加载慢/失败不得阻塞事务展示，
    // 否则初始 task:null 会长期被渲染成「事务不存在」。
    this.refreshMembers();
    this.loadTask();
    this._applyDueDisplay();
  },

  // 由当前 task 的 dueAt 重算展示串（相对词 + 周几 + 绝对日期），供模板 :49/:59 使用。
  // 单独抽出以便 onShow 时在数据未变的情况下也能刷新（cross-day 保鲜）。
  _applyDueDisplay() {
    const t = this.data.task;
    if (!t || !t.dueAt) {
      if (this.data.dueDisplay) this.setData({ dueDisplay: '' });
      return;
    }
    const d = due.toDueDisplay(
      t.dueAt, Date.now(), t.state, due.probeHasClock(store.dueTextOf(t))
    );
    // 详情页空间足：显示「rel · week 日期(时间)」全量信息；无 rel/week 时退回纯日期。
    const display = d.combo ? (d.combo + ' ' + d.date) : d.date;
    if (display !== this.data.dueDisplay) this.setData({ dueDisplay: display });
  },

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
        // 成员到位后只重算视图分组，不重复拉取事务。
        if (self.data.task) self._recomputeView(self.data.task);
      });
    }).catch(function () {
      // 成员加载失败不阻断事务展示，loadTask 已在 onShow 中并行发起。
    });
  },

  loadTask() {
    const self = this;
    const id = String(self.data.taskId || '');
    if (!id || id === 'undefined') {
      self.setData({ task: null, taskLoading: false, taskError: '',
        tripWeather: '', tripHint: '', tripCandidates: [] });
      return;
    }
    taskStore.list().then(result => {
      // 读取失败必须走独立错误态，不能吞成「事务不存在」。
      if (result && result.error) {
        if (typeof store.guardError === 'function' && store.guardError(result.error)) return;
        self.setData({ taskLoading: false, taskError: '加载失败，请重试' });
        return;
      }
      const tasks = (result && result.data) || [];
      let found = null;
      for (let i = 0; i < tasks.length; i++) {
        // id 类型归一：云端数字 / 本地字符串 / 路由参数统一按字符串比对。
        if (String(tasks[i].id) === id) { found = tasks[i]; break; }
      }
      if (!found) {
        self.setData({ task: null, taskLoading: false, taskError: '',
          tripWeather: '', tripHint: '', tripCandidates: [] });
        return;
      }
      const taskView = Object.assign({}, found, { id: id, dueText: store.dueTextOf(found) });
      self._recomputeView(found);
      self.setData({ task: taskView, taskLoading: false, taskError: '' });
      // setData 后 this.data.task 已更新，据此重算展示串（单一出口，与 onShow 共用）。
      self._applyDueDisplay();
      self._loadTripWeather(taskView);
      self._applyP2Action();
    }).catch(function (err) {
      if (err && typeof store.guardError === 'function' && store.guardError(err)) return;
      self.setData({ taskLoading: false, taskError: '加载失败，请重试' });
    });
  },

  // P2 会话内完成/改期闭环：详情页加载成功后执行一次，走小程序登录态保证 RLS 合规。
  _applyP2Action() {
    const action = this._p2Action;
    if (!action || this._p2ActionApplied) return;
    if (action !== 'complete' && action !== 'reschedule') return;
    this._p2ActionApplied = true;
    if (action === 'complete') {
      // 统一走完成回执弹层（跟进页「完成」快捷入口与 P2 文字链同口径），用户确认后再落库。
      this.complete();
    } else if (this._p2Due) {
      this._setDue(this._p2Due, true);
    } else {
      wx.showToast({ title: '请在详情页选择新时间', icon: 'none' });
    }
  },

  // 按当前选中身份重算视图分组与日志展示：loadTask 加载后、refreshMembers 成员到位后共用。
  _recomputeView(found) {
    const vm = VIEW_META[viewTypeFor(found, this.data.activeMemberId)] || VIEW_META.todo;
    const logs = Array.isArray(found.logs) ? found.logs : [];
    // 视图层兜底：相邻且文案相同、间隔 <60s 的日志折叠为一条（清理历史重复数据）
    const deduped = [];
    logs.forEach(function (l) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.text === l.text && (l.at - prev.at) < 60000) return;
      deduped.push(l);
    });
    const byId = {};
    (this.data.members || []).forEach(function (m) { byId[m.id] = m; });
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
    // 已完成态：优先取 done_at 列（完成时间）；旧数据 / 未迁移库回退完成日志与 updated_at。
    let doneText = '';
    if (found.state === 'done') {
      let doneAt = Number(found.doneAt) || 0;
      if (!doneAt) {
        doneAt = found.updatedAt || 0;
        for (let j = logs.length - 1; j >= 0; j--) {
          if (logs[j].type === 'complete') { doneAt = logs[j].at; break; }
        }
      }
      doneText = doneAt ? formatTime(doneAt) : '';
    }
    // 重要日子补充信息：忌日专属图标 + 纪念日/忌日「第 N 周年」（起始年有效且发生年 ≥ 起始年+1）
    const evMeta = found.meta || {};
    const evType = found.kind === 'birthday' ? ((evMeta.eventType === 'anniversary' || evMeta.eventType === 'memorial' || evMeta.eventType === 'other') ? evMeta.eventType : 'birthday') : '';
    let annivText = '';
    if ((evType === 'anniversary' || evType === 'memorial') && found.dueAt) {
      annivText = require('../../utils/archive-link').anniversaryText(evType, evMeta.sinceYear, new Date(Number(found.dueAt)).getFullYear());
    }
    const eventIcon = evType === 'memorial' ? require('../../utils/archive-link').EVENT_TAG.memorial.icon : '';
    this.setData({
      viewLabel: vm.label, viewClass: vm.cls,
      annivText: annivText,
      eventIcon: eventIcon,
      stateLabel: STATE_LABEL[found.state] || found.state,
      doneText: doneText,
      visibilityLabel: VIS_LABEL[found.visibility] || '仅自己',
      // 与列表红字口径一致：统一逾期判定，已完成/已婉拒/已软删均不算逾期
      isOverdue: overdueUtil.isOverdue(found, Date.now()),
      canRemove: canRemoveTask(found, this.data.meId, store.isDemoMode()),
      assigneeVirtual: !!found.assigneeId && (
        (typeof store.isVirtualOwnerId === 'function' && store.isVirtualOwnerId(found.assigneeId)) ||
        !!(byId[found.assigneeId] && byId[found.assigneeId].isVirtual)
      ),
      logViews: logViews,
      dueDate: due.toDateStr(found.dueAt),
      dueDateLabel: due.toDateLabel(found.dueAt),
      dueTime: due.toTimeStr(found.dueAt),
      hasClock: due.probeHasClock(store.dueTextOf(found)),
    });
  },

  // 目的地天气：只在行程任务且有明确出行日时查；任何失败都整段隐藏，不影响详情其他内容。
  _loadTripWeather(task) {
    const self = this;
    const clear = function (extra) {
      self.setData(Object.assign({ tripWeather: '', tripHint: '', tripCandidates: [] }, extra || {}));
    };
    if (!task || task.state === 'done' || task.tripWeatherOff) { clear(); return; }

    // 旧数据只读回填：从原话重新解析，只取 from/to/tripDate，不回写数据库。
    let trip = task.trip && typeof task.trip === 'object' && task.trip.to ? task.trip : null;
    let tripDate = task.tripDate || 0;
    let parsed = null;
    if (!trip || !tripDate) {
      // parseText 的 ctx.now 约定为 Date（parseTime 内部调用 getTime），不是时间戳。
      parsed = ai.parseText(task.rawText || task.title, { now: new Date() });
      if (parsed.isTrip && parsed.trip && parsed.trip.to && parsed.tripDate) {
        trip = parsed.trip;
        tripDate = parsed.tripDate;
      }
    }
    if (!trip || !tripDate) {
      // 存储层不落 isTrip；以本次只读解析结果为准，避免旧行程没有提示。
      const isTrip = !!(parsed && parsed.isTrip) || !!task.isTrip;
      const unconfirmed = !!(parsed && (parsed.needsConfirm || []).some(function (x) {
        return x.indexOf('出行日待确认') === 0;
      }));
      const hint = !isTrip ? ''
        : (unconfirmed ? '出行日待确认，暂不提示天气' : '出发前 7 天再提醒天气');
      clear({ tripHint: hint });
      return;
    }

    const ctx = store.getFamilyContext() || {};
    weather.getTripWeather(trip.to, tripDate, {
      toId: trip.toId || '',
      toAdm1: trip.toAdm1 || '',
      familyId: ctx.familyId || 'demo',
      now: Date.now(),
    }).then(function (res) {
      // 页面可能在请求期间已切换任务，避免旧结果串到新页面。
      if (!self.data.task || self.data.task.id !== task.id) return;
      if (res.reason === 'ok' && res.text) {
        clear({ tripWeather: trip.to + ' ' + weather.dateLabelMd(tripDate) + ' ' + res.text });
      } else if (res.reason === 'far') {
        clear({ tripHint: '出发前 7 天再提醒天气' });
      } else if (res.reason === 'need_choice') {
        clear({ tripHint: '目的地有多个城市，点此选择', tripCandidates: res.candidates || [] });
      } else {
        clear(); // 解析失败 / 接口失败：整行天气段隐藏
      }
    });
  },

  // 纠错入口：候选选择 / 手动重选目的地 / 关闭这条天气提醒。
  onTripHint() {
    this.setData({ tripChoiceVisible: true, tripEditing: false });
  },
  closeTripChoice() { this.setData({ tripChoiceVisible: false }); },
  onPickTripCity(e) {
    const self = this;
    const trip = Object.assign({}, this.data.task.trip || {});
    trip.toId = e.currentTarget.dataset.id || '';
    trip.toAdm1 = e.currentTarget.dataset.adm || '';
    trip.to = e.currentTarget.dataset.name || trip.to;
    taskStore.update(this.data.taskId, { trip: trip }).then(function (r) {
      if (r.error) return;
      self.setData({
        tripChoiceVisible: false,
        task: Object.assign({}, self.data.task, { trip: trip }),
      });
      self._loadTripWeather(self.data.task);
    });
  },
  onEditTripCity() {
    this.setData({
      tripChoiceVisible: false, tripEditing: true,
      tripInput: (this.data.task.trip && this.data.task.trip.to) || '',
    });
  },
  onTripInput(e) { this.setData({ tripInput: e.detail.value }); },
  cancelTripEdit() { this.setData({ tripEditing: false }); },
  onTripConfirm() {
    const self = this;
    const city = String(this.data.tripInput || '').trim();
    if (!city) { this.setData({ tripEditing: false }); return; }
    const trip = Object.assign({ from: '', to: '', kind: '航班', toId: '', toAdm1: '' }, this.data.task.trip || {});
    trip.to = weather.stripCitySuffix(city);
    trip.toId = '';
    trip.toAdm1 = '';
    // 纠错重新启用天气：必须同时清掉 jsonb 内的开关，否则下次刷新仍是关闭态。
    trip.weatherOff = false;
    taskStore.update(this.data.taskId, { trip: trip, tripWeatherOff: false }).then(function (r) {
      if (r.error) return;
      self.setData({
        tripEditing: false,
        task: Object.assign({}, self.data.task, { trip: trip, tripWeatherOff: false }),
      });
      self._loadTripWeather(self.data.task);
    });
  },
  onDisableTripWeather() {
    const self = this;
    const trip = Object.assign({}, this.data.task.trip || {});
    trip.weatherOff = true;
    taskStore.update(this.data.taskId, { trip: trip, tripWeatherOff: true }).then(function (r) {
      if (r.error) return;
      self.setData({
        tripChoiceVisible: false,
        tripWeather: '', tripHint: '', tripCandidates: [],
        task: Object.assign({}, self.data.task, { trip: trip, tripWeatherOff: true }),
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
        content: '这是周期事务（' + task.repeat + '）。清除时间后将同时暂停重复（不再自动排下一次、日历不再投影）。确认清除？',
        confirmColor: '#b42318',
        success(res) { if (res.confirm) self._setDue(0, false, { clearRepeat: true }); },
      });
      return;
    }
    this._setDue(0, false);
  },

  _setDue(ts, hasClock, opts) {
    const self = this;
    // 已完成事务属归档态，不允许再改时间；要改须先「重新打开」。
    if (!this.data.task || this.data.task.state === 'done') return;
    const clearRepeat = !!(opts && opts.clearRepeat) && !ts;
    const dueText = ai.formatDue(ts, hasClock, '');
    const patch = { dueAt: ts, dueText: dueText };
    // 清除时间并暂停重复：同步清掉重复词/规则/幂等键，避免角标与日历投影残留
    if (clearRepeat) { patch.repeat = ''; patch.repeatRule = ''; patch.periodKey = ''; }
    taskStore.update(this.data.taskId, patch)
      .then(function () {
        const signer = self.signerName();
        const actorId = self.realActor().id;
        const logText = ts
          ? signer + ' 将时间改为 ' + dueText
          : (clearRepeat ? signer + ' 清除了时间并暂停重复' : signer + ' 清除了时间');
        return taskStore.addLog(self.data.taskId, logText, 'due', actorId);
      })
      .then(function () {
        // P0：改期后重建提醒计划。syncPlan 幂等键为 taskId#levelIndex，已 sent 的级别会 skip，
        // 不先取消旧计划则改期后的新 pushAt 不生效；先等取消完成再 upsert（cancelled 会更新回 pending）。
        var latest = Object.assign({}, self.data.task, { dueAt: ts });
        if (ts) {
          Promise.resolve(push.cancelTask(self.data.taskId)).then(function () {
            return push.getOpenid();
          }).then(function (oid) {
            if (!oid) {
              // 无 openid 缓存时无法建计划：非阻断提示，不静默丢提醒。
              setTimeout(function () {
                wx.showToast({ title: '时间已更新，提醒待登录后恢复', icon: 'none' });
              }, 400);
              return null;
            }
            return push.syncPlans(require('../../utils/subscribe').buildPlans(latest, remind, {
              now: Date.now(), openid: oid
            }));
          }).catch(function () {});
        } else {
          push.cancelTask(self.data.taskId);
        }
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
    // 幂等前置校验：只有 pending（待接下）或 declined（已婉拒恢复）能接下；重复点击直接丢弃。
    if (!task || (task.state !== 'pending' && task.state !== 'declined')) return;
    const self = this;
    const who = this.actingAs();
    const fromDeclined = task.state === 'declined';
    this._busy = true;
    // P1：接下任务时请求订阅授权（tap 同步栈），同意后同步该任务的提醒计划。
    push.requestAuth().then(function (agreed) {
      if (agreed) return push.syncTaskPlans(Object.assign({}, task, { state: 'active' }), remind);
      return null;
    }).catch(function () {});
    // 乐观更新：立即隐藏「接下」按钮，消除「已写完但视图未刷新」的二次点击窗口。
    this.setData({ 'task.state': 'active' });
    // 负责人绑定到当前视角成员 uid；若为代操作，轨迹署名自动带「（代 X）」。
    const patch = { state: 'active', assignee: who.name, assigneeId: who.id };
    // 婉拒恢复：演示模式按存库 viewType 分组，补回 todo 才回到进行中（follow_up 人工标记保留）。
    if (fromDeclined && task.viewType !== 'follow_up') patch.viewType = 'todo';
    this.updateWithLog(
      patch,
      this.signerName() + (fromDeclined ? ' 重新接下' : ' 接下了这件事'),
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
  // 打开自绘成员抽屉：当前负责人与自己灰显不可点，其余成员均可直接点选转交。
  // 不用 wx.showActionSheet：纯文本无头像、无法排除自己，且 itemList 最多 6 项。
  transfer() {
    const task = this.data.task || {};
    const activeId = this.data.activeMemberId || '';
    const ownerId = task.assigneeId || '';
    const ownerName = task.assignee || '';
    const candidates = (this.data.members || []).map(function (m) {
      const isOwner = ownerId ? m.id === ownerId : (!!ownerName && m.name === ownerName);
      const isSelf = !!activeId && m.id === activeId;
      return {
        id: m.id, name: m.name, nameFirst: m.nameFirst || (m.name || '家').charAt(0), role: m.role || '', color: m.color || '', avatarUrl: m.avatarUrl || '',
        isVirtual: !!m.isVirtual,
        disabled: isOwner || isSelf,
        tag: isOwner ? '当前负责' : (isSelf ? '自己' : (m.isVirtual ? '待加入' : '')),
      };
    });
    let available = 0;
    for (let i = 0; i < candidates.length; i++) if (!candidates[i].disabled) available++;
    if (!available) {
      wx.showToast({ title: '暂无其他家人可转交', icon: 'none' });
      return;
    }
    this.setData({ transferCandidates: candidates, transferVisible: true });
  },
  closeTransfer() { this.setData({ transferVisible: false }); },
  onTransferAvatarError(e) {
    const idx = e.currentTarget.dataset.idx;
    if (idx === undefined || idx === null) return;
    this.setData({ ['transferCandidates[' + idx + '].avatarUrl']: '' });
  },
  onTransferPick(e) {
    if (this._busy) return;
    const id = e.currentTarget.dataset.id;
    const list = this.data.transferCandidates || [];
    let target = null;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) { target = list[i]; break; }
    if (!target || target.disabled) return;
    this.setData({ transferVisible: false });
    // 直接绑定目标成员 uid，避免按姓名反查在重名/改名时失配；
    // 同步写 viewType，保证本地模式（不按 assigneeId 重算）与云端 viewerViewType 同口径。
    const vt = this.data.task && this.data.task.viewType === 'follow_up' ? 'follow_up' : 'wait_other';
    this.updateWithLog(
      { assignee: target.name, assigneeId: target.id, state: 'pending', viewType: vt },
      this.signerName() + ' 转交给 ' + target.name,
      'transfer'
    );
  },
  // 打开完成回执弹层：每次都重置输入与选中态，避免上次回执残留串到本次。
  complete() {
    if (this._busy || this.data.completeVisible) return;
    const task = this.data.task;
    const suggestions = buildReceiptSuggestions(task);
    // 命中任务词才预填第一专项词；未命中留空，不替用户猜兜底词。
    // 预填是「建议」而非代决定：提示文案明确告知，用户可直接改或点 chip 覆盖。
    const matched = hasReceiptMatch(task);
    // 本机金额：有记录时预填回执（金额只存本机，不随日志上云）
    const amt = taskAmount.resolveAmount(task);
    let receiptText = matched ? (suggestions[0] || '') : '';
    if (amt > 0) {
      const amtText = '已付 ' + amountEngine.formatAmount(amt);
      receiptText = receiptText ? (receiptText + '，' + amtText) : amtText;
    }
    this.setData({
      completeVisible: true,
      receiptText: receiptText,
      receiptHint: amt > 0
        ? '已按本机金额预填：金额只存本机，家人看到的回执是「已完成」'
        : (matched
          ? '已按这件事预填一句回执，可直接修改'
          : '写一句回执让家人知道结果，不填记为「已完成」'),
      receiptSuggestions: suggestions,
      // 命中任务词才称「按这件事推荐」，否则是通用兜底，避免误导。
      receiptSuggestLabel: matched ? '按这件事推荐' : '常用回执',
      keyboardHeight: 0,
    });
  },

  // 关闭弹层，清空回执与推荐态、键盘偏移。取消与确认共用，保证下次打开是干净的。
  closeComplete() {
    this.setData({ completeVisible: false, receiptText: '', receiptSuggestions: [], receiptSuggestLabel: '推荐', receiptHint: '写一句回执让家人知道结果，不填记为「已完成」', keyboardHeight: 0 });
  },

  // 键盘高度变化：input 关闭了 adjust-position，需手动把弹层上移键盘高度。
  // 键盘收起（height=0）时归零，弹层回到居中。
  onKeyboardHeightChange(e) {
    if (!this.data.completeVisible) return;
    const height = (e.detail && e.detail.height) || 0;
    this.setData({ keyboardHeight: height });
  },

  cancelComplete() { this.closeComplete(); },

  // 弹层内阻止触摸穿透的空处理器，供 wxml catchtouchmove 绑定。
  noop() {},

  onReceiptInput(e) {
    this.setData({ receiptText: (e.detail && e.detail.value) || '', receiptHint: '写一句回执让家人知道结果，不填记为「已完成」' });
  },

  // chip 是填入而非直接提交：填入后仍可手动修改，不做互斥选中态，降低状态复杂度。
  pickReceipt(e) {
    const text = e.currentTarget.dataset.text;
    if (!text) return;
    this.setData({ receiptText: text, receiptHint: '写一句回执让家人知道结果，不填记为「已完成」' });
  },

  clearReceipt() {
    if (!this.data.receiptText) return;
    this.setData({ receiptText: '', receiptHint: '写一句回执让家人知道结果，不填记为「已完成」' });
  },

  // 确认完成：先加锁并关闭弹层，再走原有的落库/日志/周期排期逻辑。
  // 原生 modal 点一次即消失自带防重，自定义弹层需显式防重复点击。
  confirmComplete() {
    if (this._busy || !this.data.completeVisible) return;
    const receipt = (this.data.receiptText || '').trim() || '已完成';
    // P1：完成后取消该任务的云端提醒计划（云不可用时静默）
    push.cancelTask(this.data.taskId);
    this.closeComplete();
    this._completeWithRepeat(receipt);
  },

  // 完成事务；若为周期性事务，自动排下一次（force 绕过同标题判重）。
  _completeWithRepeat(receipt) {
    if (this._busy) return;
    const self = this;
    const task = this.data.task;
    const who = this.actingAs();
    // 金额脱敏：回执含金额时不写入云端日志（金额只存本机），日志退化为「已完成」
    const displayReceipt = amountEngine.hasAmount(receipt) ? '已完成' : receipt;
    const logText = this.signerName() + ' 完成，回执：' + displayReceipt;
    // 无人接就完成时，把负责人补成当前执行身份，避免留下无主的已完成事务。
    const patch = { state: 'done' };
    if (!task.assigneeId) { patch.assignee = who.name; patch.assigneeId = who.id; }
    this._busy = true;
    taskStore.update(this.data.taskId, patch)
      .then(function () {
        // 家庭档案 P2-②：完成账单派生待办 → 推进下一期日期并生成下一期提醒
        if (task.kind === 'bill') {
          try {
            require('../../utils/archive-link').onBillTaskDone(task, { taskStore: taskStore, meId: who.id, meName: who.name });
          } catch (e) {}
        }
        // 家庭档案 P2-③：完成课程提醒待办 → 滚动到下一周同一节课
        if (task.kind === 'course') {
          try {
            require('../../utils/archive-link').onCourseTaskDone(task, { taskStore: taskStore, meId: who.id, meName: who.name });
          } catch (e) {}
        }
        // 本期金额记入本机（回执里手写的金额优先，否则沿用任务金额）；同时刷新系列模板
        const rec = amountEngine.extractAmount(receipt);
        const amt = rec.amount > 0 ? rec.amount : taskAmount.resolveAmount(task);
        const sid = task.seriesId || task.id;
        if (amt > 0) {
          taskAmount.setAmount(task.id, amt, sid);
          taskAmount.setSeriesAmount(sid, amt);
        }
        return taskStore.addLog(self.data.taskId, logText, 'complete', self.realActor().id);
      })
      .then(function () {
        // 一次性里程碑（重要日子 · 里程碑 eventType=other）：完成即结束，不再排下一次
        if (require('../../utils/archive-link').isOneTimeEvent(task)) return null;
        if (!task.dueAt) return null;
        // 统一规则引擎：锚点日固定，31 号 / 季度 31 号不漂移；旧数据无 repeatRule 时按 dueAt 懒推断。
        var repeatRule = repeatEngine.parseRepeatRule(task.repeatRule || task.repeat_rule || task.repeat, task.dueAt);
        if (!repeatRule) return null;
        var lunarExtra = task.calendarType === 'lunar' && task.lunarMonth
          ? { lunarMonth: task.lunarMonth, lunarDay: task.lunarDay, isLeapMonth: task.isLeapMonth } : null;
        var next = store.nextDueAt(task.dueAt, task.repeat, repeatRule, lunarExtra);
        var guard = 0;
        // 若原截止时间已过去，向后滚动到最近的未来周期，避免生成已过期的下次。
        while (next && next <= Date.now() && guard < 500) {
          next = store.nextDueAt(next, task.repeat, repeatRule, lunarExtra);
          guard++;
        }
        if (!next) return null;
        var seriesId = task.seriesId || task.id || '';
        // 下期继承上期提醒规则：状态重置为待触发（完成会把上期置 cancelled，原样带过去下期不会提醒）
        var nextRemind = undefined;
        if (task.remind && Array.isArray(task.remind.rules)) {
          nextRemind = Object.assign({}, task.remind, {
            states: task.remind.rules.map(function () { return 'pending'; }),
            status: 'active',
          });
        }
        return taskStore.create({
          title: task.title, note: amountEngine.stripAmount(task.note || ''), location: task.location || '',
          assignee: task.assignee, assigneeId: task.assigneeId || '',
          visibility: task.visibility, viewType: 'todo',
          state: task.assigneeId && task.assigneeId === who.id ? 'active' : 'pending',
          dueAt: next, dueText: ai.formatDue(next, true, ''),
          repeat: repeatRule.text || task.repeat, rawText: task.rawText || '', force: true,
          // 家庭档案 P0：下期继承生日识别键与元数据（否则完成一次后档案生日列表丢条目、农历退化成公历）
          kind: task.kind || '', meta: (task.meta && typeof task.meta === 'object') ? task.meta : {},
          repeatRule: JSON.stringify(repeatRule), seriesId: seriesId,
          periodKey: repeatEngine.buildPeriodKey(seriesId, repeatRule, next),
          remind: nextRemind,
        });
      })
      .then(function (result) {
        self._busy = false;
        var nextTask = null;
        if (result && result.data) {
          if (result.data.id) nextTask = result.data;
          else if (result.data.conflict && result.data.existing && result.data.existing.id) nextTask = result.data.existing;
        }
        if (nextTask) {
          self._nextTask = nextTask;
          // 下期继承本期金额（只写本机；本期未存金额时回执不预填）
          const amt = taskAmount.resolveAmount(task);
          if (amt > 0 && result.data.id) taskAmount.setAmount(nextTask.id, amt, task.seriesId || task.id);
          // 续订入口后移：下期已创建有了 id，才显示「开启下期提醒」（不在回执内放按钮）
          self.setData({ nextRemind: { taskId: nextTask.id, dueText: nextTask.dueText || '', on: false } });
        } else {
          self._nextTask = null;
          self.setData({ nextRemind: null });
        }
        if (require('../../utils/archive-link').isOneTimeEvent(task)) {
          wx.showToast({ title: '已完成', icon: 'success' });
        } else if (result && result.data && !result.data.conflict) {
          wx.showToast({ title: '已完成，下次已排', icon: 'none' });
        } else {
          wx.showToast({ title: '已更新', icon: 'success' });
        }
        self.loadTask();
      }, function () { self._busy = false; });
  },

  // 开启下期提醒：必须在 tap 同步栈内触发订阅授权，成功后用下期 taskId 生成并同步计划
  enableNextRemind() {
    const next = this.data.nextRemind;
    const task = this._nextTask;
    if (!next || !next.taskId || !task) return;
    const self = this;
    push.requestAuth().then(function (ok) {
      if (!ok) {
        wx.showToast({ title: '未授权，下期仍会创建但不会推送', icon: 'none' });
        return;
      }
      return push.syncTaskPlans(task, remind).then(function (r) {
        const on = !!(r && r.ok);
        self.setData({ 'nextRemind.on': on });
        wx.showToast({ title: on ? '已开启下期提醒' : '已授权，登录后生效', icon: on ? 'success' : 'none' });
      });
    }).catch(function () {});
  },

  // 重新打开：把归档事务拉回进行中，恢复时间编辑与交接能力。
  // 演示模式按存库 viewType 分组，只改 state 会让事务仍留在「已完成」（首页已完成+1、
  // 详情页却显示进行中）。正式模式 viewerViewType 按 state 重算，回写 view_type='todo' 无副作用；
  // follow_up 是人工标记，必须保留，否则会丢失「需跟进」分类。
  reopen() {
    const self = this;
    if (this._busy) return;
    this._busy = true;
    // P1：重新打开时恢复提醒（tap 授权 + 重新同步计划）
    var taskSnap = this.data.task;
    push.requestAuth().then(function (agreed) {
      if (agreed) return push.syncTaskPlans(Object.assign({}, taskSnap, { state: 'active' }), remind);
      return null;
    }).catch(function () {});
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

  // 删除权限：仅创建者、负责人或尚无人负责（待接下）可删除；其余成员改为「婉拒」留痕，避免单方清掉对方欠账。
  removeTask() {
    const self = this;
    const task = this.data.task;
    // 即时计算而非读缓存：页面可能从列表/通知直达，或测试直接注入 task 未走 loadTask。
    if (task && !canRemoveTask(task, this.data.meId, store.isDemoMode())) {
      wx.showModal({
        title: '由负责人或创建者处理',
        content: '这条事务不是由你负责。你可以「婉拒」并留痕，是否删除由负责人或创建者决定。',
        confirmText: '婉拒并留痕', cancelText: '先不动',
        confirmColor: '#3157d5',
        success(res) {
          if (res.confirm) {
            self.updateWithLog({ state: 'declined' }, self.signerName() + ' 婉拒了', 'decline');
          }
        },
      });
      return;
    }
    const isRepeat = !!(task && task.repeat);
    wx.showModal({
      title: isRepeat ? '删除周期事务' : '删除事务',
      content: isRepeat
        ? '这是周期事务（' + task.repeat + '）。删除后不再自动排下一次，可在「我的 → 回收站」30 天内找回。确认删除？'
        : '删除后可在「我的 → 回收站」找回，30 天内可恢复。确认删除？',
      confirmColor: '#b42318',
      success(res) {
        if (!res.confirm) return;
        // P1：删除任务时取消其云端提醒计划
        push.cancelTask(self.data.taskId);
        taskStore.remove(self.data.taskId).then(function (r) {
          if (r.error) {
            // 展示真实失败原因（如未登录 / 未加入家庭 / 已被删除），不再吞成固定文案。
            wx.showModal({ title: '删除失败', content: r.error.message || '请稍后重试', showCancel: false, confirmText: '知道了' });
            return;
          }
          // 家庭档案 P1：删派生待办 = 关提醒（源条目标记 remind_off，之后改期不自动重开）
          try { require('../../utils/archive-link').onDerivedTaskRemoved(task); } catch (e) {}
          // 软删除成功：弹回执层告知回收站入口，用户自行选择去回收站或返回。
          self.setData({ deleteDoneVisible: true });
        }).catch(function (e) {
          wx.showModal({ title: '删除失败', content: (e && e.message) || '请稍后重试', showCancel: false, confirmText: '知道了' });
        });
      },
    });
  },

  onUnload() {
    if (this._switchTimer) clearTimeout(this._switchTimer);
  },

  goHome() { wx.switchTab({ url: '/pages/index/index' }); },

  // 到期待办的关联查看入口：直达家记并定位来源记录（无 sourceId 不跳）
  goArchiveRecord() {
    const t = this.data.task;
    const sid = t && t.sourceId;
    if (sid === undefined || sid === null || sid === '') return;
    wx.navigateTo({ url: '/pages/jiacang/jiacang?focus=' + encodeURIComponent(String(sid)) });
  },

  // 删除回执：去回收站用 redirectTo 替换当前详情页，避免返回时落到已删事务的失效页。
  goRecycleFromDelete() {
    this.setData({ deleteDoneVisible: false });
    wx.redirectTo({
      url: '/pages/recycle/recycle',
      fail: function () { wx.switchTab({ url: '/pages/mine/mine' }); },
    });
  },
  backAfterDelete() {
    this.setData({ deleteDoneVisible: false });
    // 页面栈仅一层时 navigateBack 静默失败，兜底回今日页。
    wx.navigateBack({
      fail: function () { wx.switchTab({ url: '/pages/index/index' }); },
    });
  },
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

// 删除权限：创建者、负责人、或尚无人负责（待接下）可删除；演示模式与缺登录上下文时不限制。
function canRemoveTask(task, meId, demo) {
  if (!task) return false;
  if (demo) return true;
  if (!meId) return true;
  if (task.isCreator) return true;
  if (task.ownerId && task.ownerId === meId) return true;
  if (task.assigneeId && task.assigneeId === meId) return true;
  if (!task.assigneeId) return true;
  return false;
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
  // 事务轨迹时间补周几：近 7 天显示（窗口 [-7,+14] 内置于函数，日志为过去故实际 ≤7 天），
  // 跨周用「上周X」限定，便于「周几做的」回看。更早只留数字日期，避免久远记录堆砌信息。
  const week = due.toWeekScopedLabel(ts, Date.now());
  return (d.getMonth() + 1) + '/' + d.getDate() + (week ? ' ' + week : '')
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
