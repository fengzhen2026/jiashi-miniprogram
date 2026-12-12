const store = require('../../utils/store');
const due = require('../../utils/due');
const solar = require('../../utils/solar');
const lunar = require('../../utils/lunar');
const weather = require('../../utils/weather');
const config = require('../../utils/config');
const taskAvatar = require('../../utils/task-avatar');
const recommend = require('../../utils/recommend');
const taskStore = store.createTaskStore();

const VIEW_META = {
  todo: { label: '待我处理', cls: 'tag-blue' },
  wait_other: { label: '等对方', cls: 'tag-amber' },
  follow_up: { label: '需跟进', cls: 'tag-purple' },
  done: { label: '已完成', cls: 'tag-green' },
};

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
    hasCity: false,
    cityArr: [],
    weatherText: '',
    viewState: 'loading',
    recent: [],
    todoCount: 0, waitCount: 0, followCount: 0, doneCount: 0,
    unclosedCount: 0, unclosedTaskCount: 0, memberCount: 0,
    demoMode: false,
    exitConfirm: false,
    exitMineCount: 0,
    showGuide: false,
    starters: STARTERS,
  },

  onLoad() {
    // 头像加载失败记录按页实例保存，onShow 重拉数据时仍保留，避免过期签名 URL 反复裂图。
    this._failedAvatars = {};
    this.refreshChrome();
    this.loadCity();
    this.loadWeather();
    this.loadAll();
  },

  onShow() {
    // 从其他 tab 返回或跨天回到前台：日期、节气、逾期判定基准全部失效，必须整页重算。
    // 原生 tabBar 无法被遮罩覆盖，用户可能切走再回来：确认层状态必须复位，避免残留。
    if (this.data.exitConfirm) this.setData({ exitConfirm: false });
    this.refreshChrome();
    if (this.data.viewState !== 'loading') this.loadAll();
    this.loadWeather();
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
    if (addon) parts.push(addon);
    else if (!this.data.hasCity) parts.push('设置城市');
    this.setData({ chipText: parts.filter(Boolean).join(' · ') });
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
      let todo = 0, wait = 0, follow = 0, done = 0, unclosed = 0;
      const nowTs = Date.now();
      const recent = store.sortByDue(tasks).slice(0, 5).map(function (t) {
        const meta = VIEW_META[t.viewType] || VIEW_META.todo;
        const dueText = store.dueTextOf(t);
        const av = taskAvatar.of(members, t, self._failedAvatars);
        return {
          id: t.id, title: t.title, assignee: t.assignee || '未指定',
          demo: !!t.demo,
          avatarUrl: av ? av.avatarUrl : '',
          avatarColor: av ? av.color : '',
          avatarInitial: av ? av.initial : '',
          avatarKey: av ? av.key : '',
          viewLabel: meta.label, viewClass: meta.cls,
          dueText: dueText, location: t.location || '',
          // 相对词 + 周几组合（如「明天 · 周三」），与右侧绝对日期 dueText 配合展示。
          // 周几按 [-7,+14] 窗口衰减；首页平铺无分组去重，直接用 combo。
          relLabel: due.toDueDisplay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText)).combo,
          overdue: !!(t.dueAt && t.dueAt < nowTs && t.state !== 'done'),
        };
      });
      tasks.forEach(function (t) {
        if (t.viewType === 'todo') todo++;
        else if (t.viewType === 'wait_other') wait++;
        else if (t.viewType === 'follow_up') follow++;
        else if (t.viewType === 'done') done++;
        if (t.state === 'pending') unclosed++;
      });
      const meName = me ? me.name : '';
      // 首页空态话术与创建页共用同一推荐逻辑，保持两页一致。
      const starters = recommend.buildRecommendations({
        members: members, tasks: tasks, isDemo: !!store.isDemoMode(), count: 3,
      });
      self.setData({
        viewState: 'ready', greeting: greeting,
        // 正式模式无任何成员时不回退到「妈妈」等演示人设；
        // 无名可用时只显示问候语，避免出现「下午好，我」这种中文不通的拼接。
        meName: meName || '我',
        heroTitle: meName ? greeting + '，' + meName : greeting,
        recent: recent,
        starters: starters,
        todoCount: todo, waitCount: wait, followCount: follow, doneCount: done,
        unclosedCount: unclosed, memberCount: members.length,
        // 首页「进行中」= todo + wait_other + follow_up，与清单页 scope=unclosed 同口径。
        unclosedTaskCount: todo + wait + follow,
      });
    });
  },

  // 空态话术：仅带入录入页输入框，不写任何数据。
  useStarter(e) {
    const text = e.currentTarget.dataset.text || '';
    wx.navigateTo({ url: '/pages/collect/collect?text=' + encodeURIComponent(text) });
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

  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },
  goFollowup() { wx.switchTab({ url: '/pages/followup/followup' }); },
  goReport() { wx.navigateTo({ url: '/pages/report/report' }); },
  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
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
