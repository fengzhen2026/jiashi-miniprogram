const store = require('../../utils/store');
const due = require('../../utils/due');
const solar = require('../../utils/solar');
const lunar = require('../../utils/lunar');
const weather = require('../../utils/weather');
const config = require('../../utils/config');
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
    unclosedCount: 0, memberCount: 0,
    demoMode: false,
    showGuide: false,
    starters: STARTERS,
  },

  onLoad() {
    this.refreshChrome();
    this.loadCity();
    this.loadWeather();
    this.loadAll();
  },

  onShow() {
    // 从其他 tab 返回或跨天回到前台：日期、节气、逾期判定基准全部失效，必须整页重算。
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

  // 胶囊文案：日期 ｜ 节日 ＞ 节气 ＞ 农历初一/十五 ＞ 天气 ｜ 未设置城市提示
  // 只取一个附加位：三段拼接在 375pt 上会截断成断尾，反而不可读。
  renderChip() {
    const parts = [this.data.dateLine];
    const addon = this.data.festLabel || this.data.termLabel || this.data.lunarLabel;
    if (addon) parts.push(addon);
    else if (this.data.weatherText) parts.push(this.data.weatherText);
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
        if (!store.guardError(result.error)) this.setData({ viewState: 'error' });
        return;
      }
      const tasks = result.data || [];
      const self = this;
      let todo = 0, wait = 0, follow = 0, done = 0, unclosed = 0;
      const nowTs = Date.now();
      const recent = store.sortByDue(tasks).slice(0, 5).map(function (t) {
        const meta = VIEW_META[t.viewType] || VIEW_META.todo;
        const dueText = store.dueTextOf(t);
        return {
          id: t.id, title: t.title, assignee: t.assignee,
          demo: !!t.demo,
          viewLabel: meta.label, viewClass: meta.cls,
          dueText: dueText, location: t.location || '',
          // 相对日前缀：未来「今天/明天/N天后」，当天已过时刻「超时N小时」，
          // 跨天逾期「逾期N天」，已完成「昨天/前天/N天前」；超出窗口只留绝对日期
          relLabel: due.toRelativeDay(t.dueAt, nowTs, t.state, due.probeHasClock(dueText)),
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
      self.setData({
        viewState: 'ready', greeting: greeting,
        // 正式模式无任何成员时不回退到「妈妈」等演示人设；
        // 无名可用时只显示问候语，避免出现「下午好，我」这种中文不通的拼接。
        meName: meName || '我',
        heroTitle: meName ? greeting + '，' + meName : greeting,
        recent: recent,
        todoCount: todo, waitCount: wait, followCount: follow, doneCount: done,
        unclosedCount: unclosed, memberCount: members.length,
      });
    });
  },

  // 空态话术：仅带入录入页输入框，不写任何数据。
  useStarter(e) {
    const text = e.currentTarget.dataset.text || '';
    wx.navigateTo({ url: '/pages/collect/collect?text=' + encodeURIComponent(text) });
  },

  // 退出演示：清 demo_* 后引导到正式入口（登录 / 建家庭）；引导卡保持未消耗。
  exitDemo() {
    wx.showModal({
      title: '退出演示',
      content: '示例数据会被清空且不会保留。接下来需要微信登录或创建家庭，才能开始记录你自己的事。确认退出？',
      confirmText: '退出并清空',
      confirmColor: '#b42318',
      success: (res) => {
        if (!res.confirm) return;
        store.signOut().then(function () {
          wx.reLaunch({ url: '/pages/setup/setup' });
        });
      },
    });
  },

  goCollect() { wx.navigateTo({ url: '/pages/collect/collect' }); },
  goFollowup() { wx.switchTab({ url: '/pages/followup/followup' }); },
  goReport() { wx.navigateTo({ url: '/pages/report/report' }); },
  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },
});
