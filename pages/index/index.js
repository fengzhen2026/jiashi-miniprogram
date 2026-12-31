const store = require('../../utils/store');
const due = require('../../utils/due');
const calendar = require('../../utils/calendar');
const solar = require('../../utils/solar');
const lunar = require('../../utils/lunar');
const weather = require('../../utils/weather');
const config = require('../../utils/config');
const taskAvatar = require('../../utils/task-avatar');
const recommend = require('../../utils/recommend');
// 轮换游标按模式 + 家庭隔离，避免演示↔正式切换或换家庭时串味
const HINT_KEY_PREFIX = 'jiashi_hint_cursor_';
const homeStore = require('../../utils/home-store');
const fkeys = require('../../utils/family-keys');
const remind = require('../../utils/remind');
const quota = require('../../utils/quota');
const overdueUtil = require('../../utils/overdue');
const giftTipUtil = require('../../utils/gift-tip');
const taskStore = store.createTaskStore();

const VIEW_META = {
  todo: { label: '待我处理', cls: 'tag-blue' },
  wait_other: { label: '等对方', cls: 'tag-amber' },
  follow_up: { label: '需跟进', cls: 'tag-purple' },
  done: { label: '已完成', cls: 'tag-green' },
};

// 日历圆点颜色：沿用四态色，与首页图例一致，不新增颜色体系。
const DOT_COLOR = { todo: '#3157d5', wait_other: '#9a6700', follow_up: '#6941c6', done: '#137a54' };
// 即将到期列表同日排序权重：待我处理 > 需跟进 > 等对方（与今日视图状态优先级一致）
const UPCOMING_RANK = { todo: 0, follow_up: 1, wait_other: 2, done: 3 };
const CAL_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
// 重复里「每学期」不投影（学期起止不固定，近似会算错），只在原始日期显示一次。

// 空态可点话术：只带入录入框，不落库、不含任何演示人设。
const STARTERS = [
  '明天下午3点开会',
  '周六去取快递',
  '下周一提醒交房租',
];

Page({
  data: {
    greeting: '你好',
    meName: '我',
    heroTitle: '你好',
    // 头部日期胶囊：日期+星期常驻；附加位按 农历节日 > 节气 > 农历初一/十五 > 天气 取其一
    dateLine: '',
    festLabel: '',
    termLabel: '',
    lunarLabel: '',
    chipText: '',
    chipMain: '',
    chipTip: '',
    hasCity: false,
    cityArr: [],
    weatherText: '',
    viewState: 'loading',
    recent: [],
    hasAnyTask: false,
    olderOverdueCount: 0,
    dupPicker: null,
    todoCount: 0, waitCount: 0, followCount: 0, doneCount: 0,
    unclosedCount: 0, unclosedTaskCount: 0, memberCount: 0,
    demoMode: false,
    quotaBanner: null,
    giftTip: null,
    exitConfirm: false,
    exitMineCount: 0,
    showGuide: false,
    starters: STARTERS,
    collectHint: recommend.NEUTRAL_POOL[0],
    // ---- 日历模式（P1-a 月视图只读）----
    viewMode: 'today',        // today | calendar
    calWeekdays: CAL_WEEKDAYS,
    calTitle: '',             // '2026年12月'
    calCells: [],             // 网格单元：{ empty, day, isToday, dots:[color], timeText, lunarText, moreCount }
    upcomingList: [],         // 即将到期行：{ id, title, dueTs, dayLabel, viewType, remindLabel }
    upcomingTotal: 0,
    upcomingMore: 0,          // 超出前 5 条的剩余数
    calYear: 0,
    calMonth: 0,              // 1-12
    calHasAny: false,         // 当月是否有任何事务，用于空提示
    daySheetOpen: false,      // 某天清单弹层
    daySheetTitle: '',        // '12月13日 · 周日'
    daySheetList: [],         // [{id,title,assignee,avatarColor,avatarInitial,avatarUrl,timeText,viewLabel,viewClass,repeatTag}]
  },

  onLoad() {
    // 头像加载失败记录按页实例保存，onShow 重拉数据时仍保留，避免过期签名 URL 反复裂图。
    this._failedAvatars = {};
    // 日历初始定位到当月。
    const now = new Date();
    this.setData({ calYear: now.getFullYear(), calMonth: now.getMonth() + 1 });
    this.refreshChrome();
    this.loadCity();
    this.loadWeather();
    this.loadAll();
  },

  onShow() {
    // 从其他 tab 返回或跨天回到前台：日期、节气、逾期判定基准全部失效，必须整页重算。
    // 原生 tabBar 无法被遮罩覆盖，用户可能切走再回来：确认层状态必须复位，避免残留。
    if (this.data.exitConfirm) this.setData({ exitConfirm: false });
    // 每次进入/返回首页必换一句推荐；游标在 onShow 入口直接递增，不受 loadAll 成败与防抖影响。
    this._advanceHintCursor();
    if (this.data.viewState === 'ready') this._refreshCollectHint();
    this.refreshChrome();
    if (this.data.viewState !== 'loading') this.loadAll();
    this.loadWeather();
    this.loadHomeCount();
    // 额度快照本地扫描（B 类状态数值）：纯本机计算，不依赖云端，也不上报金额
    this.refreshQuotaBanner();
  },

  // 首页本地阈值/过期扫描：低余额优先，快照过期只提示更新（不报低余额）
  refreshQuotaBanner() {
    // 同屏只 1 条：压岁钱提示条在时让位（压岁钱条关闭/消失后会重新出现）
    if (this.data.giftTip) { this.setData({ quotaBanner: null }); return; }
    let banner = null;
    try {
      const scan = quota.scan(Date.now());
      if (scan && scan.first) {
        const first = scan.first;
        banner = {
          itemId: first.itemId,
          status: first.status,
          title: first.status === 'low' ? '额度提醒' : '额度快照待更新',
          count: scan.alerts.length + ' 项',
          sub: first.message + (scan.extra > 0 ? ' · 另有 ' + scan.extra + ' 项' : ''),
        };
      }
    } catch (e) {}
    this.setData({ quotaBanner: banner });
  },

  goQuotaBanner() {
    const b = this.data.quotaBanner;
    const suffix = b && b.itemId ? ('?quotaEdit=' + encodeURIComponent(b.itemId)) : '';
    wx.navigateTo({ url: '/pages/jiacang/jiacang' + suffix });
  },

  goGiftTip() {
    wx.navigateTo({ url: '/pages/archive-gift/archive-gift?open=add' });
  },

  closeGiftTip() {
    try { giftTipUtil.markClosed(Date.now(), !!store.isDemoMode()); } catch (e) {}
    this.setData({ giftTip: null });
    this.refreshQuotaBanner();
  },

  _hintKey() {
    const isDemo = !!store.isDemoMode();
    const famCtx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
    return HINT_KEY_PREFIX + (isDemo ? 'demo' : 'live') + '_' + (famCtx.familyId || 'none');
  },

  _advanceHintCursor() {
    try {
      const key = this._hintKey();
      const cursor = (parseInt(wx.getStorageSync(key), 10) || 0) + 1;
      wx.setStorageSync(key, cursor);
      return cursor;
    } catch (e) { return 1; }
  },

  // 用最近一次成功加载的成员/任务缓存即时刷新「试试」话术，loadAll 失败时也不回退旧句。
  _refreshCollectHint() {
    const ctx = this._hintCtx || { members: [], tasks: [], isDemo: !!store.isDemoMode() };
    const key = this._hintKey();
    let cursor = 0;
    let recentHints = [];
    try {
      cursor = parseInt(wx.getStorageSync(key), 10) || 0;
      const storedRecent = wx.getStorageSync(key + '_recent');
      if (Array.isArray(storedRecent)) recentHints = storedRecent;
    } catch (e) {}
    const excludeTitles = (ctx.tasks || []).filter(function (t) {
      return t && t.state !== 'done' && t.title;
    }).slice(0, 20).map(function (t) { return t.title; });
    const hint = recommend.pickHint({
      members: ctx.members, tasks: ctx.tasks, isDemo: ctx.isDemo, cursor: cursor,
      prev: this.data.collectHint, recent: recentHints, excludeTitles: excludeTitles,
    });
    recentHints = [hint].concat(recentHints.filter(function (h) { return h !== hint; })).slice(0, 3);
    try { wx.setStorageSync(key + '_recent', recentHints); } catch (e) {}
    this.setData({ collectHint: hint });
  },

  // 头部文案：日期行 + 农历节日 / 节气 / 农历初一十五（全部本地计算，无网络依赖）
  refreshChrome() {
    const now = new Date();
    const ts = now.getTime();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    this.setData({
      dateLine: due.toDateLine(ts),
      festLabel: lunar.festivalOf(lunar.solar2lunar(y, m, d)),
      termLabel: solar.termOfDay(ts),
      lunarLabel: lunar.dayLabel(y, m, d, !!config.LUNAR_ALWAYS),
    });
    this.renderChip();
  },

  loadCity() {
    const city = store.getCity();
    this.setData({
      hasCity: !!city,
      cityArr: city ? [city.province || city.city, city.city, city.district || ''] : [],
    });
    this.renderChip();
  },

  // 胶囊文案：日期 ｜ 节日 ＞ 节气 ＞ 天气 ＞ 农历初一/十五 ＞ 未设置城市提示
  // 只取一个附加位：三段拼接在 375pt 上会截断成断尾，反而不可读。
  // 天气优先于初一/十五：天气是每日高频信息，初一/十五每月仅两天，让位。
  // 天气缺失（未设城市 / 请求失败）时农历仍兜底占位，不留空。
  renderChip() {
    const parts = [this.data.dateLine];
    const addon = this.data.festLabel || this.data.termLabel
      || this.data.weatherText || this.data.lunarLabel;
    let tip = '';
    if (addon) {
      // 天气可能带行动提示（「带伞」），拆出来单独上色，其余附加位 tip 恒为空
      const sp = weather.splitWeather(addon);
      if (sp.main) parts.push(sp.main);
      tip = sp.tip;
    } else if (!this.data.hasCity) {
      parts.push('设置城市');
    }
    const main = parts.filter(Boolean).join(' · ');
    this.setData({
      chipMain: main,
      chipTip: tip,
      // chipText 保留完整文案，供既有测试与纯文本场景使用
      chipText: main + (tip ? ' · ' + tip : ''),
    });
  },

  loadWeather() {
    const city = store.getCity();
    // 演示态同样显示天气：天气是外部客观事实，不属于「示例数据」，
    // 若在演示态吞掉，用户选完城市看不到任何变化，会误判功能失效。
    if (!city) {
      this.setData({ weatherText: '' });
      this.renderChip();
      return;
    }
    weather.getWeather(city.city).then((text) => {
      this.setData({ weatherText: text || '' });
      this.renderChip();
    });
  },

  onCityChange(e) {
    const arr = (e.detail && e.detail.value) || [];
    if (!arr[1]) return;
    const city = { province: arr[0] || '', city: arr[1], district: arr[2] || '' };
    store.setCity(city);
    // 换城市必须清旧缓存，否则最长 30 分钟内仍显示上一个城市的天气
    weather.clearCache(weather.shortName(city.city));
    this.setData({ hasCity: true, cityArr: arr, weatherText: '' });
    this.renderChip();
    this.loadWeather();
    wx.showToast({ title: '已记录所在城市', icon: 'none' });
  },

  onPullDownRefresh() {
    this.loadAll();
    wx.stopPullDownRefresh();
  },

  // 页面销毁时清掉 loading 兜底定时器，避免销毁后 setData 告警。
  onUnload() {
    if (this._guardTimer) {
      clearTimeout(this._guardTimer);
      this._guardTimer = null;
    }
  },

  loadAll() {
    this.setData({
      viewState: 'loading',
      demoMode: store.isDemoMode(),
      showGuide: store.guideState() === 'pending',
    });
    const hour = new Date().getHours();
    let greeting = '你好';
    if (hour < 11) greeting = '早上好';
    else if (hour < 14) greeting = '中午好';
    else if (hour < 18) greeting = '下午好';
    else greeting = '晚上好';

    Promise.all([store.listMembers(), taskStore.list()]).then((pair) => {
      const members = pair[0] || [];
      const result = pair[1];
      const me = members.filter(function (m) { return m.isMe; })[0];
      if (result.error) {
        // guardError 为 true 时内部已 reLaunch 到登录页，此时保持 loading 最平滑；
        // 但若跳转未生效（路径异常、页面栈异常），页面会被永久卡在骨架屏，
        // 因此加 1.5s 兜底，转成可点「重新加载」的错误态。
        if (store.guardError(result.error)) {
          const self = this;
          this._guardTimer = setTimeout(function () {
            self._guardTimer = null;
            if (self.data && self.data.viewState === 'loading') self.setData({ viewState: 'error' });
          }, 1500);
        } else {
          this.setData({ viewState: 'error' });
        }
        return;
      }
      const tasks = result.data || [];
      const self = this;
      // 暂存全量任务与成员，供月视图构建与当天清单复用（避免再查库）。
      self._allTasks = tasks;
      self._members = members;
      let todo = 0, wait = 0, follow = 0, done = 0, unclosed = 0;
      const nowTs = Date.now();
      // 逾期收口：近 7 天欠账 + 今天及以后进入首页；更早旧账折叠到清单页，不占主屏。
      const olderOverdueCount = overdueUtil.splitOverdue(tasks, nowTs).olderCount;
      const recentGroups = overdueUtil.aggregateRecent(tasks, nowTs, 5);
      const recent = recentGroups.map(function (g) {
        const t = g.task;
        const meta = VIEW_META[t.viewType] || VIEW_META.todo;
        const dueText = store.dueTextOf(t);
        const av = taskAvatar.of(members, t, self._failedAvatars);
        return {
          id: t.id, ids: g.ids, dupCount: g.dupCount,
          title: t.title, assignee: t.assignee || '未指定',
          demo: !!t.demo,
          avatarUrl: av ? av.avatarUrl : '',
          avatarColor: av ? av.color : '',
          avatarInitial: av ? av.initial : '',
          avatarKey: av ? av.key : '',
          viewLabel: meta.label, viewClass: meta.cls,
          dueText: dueText, location: t.location || '',
          // 相对词 + 周几组合（如「明天 · 周三」），与右侧绝对日期 dueText 配合展示。
          relLabel: due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText)).combo,
          overdue: g.overdue,
        };
      });
      tasks.forEach(function (t) {
        if (t.viewType === 'todo') todo++;
        else if (t.viewType === 'wait_other') wait++;
        else if (t.viewType === 'follow_up') follow++;
        else if (t.viewType === 'done') done++;
        if (t.state === 'pending') unclosed++;
      });
      // 到期提示条（P0 端内，按 dueAt 口径）：逾期未办 / 今日待办计数。
      // 独立于四卡统计字段，避免改动 goScoped/_test_scope_counts 的既有契约。
      // countDueSummary 保留既有 now 口径；首页横幅改用自然日口径，与清单 groupByDue 严格对齐：
      // 「今天已过时刻」归「今日」而非「逾期」，保证横幅数字 = 清单「已过期」+「今天」组数。
      const dueSum = remind.countDueSummary(tasks, nowTs);
      const dayStart = new Date(nowTs);
      dayStart.setHours(0, 0, 0, 0);
      const startTs = dayStart.getTime();
      const endTs = startTs + 86400000;
      const overdueTasks = tasks.filter(function (t) {
        return overdueUtil.isActive(t) && t.dueAt > 0 && t.dueAt < startTs;
      });
      const bannerOverdue = overdueTasks.length;
      let bannerToday = 0;
      tasks.forEach(function (t) {
        if (!overdueUtil.isActive(t) || !t.dueAt || t.dueAt <= 0) return;
        if (t.dueAt >= startTs && t.dueAt < endTs) bannerToday++;
      });
      // 口径分层：仅对自然日已过期项做近 7 天 / 更早收起，与清单「已过期」桶同源。
      const dueSplit = overdueUtil.splitOverdue(overdueTasks, nowTs);
      let dueBanner = null;
      if (bannerOverdue > 0 || bannerToday > 0) {
        const parts = [];
        if (bannerOverdue > 0) {
          parts.push('逾期 ' + bannerOverdue + ' 项' + (dueSplit.olderCount > 0 ? '（近 7 天 ' + dueSplit.recent.length + ' · 更早 ' + dueSplit.olderCount + '）' : ''));
        }
        if (bannerToday > 0) parts.push('今日 ' + bannerToday + ' 项');
        // 两行结构化字段供 WXML 渲染：与两张入口卡同构（标题 + 计数胶囊 + 范围说明）；text 保留原口径兼容既有测试。
        const subParts = [];
        if (bannerOverdue > 0) {
          if (dueSplit.olderCount > 0) {
            subParts.push('近 7 天 ' + dueSplit.recent.length + ' 条 · 更早 ' + dueSplit.olderCount + ' 条');
          } else {
            subParts.push('近 7 天内到期，点此处理');
          }
        }
        if (bannerToday > 0) subParts.push('今日 ' + bannerToday + ' 条');
        dueBanner = {
          overdue: bannerOverdue, today: bannerToday,
          recent: dueSplit.recent.length, older: dueSplit.olderCount,
          earliest: dueSum.earliest, text: parts.join(' · '),
          title: bannerOverdue > 0 ? '逾期提醒' : '今日提醒',
          count: (bannerOverdue > 0 ? bannerOverdue : bannerToday) + ' 条',
          sub: subParts.join(' · '),
        };
      }
      const meName = me ? me.name : '';
      const isDemo = !!store.isDemoMode();
      // 压岁钱时机提示条（P2-①）：小年 / 春节 / 元宵三个窗口各 1 次、全年 ≤3 次；
      // 逾期/到期 banner 优先（让位不记 shown）；出条即记 shown；演示模式不出。
      let giftTip = null;
      try {
        const gd = giftTipUtil.decide({ nowTs: nowTs, isDemo: isDemo, higherPriority: !!dueBanner });
        if (gd.show) {
          giftTip = { key: gd.key, label: gd.label, title: gd.title, sub: gd.sub };
          giftTipUtil.markShown(gd.key, nowTs, isDemo);
        }
      } catch (e) {}
      const famCtx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      const hintKey = HINT_KEY_PREFIX + (isDemo ? 'demo' : 'live') + '_' + (famCtx.familyId || 'none');
      let cursor = 0;
      let recentHints = [];
      // 游标已在 onShow 入口递增，此处只读，避免冷启动连调或快速返回时漏换。
      self._hintCtx = { members: members, tasks: tasks, isDemo: isDemo };
      try {
        cursor = parseInt(wx.getStorageSync(hintKey), 10) || 0;
        const storedRecent = wx.getStorageSync(hintKey + '_recent');
        if (Array.isArray(storedRecent)) recentHints = storedRecent;
      } catch (e) {}
      // 首页空态话术、收集卡与创建页共用同一推荐引擎与游标，保持两页一致。
      const starters = recommend.buildRecommendations({
        members: members, tasks: tasks, isDemo: isDemo, count: 3, cursor: cursor,
      });
      const excludeTitles = (tasks || []).filter(function (t) {
        return t && t.state !== 'done' && t.title;
      }).slice(0, 20).map(function (t) { return t.title; });
      const collectHint = recommend.pickHint({
        members: members, tasks: tasks, isDemo: isDemo, cursor: cursor,
        prev: self.data.collectHint, recent: recentHints, excludeTitles: excludeTitles,
      });
      recentHints = [collectHint].concat(recentHints.filter(function (h) { return h !== collectHint; })).slice(0, 3);
      try { wx.setStorageSync(hintKey + '_recent', recentHints); } catch (e) {}
      self.setData({
        viewState: 'ready', greeting: greeting,
        // 正式模式无任何成员时不回退到「妈妈」等演示人设；
        // 无名可用时只显示问候语，避免出现「下午好，我」这种中文不通的拼接。
        meName: meName || '我',
        heroTitle: meName ? greeting + '，' + meName : greeting,
        recent: recent,
        hasAnyTask: tasks.length > 0,
        olderOverdueCount: olderOverdueCount,
        starters: starters,
        collectHint: collectHint,
        todoCount: todo, waitCount: wait, followCount: follow, doneCount: done,
        unclosedCount: unclosed, memberCount: members.length,
        // 首页「进行中」= todo + wait_other + follow_up，与清单页 scope=unclosed 同口径。
        unclosedTaskCount: todo + wait + follow,
        dueBanner: dueBanner,
        giftTip: giftTip,
        // 压岁钱条与额度条同屏只 1 条
        quotaBanner: giftTip ? null : self.data.quotaBanner,
      });
      // 若当前处于日历模式，数据刷新后同步重建当月网格。
      if (self.data.viewMode === 'calendar') self.buildCalendar(self.data.calYear, self.data.calMonth);
    });
  },

  // 空态话术：仅带入录入页输入框，不写任何数据。
  useStarter(e) {
    const text = e.currentTarget.dataset.text || '';
    wx.navigateTo({ url: '/pages/collect/collect?text=' + encodeURIComponent(text) });
  },

  // ================= 日历模式（P1-a 月视图只读） =================
  // 切换 今日 / 日历：不改数据层，仅切换呈现。
  switchView(e) {
    const mode = (e.currentTarget.dataset.mode === 'calendar') ? 'calendar' : 'today';
    if (mode === this.data.viewMode) return;
    if (mode === 'calendar') {
      // 首次进入按当前 calYear/calMonth 构建；数据可能尚未就绪，buildCalendar 内部会兜底。
      this.buildCalendar(this.data.calYear, this.data.calMonth);
      this.setData({ viewMode: 'calendar' });
    } else {
      this.setData({ viewMode: 'today', daySheetOpen: false });
    }
  },

  // 计算某年某月，某事务命中哪些「日」（1..N）。
  // 委托 utils/calendar.taskDaysInMonth（与即将到期列表共用同一投影口径，避免两份逻辑漂移）。
  // 规则：有 repeat 走 calendar.expandRepeat 投影；无 repeat 仅在 dueAt 当天出现。
  // 每学期：expandRepeat 返回空（不投影），保留原始 dueAt 当天一次。
  _taskDaysInMonth(t, year, month) {
    const birthdayExtra = t.calendarType === 'lunar' && t.lunarMonth
      ? { calendarType: 'lunar', lunarMonth: t.lunarMonth, lunarDay: t.lunarDay, isLeapMonth: t.isLeapMonth }
      : null;
    return calendar.taskDaysInMonth(t.dueAt, t.repeat, year, month, birthdayExtra);
  },

  // 构建月视图网格。
  buildCalendar(year, month) {
    if (!year || !month) return;
    const tasks = this._allTasks || [];
    const members = this._members || [];
    const now = new Date();
    const isCurMonth = (now.getFullYear() === year && now.getMonth() + 1 === month);
    const todayD = now.getDate();

    // 按日聚合：day -> { dots:[color], timeText, items:[taskView] }
    const buckets = {};
    let hasAny = false;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const days = this._taskDaysInMonth(t, year, month);
      if (!days.length) continue;
      const meta = VIEW_META[t.viewType] || VIEW_META.todo;
      const color = DOT_COLOR[t.viewType] || DOT_COLOR.todo;
      const dueText = store.dueTextOf(t);
      const hasClock = due.probeHasClock(dueText);
      const timeText = hasClock ? due.toTimeStr(t.dueAt) : '';
      const av = taskAvatar.of(members, t, this._failedAvatars);
      const view = {
        id: t.id, title: t.title, assignee: t.assignee || '未指定',
        avatarUrl: av ? av.avatarUrl : '', avatarColor: av ? av.color : '',
        avatarInitial: av ? av.initial : '', avatarKey: av ? av.key : '',
        viewLabel: meta.label, viewClass: meta.cls,
        timeText: timeText, location: t.location || '',
        repeatTag: t.repeat || '', hasClock: hasClock,
      };
      for (let k = 0; k < days.length; k++) {
        const day = days[k];
        if (!buckets[day]) buckets[day] = { dots: [], timeText: '', items: [] };
        buckets[day].items.push(view);
        buckets[day].dots.push(color);
        // 保留当天最早的具体时刻
        if (timeText && (!buckets[day].timeText || timeText < buckets[day].timeText)) {
          buckets[day].timeText = timeText;
        }
        hasAny = true;
      }
    }

    const meta = calendar.monthGridMeta(year, month);
    const cells = [];
    for (let i = 0; i < meta.leading; i++) cells.push({ empty: true, key: 'e' + i });
    for (let d = 1; d <= meta.total; d++) {
      const b = buckets[d];
      // 圆点按状态色去重：同一天同类事务只显示一个点（视觉干净，避免同色重复）。
      const dots = b ? b.dots.filter(function (c, i, arr) { return arr.indexOf(c) === i; }) : [];
      const isToday = isCurMonth && d === todayD;
      let lunarText = '';
      try {
        const ts = new Date(year, month - 1, d).getTime();
        lunarText = solar.termOfDay(ts) || lunar.dayLabel(year, month, d, false) || '';
      } catch (err) { lunarText = ''; }
      cells.push({
        key: 'd' + d, empty: false, day: d, isToday: isToday,
        dots: dots, moreCount: 0,
        timeText: b ? b.timeText : '', lunarText: lunarText,
        count: b ? b.items.length : 0,
      });
    }

    this._dayBuckets = buckets;

    // 即将到期列表（P0 方案 v2）：固定「今天起未来 30 天」，不随翻月变化；
    // 每任务取 nextDue 去重；done / isClosed 排除；数据源与月网格同一份 tasks（同源同口径）。
    const up = calendar.collectUpcoming(tasks, now, {
      windowDays: 30,
      maxRows: 5,
      isClosed: function (t) { return overdueUtil.isClosed(t); },
      rank: function (vt) { return UPCOMING_RANK[vt] !== undefined ? UPCOMING_RANK[vt] : 9; },
    });

    this.setData({
      calYear: year, calMonth: month,
      calTitle: year + '年' + month + '月',
      calCells: cells, calHasAny: hasAny,
      upcomingList: up.rows, upcomingTotal: up.total, upcomingMore: up.more,
    });
  },

  prevMonthCal() {
    let y = this.data.calYear, m = this.data.calMonth - 1;
    if (m < 1) { m = 12; y -= 1; }
    this.buildCalendar(y, m);
  },

  nextMonthCal() {
    let y = this.data.calYear, m = this.data.calMonth + 1;
    if (m > 12) { m = 1; y += 1; }
    this.buildCalendar(y, m);
  },

  goTodayCal() {
    const now = new Date();
    this.buildCalendar(now.getFullYear(), now.getMonth() + 1);
  },

  // 横滑切月：只认横向主导且位移足够的手势（与预览一致：>50px 且 |dx| > |dy|*1.2）。
  // 起点存实例字段而非 data，避免每次触摸都 setData；多点触控直接忽略。
  onCalTouchStart(e) {
    const ts = e.touches || [];
    const t = ts[0];
    if (!t || ts.length > 1) { this._calTouchStart = null; return; }
    this._calTouchStart = { x: t.clientX, y: t.clientY, t: Date.now() };
    // 每次新触摸都重置抑制位：上一次横滑若没有伴随 tap，也不会吞掉这次的点格子。
    this._calSwiped = false;
  },

  onCalTouchEnd(e) {
    const s = this._calTouchStart;
    this._calTouchStart = null;
    if (!s) return;
    const ct = e.changedTouches || [];
    const t = ct[0];
    if (!t) return;
    const dx = t.clientX - s.x, dy = t.clientY - s.y;
    const adx = Math.abs(dx), ady = Math.abs(dy);
    // 方向必须横向主导，否则纵向滚动会被误判成切月。
    if (adx <= ady * 1.2) return;
    // 位移达标直接切；「短距离但够快」的轻扫也切（>20px 且速度 >0.4px/ms）。
    const elapsed = Date.now() - (s.t || 0);
    const speed = adx / Math.max(elapsed, 1);
    if (adx <= 50 && !(adx > 20 && speed > 0.4)) return;
    // 横滑后可能紧跟一次 tap，置位让 openDaySheet 跳过，避免滑完误弹当天清单。
    this._calSwiped = true;
    if (dx < 0) this.nextMonthCal();
    else this.prevMonthCal();
  },

  // 点某天：弹出当天事务清单。空天只轻提示，不弹空 sheet。
  openDaySheet(e) {
    if (this._calSwiped) { this._calSwiped = false; return; }
    const d = Number(e.currentTarget.dataset.day);
    if (!d) return;
    const b = this._dayBuckets && this._dayBuckets[d];
    if (!b || !b.items.length) {
      wx.showToast({ title: '这天没有安排', icon: 'none' });
      return;
    }
    const ts = new Date(this.data.calYear, this.data.calMonth - 1, d).getTime();
    const title = due.toDateLabel(ts) + ' · ' + due.toWeekLabel(ts);
    this.setData({ daySheetOpen: true, daySheetTitle: title, daySheetList: b.items });
  },

  closeDaySheet() {
    this.setData({ daySheetOpen: false });
  },

  // 从当天清单点条目 -> 详情（先关 sheet 再跳转，避免返回时残留）。
  goDayDetail(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ daySheetOpen: false });
    if (id) wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  // 从「即将到期」列表点行 -> 详情（无弹层，直接跳转）。
  goUpcomingDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  // 退出演示：先统计「用户自建」条数，再弹自绘确认层。
  // N=0 时不给选择（没什么可保留）；N>0 时默认动作是保留，全部清空降为次要危险动作。
  exitDemo() {
    const mine = store.countUserTasks();
    this.setData({ exitConfirm: true, exitMineCount: mine });
  },

  cancelExitDemo() {
    this.setData({ exitConfirm: false });
  },

  // 保留自建记录：写入本机待导入清单，登录/建家庭后由 setup 询问导入。
  confirmExitKeep() {
    const list = store.extractUserTasks();
    store.savePendingImport(list);
    const pending = store.getPendingImport().length;
    this.setData({ exitConfirm: false });
    this._leaveDemo('已保留 ' + pending + ' 条，登录后可导入');
  },

  // 全部清空：示例与自建一并删除，不可恢复。
  confirmExitClear() {
    this.setData({ exitConfirm: false });
    this._leaveDemo('已退出演示');
  },

  noop() {},

  _leaveDemo(tip) {
    // clearDemo 内部已切回 live；若中途抛错则强制 setMode('live') 兜底。
    let p = null;
    try {
      p = store.signOut();
    } catch (e) {
      try { store.setMode('live'); } catch (e2) {}
    }
    Promise.resolve(p).catch(function () {
      try { store.setMode('live'); } catch (e3) {}
    }).then(function () {
      wx.showToast({ title: tip || '已退出演示', icon: 'none', duration: 1500 });
      wx.reLaunch({
        url: '/pages/setup/setup',
        fail: function () { wx.reLaunch({ url: '/pages/onboarding/onboarding' }); },
      });
    });
  },

  // 到期提示条 / 空态「查看更早事务」→ 事务清单「进行中」并自动展开「更早未处理」。
  goDueBanner() {
    wx.navigateTo({ url: '/pages/tasks/tasks?scope=unclosed&title=' + encodeURIComponent('进行中') + '&autoExpand=older' });
  },

  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },
  goFollowup() { wx.switchTab({ url: '/pages/followup/followup' }); },
  goReport() { wx.navigateTo({ url: '/pages/report/report' }); },
  goJiacang() { wx.navigateTo({ url: '/pages/jiacang/jiacang' }); },
  // 家庭档案（P0）：独立页面，不占 tab；返回码只读投影，这里不传参
  goArchive() { wx.navigateTo({ url: '/pages/archive/archive' }); },

  // 家记卡总数：与家藏页「当前家」视图同口径（当前家共享 + 本人私密）；失败静默。
  loadHomeCount() {
    const self = this;
    try {
      const hs = homeStore.createStore();
      if (!hs || typeof hs.list !== 'function') return;
      const ctx = fkeys.readCtx() || {};
      const epoch = fkeys.currentEpoch();
      this._homeEpoch = epoch;
      hs.list({ familyId: ctx.familyId }).then(function (r) {
        if (self._homeEpoch !== epoch) return;
        const n = r && !r.error && Array.isArray(r.data) ? r.data.length : 0;
        self.setData({ homeCount: n });
      }).catch(function () {});
    } catch (e) {}
  },
  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  // 聚合卡片（同标题同日同负责人同可见范围）：点 ×N 展开逐条选择，避免两条记录被真的合并。
  openDupPicker(e) {
    const idx = Number(e.currentTarget.dataset.idx) || 0;
    const entry = (this.data.recent || [])[idx];
    const ids = (entry && entry.ids) || [];
    const all = this._allTasks || [];
    const items = ids.map(function (id) {
      const t = all.filter(function (x) { return x.id === id; })[0];
      if (!t) return null;
      return {
        id: t.id, title: t.title,
        assignee: t.assignee || '未指定',
        visibilityLabel: t.visibility === 'only_me' ? '仅自己可见' : '家人可见',
        dueText: store.dueTextOf(t) || '',
      };
    }).filter(Boolean);
    if (!items.length) return;
    this.setData({ dupPicker: { items: items } });
  },
  closeDupPicker() { this.setData({ dupPicker: null }); },
  pickDupItem(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ dupPicker: null });
    if (id) wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  // 概览卡 → 事务清单。计数为 0 时置灰并给提示，避免进入空白列表像没反应。
  goScoped(e) {
    const ds = e.currentTarget.dataset || {};
    const scope = ds.scope || 'unclosed';
    let count = this.data.unclosedTaskCount;
    if (scope === 'done') count = this.data.doneCount;
    else if (scope === 'pending') count = this.data.unclosedCount;
    if (count === 0) {
      wx.showToast({ title: '这一类还没有事务', icon: 'none' });
      return;
    }
    const title = encodeURIComponent(ds.title || '事务清单');
    wx.navigateTo({ url: '/pages/tasks/tasks?scope=' + scope + '&title=' + title });
  },

  goFamily() {
    if (this.data.memberCount === 0) {
      wx.showToast({ title: '还没有家庭成员', icon: 'none' });
      return;
    }
    wx.switchTab({ url: '/pages/family/family' });
  },

  onAssigneeAvatarError(e) {
    const ds = e.currentTarget.dataset || {};
    if (ds.key) this._failedAvatars[ds.key] = true;
    if (ds.idx !== undefined) this.setData({ ['recent[' + ds.idx + '].avatarUrl']: '' });
  },
});
