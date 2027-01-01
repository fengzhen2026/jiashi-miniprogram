const store = require('../../utils/store');
const ai = require('../../utils/ai');
const due = require('../../utils/due');
const llmEngine = require('../../utils/llm-engine');
const recommend = require('../../utils/recommend');
const push = require('../../utils/push');
const remind = require('../../utils/remind');
const p2Client = require('../../utils/p2-client');
const lunar = require('../../utils/lunar');
const solar = require('../../utils/solar');
const weather = require('../../utils/weather');
const config = require('../../utils/config');
const repeatEngine = require('../../utils/repeat');
const amountEngine = require('../../utils/amount');
const taskAmount = require('../../utils/task-amount');
const giftTip = require('../../utils/gift-tip');
const taskStore = store.createTaskStore();

// 生日关系 → 提醒强度 + 默认可见性（方案 §4.4：隐私随关系亲疏分级）
// 朋友/闺蜜 default only_me = 隐私红线，绝不入家庭共享。
const BIRTHDAY_RELATIONS = [
  { key: 'self', label: '自己', advance: 0, visibility: 'only_me' },
  { key: 'spouse', label: '配偶', advance: 7, visibility: 'core_family' },
  { key: 'child', label: '孩子', advance: 7, visibility: 'core_family' },
  { key: 'parent', label: '父母', advance: 7, visibility: 'core_family' },
  { key: 'friend', label: '朋友/闺蜜', advance: 3, visibility: 'only_me' },
  { key: 'colleague', label: '同事/领导', advance: 0, visibility: 'only_me' },
  { key: 'other', label: '其他', advance: 0, visibility: 'only_me' },
];

// 重要日子四类（2027-01-01 重要日子泛化）：生日沿用关系表派生隐私/提前量；
// 纪念日/忌日/里程碑只填名称，默认仅自己可见（纪念日提前 3 天，忌日/里程碑当天）。
// 「里程碑」对应 key='other'：一次性节点（升学/入学等），不按年循环，完成即结束。
// 缺省（存量任务无 meta.eventType）一律按 birthday 渲染，行为零变化。
const BIRTHDAY_TYPES = [
  { key: 'birthday', label: '生日', advance: 0, visibility: '', nameLabel: '是谁', placeholder: '如：朵朵 / 妈妈 / 小雨', hint: '' },
  { key: 'anniversary', label: '纪念日', advance: 3, visibility: 'only_me', nameLabel: '名称', placeholder: '如：结婚纪念日', hint: '纪念日默认仅自己可见，提前 3 天提醒；起始年份选填，填了显示第 N 周年。' },
  { key: 'memorial', label: '忌日', advance: 0, visibility: 'only_me', nameLabel: '名称', placeholder: '如：爷爷忌日', hint: '忌日默认仅自己可见，当天提醒；起始年份选填，填了显示第 N 周年。' },
  { key: 'other', label: '里程碑', advance: 0, visibility: 'only_me', once: true, nameLabel: '名称', placeholder: '如：姐姐入学', hint: '一次性节点（升学、入学等），仅自己可见、当天提醒，过完不会按年重复。' },
];

// 可见范围全站统一两档（与家记录入一致）：仅自己 / 家人可见。
// 历史数据里的 family 档在载入与提交时归一为 core_family，避免出现第三档。
const VISIBILITY = [
  { key: 'only_me', label: '仅自己' },
  { key: 'core_family', label: '家人可见' },
];
const VIEWS = [
  { key: 'todo', label: '待我处理' },
  { key: 'wait_other', label: '等对方' },
  { key: 'follow_up', label: '需跟进' },
];

// 能力轮换位候选：sample 只是输入，result 一律按当前成员上下文用真实 ai.parseText 现场试算。
// need(d) 是门禁：解析不出承诺能力位的卡不入池，避免「卡名标榜的能力实际没露出」。
// demoSafe=false 的含人名样本在演示模式禁用；正式模式同样受 need(d) 约束（无对应成员即自动剔除）。
const FEATURE_CANDIDATES = [
  { title: '出行一句话拆好', icon: '✈️', sample: '后天早上七点半从北京飞广州的航班', demoSafe: true,
    need: function (d) { return d.isTrip && !!d.dueText; } },
  { title: '隐私自动分级', icon: '🔒', sample: '下周三去医院拿我的体检报告', demoSafe: true,
    need: function (d) { return d.visibility === 'only_me' && !!d.dueText; } },
  { title: '周期安排自动排', icon: '🔁', sample: '每周六上午十点全家大扫除', demoSafe: true,
    need: function (d) { return !!d.repeat && !!d.dueText; } },
  { title: '取件顺手记', icon: '📦', sample: '周六下午去菜鸟驿站取快递', demoSafe: true,
    need: function (d) { return !!d.dueText && !!d.location; } },
  { title: '买菜买东西，说一句', icon: '🛒', sample: '明天去盒马买点菜', demoSafe: true,
    need: function (d) { return !!d.dueText && !!d.location; } },
  { title: '接娃不忘，还能交办', icon: '🎒', sample: '每周四下午4点半去实验小学接朵朵，让爸爸接', demoSafe: false,
    need: function (d) { return !!d.assignee && d.viewType === 'wait_other' && !!d.repeat; } },
  { title: '要问要催，单独成桶', icon: '📮', sample: '让爸爸下周问一下钢琴老师的情况', demoSafe: false,
    need: function (d) { return !!d.assignee && d.viewType === 'follow_up'; } },
  { title: '缴费也能交办', icon: '🧾', sample: '让爸爸下周去学校交朵朵的学费', demoSafe: false,
    need: function (d) { return !!d.assignee && d.viewType === 'wait_other'; } },
  { title: '带娃看病，记得准', icon: '🏥', sample: '下周三带朵朵去医院看牙', demoSafe: false,
    need: function (d) { return !!d.dueText && !!d.location; } },
];
// 原位轮询周期：每 6 次进页出现 1 次「记一个生日」，其余 5 次为能力卡。
const PROMO_CYCLE = 6;

// 显式自称守卫：解析器对「我自己去体检」「我明天去拔牙」同样返回空 assignee，
// 若不区分会把自称任务错派给上次记忆成员。保守匹配，避开「我爸生日」「把发票给我」。
const SELF_GUARD_RE = /我自己|(?:^|[\s，。,])我(?:明天|后天|今天|今晚|明晚|周|星期|下|要|来|去|得|负责|亲自|晚上|中午|早上|上午|下午|一会|马上|打算|准备|抽空|回头)/;
const OWNER_MEMORY_KEY_PREFIX = 'jiashi_collect_assignee_';
const OWNER_AVATAR_FALLBACK_COLOR = '#98a2b3';

// 归属头像小胶囊视图模型：与 memberNames 同序同索引，保证 _assignMember(idx) 索引契约不变。
function buildOwnerMembers(list) {
  return (list || []).map(function (m) {
    m = m || {};
    const name = m.name || '';
    return {
      id: m.id || name,
      name: name,
      color: m.color || OWNER_AVATAR_FALLBACK_COLOR,
      initial: name.charAt(0) || '人',
      avatarUrl: m.avatarUrl || '',
      isMe: !!m.isMe,
      isVirtual: !!m.isVirtual,
    };
  });
}

// 与 onboarding 能力卡同一口径：语义型能力位排在 location 之前，最多取 3 位。
function featureBits(d) {
  const bits = [];
  if (!d) return bits;
  if (d.isTrip) bits.push('识别为行程');
  if (d.dueText) bits.push(d.dueText);
  if (d.visibility === 'only_me') bits.push('仅自己可见');
  if (d.altTimes && d.altTimes.length) bits.push('识别到 ' + (d.altTimes.length + 1) + ' 个时间');
  if (d.negated) bits.push('提示核对' + (d.negationWord || ''));
  if (d.location) bits.push(d.location);
  if (d.assignee) bits.push('负责人 ' + d.assignee);
  if (d.repeat) bits.push(d.repeat);
  if (d.viewType && d.viewType !== 'todo') {
    const v = VIEWS.filter(function (x) { return x.key === d.viewType; })[0];
    if (v) bits.push(v.label);
  }
  return bits.slice(0, 3);
}

Page({
  data: {
    rawText: '',
    parsing: false,
    aiBusy: false,
    engineLabel: '',
    draft: null,
    // 推荐话术：初始为中性兜底，onLoad 后按成员/历史聚合个性化替换。点了只带输入框、不落库。
    examples: recommend.NEUTRAL_POOL.slice(0, 4),
    collectHint: recommend.NEUTRAL_POOL[0],
    demoMode: false,
    autoFocus: false,
    memberNames: [],
    memberIds: [],
    ownerMembers: [],
    unknownInitial: '',
    inputExpanded: false,
    rawDirty: false,
    // 顶部日期天气胶囊（与首页同口径：日期星期常驻，节日＞节气＞天气＞农历兜底）
    cityArr: [],
    hasCity: false,
    weatherText: '',
    chipMain: '',
    chipTip: '',
    chipText: '',
    assigneeIndex: 0,
    visibilityLabels: ['仅自己', '家人可见'],
    visibilityIndex: 1,
    viewLabels: ['待我处理', '等对方', '需跟进'],
    viewIndex: 0,
    // 原生日卡位原位轮询（生日每 6 次 1 次，其余为现场门禁后的能力卡；草稿出现时隐藏）
    featureCard: null,
    // 归属条：草稿首屏前置，先说清「我来做」还是「派给家人」
    ownerMode: 'self',
    ownerResultText: '记在我名下，确认后直接进入「进行中」',
    saveButtonText: '',
    // 占位（虚拟）成员与「添加家人」半屏弹层状态
    assigneeVirtual: false,
    memberSheetOpen: false,
    guestName: '',
    guestQuickNames: ['老婆', '老公', '爸爸', '妈妈', '孩子', '爷爷'],
    guestSubmitting: false,
    inviteCodeText: '',
    memberShareTitle: '邀请你加入家庭协作，共同跟进家事安排',
    similarHint: null,
    dupExisting: null,
    // 生日录入弹层（独立入口，不碰 NLP draft 流程）
    birthdayOpen: false,
    birthdayForm: null,
    birthdayRelations: BIRTHDAY_RELATIONS.map(function (r) { return r.label; }),
    birthdayTypes: BIRTHDAY_TYPES.map(function (t) { return { key: t.key, label: t.label }; }),
    birthdayCalendars: ['公历', '农历'],
  },

  onLoad(options) {
    const self = this;
    // 首页空态话术只带入输入框，不写任何数据。
    let prefill = '';
    if (options && options.text) {
      try { prefill = decodeURIComponent(options.text); } catch (e) { prefill = options.text; }
    }
    let draftId = '';
    if (options && options.draft) {
      try { draftId = decodeURIComponent(options.draft); } catch (e) { draftId = options.draft; }
    }
    this._inputVersion = 1;
    this._p2DraftId = draftId;
    this._p2UnionId = '';
    this._lastParsedRaw = '';
    this.setData({
      demoMode: store.isDemoMode(),
      rawText: prefill,
      autoFocus: !!prefill || !!draftId,
    });
    this.refreshHeaderDate();
    // 家庭档案 P0：从档案页「＋ 记一个生日」带参直达 ?open=birthday，进页即打开生日弹层（不碰 NLP 草稿）
    if (options && options.open === 'birthday') {
      this._birthdayFromArchive = true;
      this.openBirthday();
    }
    // 聚合成员 + 历史两个异步源，一次写入；期间保留中性兜底，不闪空白。
    // 版本捕获：若用户此刻清空/输入/卸载，旧结果不得覆盖。
    const version = this._inputVersion;
    const demoMode = store.isDemoMode();
    const membersP = store.listMembers().catch(function () { return []; });
    // 测试桩的 taskStore 可能没有 list 方法，防御式降级为空数组。
    const tasksP = (typeof taskStore.list === 'function'
      ? Promise.resolve(taskStore.list())
      : Promise.resolve({ data: [] }))
      .then(function (r) { return (r && r.data) || []; })
      .catch(function () { return []; });
    // 地点推断源：家庭记忆里的 place 条目，失败降级为空，不阻断解析。
    const memoryP = (typeof store.listMemory === 'function'
      ? store.listMemory()
      : Promise.resolve([]))
      .then(function (r) { return (Array.isArray(r) ? r : []).filter(function (m) { return m && m.kind === 'place'; }); })
      .catch(function () { return []; });

    Promise.all([membersP, tasksP, memoryP]).then(function (results) {
      const list = results[0] || [];
      const tasks = results[1] || [];
      const places = results[2] || [];
      const me = list.filter(function (m) { return m.isMe; })[0] || list[0] || { name: '我' };
      // 注入解析上下文：成员含别名与关联地点，负责人兜底到「我」，不再回退演示人设。
      self.aiCtx = {
        members: list.map(function (m) {
          return { name: m.name, aliases: m.aliases || [], location: m.location || '' };
        }),
        me: { name: me.name },
        places: places,
        tasks: tasks,
      };
      self.meName = me.name;
      let cursor = 0;
      try {
        const famCtx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
        const hintKey = 'jiashi_hint_cursor_' + (demoMode ? 'demo' : 'live') + '_' + (famCtx.familyId || 'none');
        cursor = parseInt(wx.getStorageSync(hintKey), 10) || 0;
      } catch (e) {}
      const examples = recommend.buildRecommendations({
        members: list, tasks: tasks, isDemo: demoMode, count: 4, cursor: cursor,
      });
      // 首页收集卡「试试」与创建页 placeholder 共用同一游标，保证两页一致
      const collectHint = recommend.pickHint({
        members: list, tasks: tasks, isDemo: demoMode, cursor: cursor,
        excludeTitles: (tasks || []).filter(function (t) {
          return t && t.state !== 'done' && t.title;
        }).slice(0, 20).map(function (t) { return t.title; }),
      });
      // 版本校验：异步返回期间用户已操作，则丢弃这次推荐回填。
      if ((self._inputVersion || 0) !== version) return;
      self.setData({
        memberNames: list.map(function (m) { return m.name; }),
        memberIds: list.map(function (m) { return m.id; }),
        ownerMembers: buildOwnerMembers(list),
        examples: examples,
        collectHint: collectHint,
      });
      // P2 档位 B：成员上下文到位后再拉草稿，避免负责人索引错位。
      if (draftId) self._loadP2Draft(draftId);
      // 成员上下文就绪后再做现场门禁，避免空上下文把所有能力卡误剔除。
      self._refreshFeature();
      // 首页「试试」带 ?text= 跳入：成员 aiCtx 就绪后自动整理出草稿，省一次「帮我整理」。
      // 上方已校验 _inputVersion === version（异步期间用户未改字/清空），再核对原文与无草稿。
      if (prefill && !draftId && !self.data.draft && self.data.rawText === prefill) {
        self.parse();
      }
    });
  },

  onShow() {
    // 游标只在 onShow 推进（onLoad 不递增），避免首次进入连跳两张。
    // 「换一个」的页内偏移每次进页归零，不影响 6 次恒定周期。
    this._swapOffset = 0;
    this._advanceFeatureCursor();
    // 春节窗口借位判定只做一次（此刻写频控 shown），_refreshFeature 只读标志：
    // onShow 后成员上下文异步回来会再刷一次，若每次刷新都判定+写频控，第二次会读成已 shown 而闪回生日卡。
    this._giftPromo = giftTip.promoDecide({ isDemo: !!this.data.demoMode });
    if (this._giftPromo.active) {
      giftTip.markPromoShown(this._giftPromo.key, undefined, !!this.data.demoMode);
    }
    this._refreshFeature();
    this.loadHeaderCityWeather();
    // 非首次 onShow（如发完邀请从会话返回）：静默刷新成员 chips，不重跑解析、不抢手动派单。
    if (this._enteredOnce) this._refreshMembersOnly();
    this._enteredOnce = true;
  },

  // ---------- 顶部日期星期天气胶囊（复用首页口径与 30 分钟共享缓存，无网络失败不阻塞） ----------
  refreshHeaderDate() {
    const now = new Date();
    const ts = now.getTime();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const city = typeof store.getCity === 'function' ? store.getCity() : null;
    // 测试桩的 due/lunar/solar 可能只提供部分函数：缺失时本地基础计算兜底，不影响解析主流程。
    const weekLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const dateLine = typeof due.toDateLine === 'function'
      ? due.toDateLine(ts) : (m + '月' + d + '日 ' + weekLabels[now.getDay()]);
    let festLabel = '';
    try {
      if (typeof lunar.festivalOf === 'function' && typeof lunar.solar2lunar === 'function') {
        festLabel = lunar.festivalOf(lunar.solar2lunar(y, m, d)) || '';
      }
    } catch (e) {}
    const termLabel = (typeof solar.termOfDay === 'function' ? solar.termOfDay(ts) : '') || '';
    const lunarLabel = (typeof lunar.dayLabel === 'function' ? lunar.dayLabel(y, m, d, !!config.LUNAR_ALWAYS) : '') || '';
    this.setData({
      dateLine: dateLine,
      festLabel: festLabel,
      termLabel: termLabel,
      lunarLabel: lunarLabel,
      hasCity: !!city,
      cityArr: city ? [city.province || city.city, city.city, city.district || ''] : [],
    });
    this.renderHeaderChip();
  },

  renderHeaderChip() {
    const parts = [this.data.dateLine];
    const addon = this.data.festLabel || this.data.termLabel
      || this.data.weatherText || this.data.lunarLabel;
    let tip = '';
    if (addon) {
      const sp = typeof weather.splitWeather === 'function'
        ? weather.splitWeather(addon) : { main: addon, tip: '' };
      if (sp.main) parts.push(sp.main);
      tip = sp.tip;
    } else if (!this.data.hasCity) {
      parts.push('设置城市');
    }
    const main = parts.filter(Boolean).join(' · ');
    this.setData({
      chipMain: main,
      chipTip: tip,
      chipText: main + (tip ? ' · ' + tip : ''),
    });
  },

  loadHeaderCityWeather() {
    this.refreshHeaderDate();
    const city = typeof store.getCity === 'function' ? store.getCity() : null;
    if (!city || !city.city || typeof weather.getWeather !== 'function') {
      if (this.data.weatherText) {
        this.setData({ weatherText: '' });
        this.renderHeaderChip();
      }
      return;
    }
    const self = this;
    Promise.resolve(weather.getWeather(city.city)).then(function (text) {
      if (self._unloaded) return;
      self.setData({ weatherText: text || '' });
      self.renderHeaderChip();
    }).catch(function () {});
  },

  onCityChange(e) {
    const arr = (e.detail && e.detail.value) || [];
    if (!arr[1]) return;
    const city = { province: arr[0] || '', city: arr[1], district: arr[2] || '' };
    if (typeof store.setCity === 'function') store.setCity(city);
    if (typeof weather.clearCache === 'function' && typeof weather.shortName === 'function') {
      weather.clearCache(weather.shortName(city.city));
    }
    this.setData({ hasCity: true, cityArr: arr, weatherText: '' });
    this.renderHeaderChip();
    this.loadHeaderCityWeather();
    wx.showToast({ title: '已记录所在城市', icon: 'none' });
  },

  _featureKey() {
    let familyId = 'none';
    try {
      const famCtx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      familyId = famCtx.familyId || 'none';
    } catch (e) {}
    return 'jiashi_feature_cursor_' + (this.data.demoMode ? 'demo' : 'live') + '_' + familyId;
  },

  _advanceFeatureCursor() {
    try {
      const key = this._featureKey();
      const cursor = (parseInt(wx.getStorageSync(key), 10) || 0) + 1;
      wx.setStorageSync(key, cursor);
    } catch (e) {}
  },

  _refreshFeature() {
    const ctx = this.aiCtx || { members: [], me: { name: this.meName || '我' } };
    const demo = !!this.data.demoMode;
    const pool = FEATURE_CANDIDATES.filter(function (c) {
      if (demo && !c.demoSafe) return false;
      let d = null;
      try { d = ai.parseText(c.sample, ctx); } catch (e) { return false; }
      return !!d && c.need(d);
    });
    let cursor = 0;
    try { cursor = parseInt(wx.getStorageSync(this._featureKey()), 10) || 0; } catch (e) {}
    cursor = Math.max(1, cursor);
    // 原位轮询：每 6 次进页第 1 张为「记一个生日」，其余 5 次按序号轮转能力卡。
    // 能力卡池随成员上下文动态变化，但生日出现周期恒定；所有卡均过现场门禁。
    const k = Math.floor((cursor - 1) / PROMO_CYCLE);
    const r = (cursor - 1) % PROMO_CYCLE;
    if (r === 0 || !pool.length) {
      // 春节窗口借位：只借生日位（r===0 且无「换一个」页内偏移），不挤占能力卡；
      // 借位卡上点「换一个」→ offset>0 → 落回生日卡，与生日位原语义一致。频控已在 onShow 判定时写。
      if (r === 0 && !(this._swapOffset || 0) && this._giftPromo && this._giftPromo.active) {
        this.setData({
          featureCard: {
            kind: 'gift',
            icon: '🧧',
            title: giftTip.PROMO_TITLE,
            eyebrow: giftTip.PROMO_EYEBROW,
            sample: giftTip.PROMO_SAMPLE,
            result: giftTip.PROMO_SUB,
          },
        });
        return;
      }
      this.setData({ featureCard: { kind: 'birth', title: '记一个生日', icon: '🎂', sample: '', result: '' } });
      return;
    }
    const off = Math.max(0, this._swapOffset || 0);
    const item = pool[(k * (PROMO_CYCLE - 1) + (r - 1) + off) % pool.length];
    let parsed = null;
    try { parsed = ai.parseText(item.sample, ctx); } catch (e) {}
    const bits = featureBits(parsed);
    this.setData({
      featureCard: {
        kind: 'cap',
        icon: item.icon,
        title: item.title,
        sample: item.sample,
        result: bits.length ? bits.join(' · ') : '已拆成结构化草稿',
      },
    });
  },

  swapFeature() {
    // 「换一个」仅在当前周期的能力卡内轮换，不推进主游标，避免打乱生日每 6 次 1 次的周期。
    this._swapOffset = (this._swapOffset || 0) + 1;
    this._refreshFeature();
  },

  // 原位主卡统一入口：生日态打开生日弹层，能力态填入话术并现场解析，借位态直达压岁钱礼薄。
  onPromoTap() {
    const card = this.data.featureCard;
    if (card && card.kind === 'cap') this.applyFeature();
    else if (card && card.kind === 'gift') this.openGiftPromo();
    else this.openBirthday();
  },

  // 借位卡点击：直达压岁钱礼薄并自动开新增抽屉（Q-03 红线：不进 NLP 草稿、不调解析，金额文本无外发路径）。
  openGiftPromo() {
    wx.navigateTo({ url: '/pages/archive-gift/archive-gift?open=add' });
  },

  applyFeature() {
    const card = this.data.featureCard;
    if (!card || card.kind !== 'cap') return;
    this._featureDraftTrigger = true;
    this.setData({ rawText: card.sample });
    wx.showToast({ title: '已填入，点「帮我整理」即可', icon: 'none', duration: 1500 });
    this.parse();
  },

  // P2 档位 B：从服务端按 union_id + draft_id 双重校验拉取解析草稿。
  _loadP2Draft(draftId) {
    const self = this;
    const sessionP = typeof store.getSession === 'function'
      ? Promise.resolve(store.getSession()).catch(function () { return null; })
      : Promise.resolve(null);
    sessionP.then(function (s) {
      const unionId = (s && (s.unionId || (s.user && s.user.unionId))) || '';
      self._p2UnionId = unionId;
      if (!unionId) { wx.showToast({ title: '请先完成家庭绑定', icon: 'none' }); return null; }
      return p2Client.getDraft(draftId, unionId);
    }).then(function (res) {
      if (!res || !res.draft_id || !res.parsed_json) {
        wx.showToast({ title: '草稿已失效，请重新输入', icon: 'none' });
        return;
      }
      self._p2DraftId = res.draft_id;
      // P2 家记分流：家藏草稿不进代办表单，经 globalData 通道跳 jiacang 预填（方案 v1.1）。
      // 待办草稿（target_table==='tasks'）走原 _applyDraft 链路，行为零变化。
      if ((res.target_table || res.parsed_json.targetTable) === 'home_items') {
        p2Client.stashHomePrefill({
          title: res.parsed_json.title || '',
          category: res.parsed_json.category || '',
          location: res.parsed_json.location || '',
          space: '',
          expireAt: res.parsed_json.expireAt || '',
          note: res.raw_text || '',
          homeViewType: res.parsed_json.homeViewType || 'item',
          draftId: res.draft_id,
          unionId: self._p2UnionId || ''
        });
        wx.redirectTo({
          url: '/pages/jiacang/jiacang?fromP2=1',
          fail: function () {
            // redirectTo 失败（页面栈异常等）时 navigateTo 兜底，prefill 已在通道中不丢失
            wx.navigateTo({ url: '/pages/jiacang/jiacang?fromP2=1' });
          }
        });
        return;
      }
      const ver = self._inputVersion;
      self.setData({ rawText: res.raw_text || '' }, function () {
        if (ver !== self._inputVersion) return;
        // P2 服务号云端草稿尊重服务端解析归属，不套用本机归属记忆。
        self._applyDraft(Object.assign({}, res.parsed_json, { rawText: res.raw_text || '' }), { applyMemory: false });
      });
    }).catch(function () { wx.showToast({ title: '草稿加载失败', icon: 'none' }); });
  },

  onInput(e) {
    this._inputVersion = (this._inputVersion || 0) + 1;
    this._featureDraftTrigger = false;
    const val = e.detail.value;
    // 防丢稿：已有草稿时改原话未重新整理 → 标脏，底部主按钮切为「重新整理」拦截旧草稿保存。
    const rawDirty = this.data.draft
      ? String(val).trim() !== String(this._lastParsedRaw || '').trim()
      : false;
    this.setData({ rawText: val, rawDirty: rawDirty });
  },

  expandInput() {
    if (!this.data.draft) return;
    this.setData({ inputExpanded: true, autoFocus: true });
  },

  collapseInput() {
    if (!this.data.draft) return;
    // 收起即放弃尚未重新整理的原文修改：避免折叠条显示旧原话、底部却卡在「重新整理」且脏文本藏在内存。
    if (this.data.rawDirty) {
      this._inputVersion = (this._inputVersion || 0) + 1;
      if (this._parseTimer) { clearTimeout(this._parseTimer); this._parseTimer = null; }
      this._aiRequestVersion = null;
      this.setData({
        inputExpanded: false, autoFocus: false, rawText: this._lastParsedRaw || '',
        rawDirty: false, parsing: false, aiBusy: false,
      });
      wx.showToast({ title: '已还原未整理的修改', icon: 'none', duration: 1200 });
      return;
    }
    this.setData({ inputExpanded: false, autoFocus: false });
  },

  useExample(e) {
    this._inputVersion = (this._inputVersion || 0) + 1;
    const text = e.currentTarget.dataset.text || '';
    // 草稿展开态点示例：直接填入并重新整理、收起输入卡；初始无草稿态保持「填入 + toast」。
    if (this.data.draft) {
      this._featureDraftTrigger = false;
      this.setData({ rawText: text, inputExpanded: false, autoFocus: false, rawDirty: true }, () => {
        this.parse();
      });
      return;
    }
    this.setData({ rawText: text }, function () {
      wx.showToast({ title: '已填入，点「帮我整理」即可', icon: 'none', duration: 1500 });
    });
  },

  clearRawText() {
    // 同时作废尚未执行的规则解析与已经发出的 AI 请求，避免旧内容回填。
    this._inputVersion = (this._inputVersion || 0) + 1;
    this._aiRequestVersion = null;
    if (this._parseTimer) {
      clearTimeout(this._parseTimer);
      this._parseTimer = null;
    }
    this._featureDraftTrigger = false;
    this._lastParsedRaw = '';
    this.setData({
      rawText: '',
      draft: null,
      similarHint: null,
      dupExisting: null,
      engineLabel: '',
      parsing: false,
      aiBusy: false,
      inputExpanded: false,
      rawDirty: false,
      ownerMode: 'self',
      ownerResultText: '记在我名下，确认后直接进入「进行中」',
      saveButtonText: '',
    });
  },

  parse() {
    const raw = this.data.rawText;
    if (!raw || !raw.trim()) {
      wx.showToast({ title: '先写一句话', icon: 'none' });
      return;
    }
    // 每次解析都开启新版本，连续解析时旧请求不得覆盖新请求。
    this._inputVersion = (this._inputVersion || 0) + 1;
    const version = this._inputVersion;
    this.setData({ parsing: true, engineLabel: '' });
    const self = this;
    if (this._parseTimer) clearTimeout(this._parseTimer);
    // 规则先行：本地草稿立即可见；低置信时再异步交给云模型修正。
    this._parseTimer = setTimeout(function () {
      self._parseTimer = null;
      if ((self._inputVersion || 0) !== version || self.data.rawText !== raw) return;
      const ctx = self.aiCtx || { members: [], me: { name: self.meName || '我' } };
      const d = ai.parseText(raw, ctx);
      self._applyDraft(d);
      // 演示模式完全离线：不把用户原话发给云模型，兑现「只存本机、不上传」。
      if (!self.data.demoMode && llmEngine.shouldRefine(d)) self._runLLM(d, {});
    }, 120);
  },

  // 草稿回填统一入口：规则结果与模型结果走同一条渲染链路。
  // options.applyMemory=false 用于服务号 P2 直达草稿：尊重服务端归属，不套本机记忆。
  _applyDraft(d, options) {
    if (!d) return;
    const opts = options || {};
    const applyMemory = opts.applyMemory !== false;
    const self = this;
    // 统一推断出口：规则结果与 LLM 结果都经过这里，且都在置信度计算之后，
    // 推断值不会抬高 confidence、也不会误触发/关闭 LLM 纠错。
    // 防御式：测试桩/旧版 ai 可能没有推断函数，缺失时保持原草稿不阻断。
    if (typeof ai.inferLocation === 'function') d = ai.inferLocation(d, self.aiCtx || {});
    // 新草稿落地后，旧 AI 请求不再拥有 loading 状态。
    self._aiRequestVersion = null;
    const me = self.meName || '我';
    const names = self.data.memberNames || [];
    if (!d.assignee) {
      // 归属优先级：文本明确人(d.assignee 非空) > 自称「我」守卫 > 上次手动点选记忆 > 我。
      // 文本自动识别出的负责人不写记忆，只有手动点胶囊才写。
      let target = me;
      const rawForGuard = d.rawText || self.data.rawText || '';
      if (applyMemory && !SELF_GUARD_RE.test(rawForGuard)) {
        const memo = self._readOwnerMemory(names, me);
        if (memo) target = memo;
      }
      d.assignee = target;
      d.needsConfirm = (d.needsConfirm || []).filter(function (x) { return x !== '负责人'; });
    }
    const visIdx = VISIBILITY.findIndex(function (v) { return v.key === d.visibility; });
    // 历史草稿里的第三档 family 归一为 core_family，与全站「仅自己 / 家人可见」两档口径一致。
    if (visIdx < 0) d.visibility = VISIBILITY[1].key;
    let assigneeIdx = 0;
    const idx = names.indexOf(d.assignee);
    if (idx !== -1) assigneeIdx = idx;
    // 云端草稿的负责人可能不在当前家庭中：不得静默回退到「我」并伪装一致。
    // 但「我」是兜底归属人本身（弱网成员列表暂空时 names 不含 me 属正常），绝不能把「我」误判未知阻断创建。
    d.assigneeUnknown = idx === -1 && d.assignee !== me;
    const ownerMode = (!d.assigneeUnknown && d.assignee === me) ? 'self' : 'other';
    // viewType 与 state 双轨口径：指派他人时同步「等对方」，保留「需跟进」人工标记。
    if (d.viewType === 'follow_up') {
      // 保持 follow_up
    } else {
      d.viewType = ownerMode === 'other' ? 'wait_other' : 'todo';
    }
    const viewIdx = VIEWS.findIndex(function (v) { return v.key === d.viewType; });
    d.visibilityLabel = VISIBILITY[visIdx < 0 ? 1 : visIdx].label;
    d.viewLabel = VIEWS[viewIdx < 0 ? 0 : viewIdx].label;
    // needsConfirm 去重；归属条已明示时移除「负责人」，但负责人未知时保留提示。
    d.needsConfirm = (d.needsConfirm || []).filter(function (x, i, arr) { return arr.indexOf(x) === i; });
    if (!d.assigneeUnknown) {
      d.needsConfirm = d.needsConfirm.filter(function (x) { return x !== '负责人'; });
    }
    d.needsConfirmText = d.needsConfirm.join('、');
    // L2 命中回显：仅对通过能力轮换位触发的解析展示本轮能力位。
    d.featureHit = !!self._featureDraftTrigger;
    d.hitBits = d.featureHit ? featureBits(d) : [];
    self._featureDraftTrigger = false;
    // dueText 是唯一展示真值；时间戳变化后同步回填 picker 与 hasClock。
    d.dueDate = due.toDateStr(d.dueAt);
    d.dueDateLabel = due.toDateLabel(d.dueAt);
    d.dueTime = due.toTimeStr(d.dueAt);
    d.hasClock = due.probeHasClock(d.dueText);
    // 解析确认卡：与详情页同一函数算展示串（相对词 + 周几 + 日期），保证各处口径一致。
    const disp = due.toDueDisplay(d.dueAt, Date.now(), d.state, d.hasClock);
    d.dueDisplay = disp.combo ? (disp.combo + ' ' + disp.date) : disp.date;
    const engine = d.engine || 'rules';
    const label = engine === 'llm' ? 'AI 优化过' : '快速整理';
    d.engineLabel = label;
    // 降级提示：AI 失败/限流时用模型给出的友好原因显式告知，不再静默用本地结果。
    const failReason = (engine === 'rules-fallback' || engine === 'throttled')
      ? String(d.engineError || '').trim() : '';
    d.degradeTip = failReason
      ? 'AI 整理未成功（' + failReason + '），已用本地结果。核对无误可直接创建，或点「让 AI 再优化」重试。'
      : '';
    const ownerText = self._ownerText(d, ownerMode);
    self._lastParsedRaw = String(d.rawText || self.data.rawText || '');
    self.setData({
      parsing: false, aiBusy: false, engineLabel: label, draft: d,
      visibilityIndex: visIdx < 0 ? 1 : visIdx,
      viewIndex: viewIdx < 0 ? 0 : viewIdx,
      assigneeIndex: assigneeIdx,
      ownerMode: ownerMode,
      ownerResultText: ownerText.result,
      saveButtonText: ownerText.button,
      assigneeVirtual: self._isVirtualAssignee(d),
      unknownInitial: String(d.assignee || '人').charAt(0),
      inputExpanded: false,
      autoFocus: false,
      rawDirty: false,
    }, function () { self._refreshSimilar(); });
  },

  // ---------- 归属记忆：只记手动点选，按 正式/演示 + familyId 隔离；失效成员忽略不报错 ----------
  _ownerMemoryKey() {
    let familyId = 'none';
    try {
      const famCtx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      familyId = famCtx.familyId || 'none';
    } catch (e) {}
    return OWNER_MEMORY_KEY_PREFIX + (this.data.demoMode ? 'demo' : 'live') + '_' + familyId;
  },

  _readOwnerMemory(names, me) {
    try {
      const val = wx.getStorageSync(this._ownerMemoryKey());
      if (!val || typeof val !== 'string') return null;
      // 成员退群/删成员/改名后记忆失效属常态边界：静默忽略回退默认「我」，绝不置 assigneeUnknown。
      if ((names || []).indexOf(val) === -1) return null;
      return val || me || null;
    } catch (e) {
      return null;
    }
  },

  _writeOwnerMemory(name) {
    if (!name) return;
    try { wx.setStorageSync(this._ownerMemoryKey(), name); } catch (e) {}
  },

  onOwnerChipTap(e) {
    const idx = parseInt(e.currentTarget.dataset.idx, 10);
    if (isNaN(idx)) return;
    const name = (this.data.memberNames || [])[idx];
    if (!name || !this.data.draft) return;
    const self = this;
    // 直达目标成员：_assignMember 处理归属同步与 only_me 隐私确认；改派实际生效后写记忆。
    this._assignMember(idx, true, function (assignedName) {
      self._writeOwnerMemory(assignedName);
    });
  },

  onOwnerAvatarError(e) {
    const idx = parseInt(e.currentTarget.dataset.idx, 10);
    const list = this.data.ownerMembers || [];
    if (isNaN(idx) || !list[idx] || !list[idx].avatarUrl) return;
    // 签名 URL 过期或对象已删：清掉该项 avatarUrl，自动回落首字色块。
    this.setData({ ['ownerMembers[' + idx + '].avatarUrl']: '' });
  },

  async _runLLM(draft, options) {
    const self = this;
    const version = this._inputVersion || 0;
    const ownerVer = this._ownerManualVersion || 0;
    const base = Object.assign({}, draft, { rawText: this.data.rawText || draft.rawText });
    if (!base.rawText) return;
    this._aiRequestVersion = version;
    this.setData({ aiBusy: true, engineLabel: '优化中…' });
    const ctx = Object.assign({}, this.aiCtx || {}, { rawText: base.rawText, now: new Date() });
    const refined = await llmEngine.refine(base, ctx, options || {});
    // 等待期间用户清空、重新输入或取消草稿，则丢弃这次模型结果。
    if (
      (self._inputVersion || 0) !== version ||
      !self.data.draft ||
      (self.data.rawText && self.data.rawText !== base.rawText)
    ) {
      // 只有当前请求自身失效时才清理 loading，不能误清新请求的状态。
      if (self._aiRequestVersion === version) {
        self._aiRequestVersion = null;
        self.setData({ aiBusy: false });
      }
      return;
    }
    if ((self._ownerManualVersion || 0) !== ownerVer && refined) {
      // 模型请求期间用户已手动改派：手动归属优先，保留负责人与流转桶不被模型覆盖。
      refined.assignee = self.data.draft.assignee;
      refined.viewType = self.data.draft.viewType;
    }
    self._applyDraft(refined);
  },

  refineWithLLM() {
    if (this.data.demoMode) {
      wx.showToast({ title: '演示模式仅用本地规则，不上传原话', icon: 'none' });
      return;
    }
    const d = this.data.draft;
    if (!d || this.data.aiBusy || this.data.parsing) return;
    this._runLLM(d, { force: true });
  },

  // 草稿阶段即做相似匹配，让用户在点保存前就能分流
  _refreshSimilar() {
    const d = this.data.draft;
    if (!d || !d.title || !d.title.trim()) {
      this.setData({ similarHint: null });
      return;
    }
    const self = this;
    const apply = function (matches) {
      const list = Array.isArray(matches) ? matches : [];
      self.setData({ similarHint: list.length ? self._decorate(list[0]) : null });
    };
    const result = store.findSimilar(d.title.trim(), d.dueAt || 0, d.visibility || '');
    if (result && typeof result.then === 'function') {
      result.then(apply).catch(function () { apply([]); });
    } else {
      apply(result);
    }
  },

  _decorate(t) {
    return {
      id: t.id, title: t.title, assignee: t.assignee, state: t.state,
      viewType: t.viewType, repeat: t.repeat, location: t.location,
      dueAt: t.dueAt,
      dueText: t.dueAt ? this._formatDue(t.dueAt) : '未设时间',
      stateText: { pending: '待处理', active: '进行中' }[t.state] || '未完成',
    };
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    const key = 'draft.' + field;
    const self = this;
    // 用户手动改地点：清掉推断标记与候选，视为显式地点。
    const patch = { [key]: e.detail.value };
    if (field === 'location') {
      patch['draft.locationInferred'] = false;
      patch['draft.locationCandidates'] = [];
      patch['draft.needsConfirm'] = (this.data.draft.needsConfirm || [])
        .filter(function (x) { return x.indexOf('地点') !== 0; });
      patch['draft.needsConfirmText'] = patch['draft.needsConfirm'].join('、');
    }
    this.setData(patch, function () {
      if (field === 'title' || field === 'location') self._refreshSimilar();
    });
  },

  // 推断候选 chip：点选即落为显式地点，清候选与标记，学校类降可见范围。
  onLocationCandidate(e) {
    const name = e.currentTarget.dataset.name;
    if (!name || !this.data.draft) return;
    const schoolWords = ['学校', '小学', '中学', '幼儿园', '托班'];
    const isSchool = schoolWords.some(function (w) { return name.indexOf(w) !== -1; });
    const nc = (this.data.draft.needsConfirm || [])
      .filter(function (x) { return x.indexOf('地点') !== 0; });
    const patch = {
      'draft.location': name,
      'draft.locationInferred': false,
      'draft.locationCandidates': [],
      'draft.needsConfirm': nc,
      'draft.needsConfirmText': nc.join('、'),
    };
    if (isSchool && this.data.draft.visibility === 'family') {
      patch['draft.visibility'] = 'core_family';
      patch['draft.visibilityLabel'] = '家人可见';
      patch['visibilityIndex'] = 1;
    }
    const self = this;
    this.setData(patch, function () { self._refreshSimilar(); });
  },

  onDueDateChange(e) {
    const d = this.data.draft;
    if (!d) return;
    const dateStr = e.detail.value;
    const hasClock = !!d.hasClock;
    const ts = due.compose(dateStr, d.dueTime || '09:00', hasClock);
    this._setDue(ts, hasClock);
  },

  onDueTimeChange(e) {
    const d = this.data.draft;
    if (!d) return;
    const dateStr = d.dueDate || due.todayStr();
    const timeStr = e.detail.value || '09:00';
    const ts = due.compose(dateStr, timeStr, true);
    this._setDue(ts, true);
  },

  clearDue() {
    if (!this.data.draft) return;
    this._setDue(0, false);
  },

  _setDue(ts, hasClock) {
    const dueText = ai.formatDue(ts, hasClock, '');
    const confirm = (this.data.draft.needsConfirm || []).filter(function (x) {
      return x !== '时间' && x !== '时间已过，确认为今天？' && x !== '解析把握较低，请核对';
    });
    const disp = due.toDueDisplay(ts, Date.now(), '', hasClock);
    const dueDisplay = disp.combo ? (disp.combo + ' ' + disp.date) : disp.date;
    this.setData({
      'draft.dueAt': ts,
      'draft.dueText': dueText,
      'draft.hasClock': hasClock,
      'draft.dueDate': due.toDateStr(ts),
      'draft.dueDateLabel': due.toDateLabel(ts),
      'draft.dueTime': due.toTimeStr(ts),
      'draft.dueDisplay': dueDisplay,
      'draft.needsConfirm': confirm,
      'draft.needsConfirmText': confirm.join('、'),
    }, () => this._refreshSimilar());
  },

  // 是否派给了未加入家庭的占位成员：优先看 assigneeId 前缀/成员表映射，再按名字兜底（占位名与真人名不重复由 RPC 保证）。
  _isVirtualAssignee(d) {
    if (!d || d.assigneeUnknown) return false;
    const aid = String(d.assigneeId || '');
    if (aid && typeof store.isVirtualOwnerId === 'function' && store.isVirtualOwnerId(aid)) return true;
    const list = this.data.ownerMembers || [];
    let i = 0;
    if (aid) {
      for (i = 0; i < list.length; i++) {
        if (list[i].id === aid) return !!list[i].isVirtual;
      }
    }
    for (i = 0; i < list.length; i++) {
      if (list[i].isVirtual && list[i].name === d.assignee) return true;
    }
    return false;
  },

  _ownerText(d, mode) {
    const negated = !!(d && d.negated);
    if (mode === 'self' && !(d && d.assigneeUnknown)) {
      return {
        result: '记在我名下，确认后直接进入「进行中」',
        button: negated ? '仍要创建' : '确认创建（我来做）',
      };
    }
    const who = (d && d.assigneeUnknown) ? '未指定家人' : ((d && d.assignee) || '家人');
    if (this._isVirtualAssignee(d)) {
      return {
        result: '先记在 ' + who + '（未加入）名下，由你跟进提醒；TA 加入后可一键认领',
        button: negated ? '仍要创建' : ('确认创建（给' + who + '）'),
      };
    }
    return {
      result: '指派给 ' + who + '，确认后进入对方「待接下」，需对方接下',
      button: negated ? '仍要创建' : ('确认创建（派给 ' + who + '）'),
    };
  },

  _syncOwnerDisplay() {
    const d = this.data.draft;
    if (!d) return;
    const text = this._ownerText(d, this.data.ownerMode);
    this.setData({
      ownerResultText: text.result,
      saveButtonText: text.button,
      assigneeVirtual: this._isVirtualAssignee(d),
    });
  },

  // 只刷新成员数组与 chips，不重跑 ai.parseText、不覆盖手动派单（防 LLM 在途覆盖由 _assignMember 的 _ownerManualVersion 负责）。
  _refreshMembersOnly(cb) {
    const self = this;
    if (typeof store.listMembers !== 'function') return;
    const seq = (this._memberRefreshSeq || 0) + 1;
    this._memberRefreshSeq = seq;
    Promise.resolve(store.listMembers()).then(function (list) {
      if (self._unloaded || self._memberRefreshSeq !== seq) return;
      const arr = Array.isArray(list) ? list : [];
      if (!arr.length && (self.data.memberNames || []).length) return; // 弱网空列表不清空已渲染成员
      const patch = {
        memberNames: arr.map(function (m) { return m.name; }),
        memberIds: arr.map(function (m) { return m.id; }),
        ownerMembers: buildOwnerMembers(arr),
      };
      const d = self.data.draft;
      if (d) {
        const idx = patch.memberNames.indexOf(d.assignee);
        if (idx >= 0) {
          patch.assigneeIndex = idx;
          patch['draft.assigneeId'] = patch.memberIds[idx] || '';
        } else if (d.assignee !== (self.meName || '我') && d.assigneeId) {
          // 原虚拟负责人已在别处被合并/删除：阻止静默保存失效 assigneeId。
          patch['draft.assigneeUnknown'] = true;
        }
      }
      self.setData(patch, function () {
        if (self.data.draft) self._syncOwnerDisplay();
        if (typeof cb === 'function') cb(arr);
      });
    }).catch(function () {});
  },

  // ---------- 添加家人半屏弹层：页内完成，绝不 wx.switchTab 跳家庭 tab（会销毁收集页草稿） ----------
  openMemberSheet() {
    if (this.data.demoMode) {
      wx.showToast({ title: '演示家庭暂不支持添加成员', icon: 'none' });
      return;
    }
    this.setData({ memberSheetOpen: true, guestName: '' });
    this._refreshInviteCode();
  },

  _refreshInviteCode() {
    const self = this;
    if (typeof store.getInviteCode !== 'function') return;
    store.getInviteCode().then(function (code) {
      if (!code || self._unloaded) return;
      self.setData({ inviteCodeText: String(code) });
    }).catch(function () {});
  },

  closeMemberSheet() {
    if (this.data.guestSubmitting) return;
    this.setData({ memberSheetOpen: false, guestName: '' });
  },

  onGuestNameInput(e) {
    const v = String((e && e.detail && e.detail.value) || '').slice(0, 12);
    this.setData({ guestName: v });
  },

  onGuestQuickTap(e) {
    const name = String((e && e.currentTarget && e.currentTarget.dataset.name) || '').trim();
    if (name) this.setData({ guestName: name });
  },

  // 方式一：建占位成员并选中派活；走 _assignMember 统一处理 only_me 隐私确认、手动版本号与归属记忆。
  submitGuestMember() {
    const self = this;
    if (this.data.guestSubmitting || this.data.demoMode) return;
    const name = String(this.data.guestName || '').trim();
    if (!name) {
      wx.showToast({ title: '请填写家人称呼', icon: 'none' });
      return;
    }
    if (name.length > 12) {
      wx.showToast({ title: '称呼请控制在 12 个字以内', icon: 'none' });
      return;
    }
    if (typeof store.addGuestMember !== 'function') {
      wx.showToast({ title: '当前版本暂不支持', icon: 'none' });
      return;
    }
    this.setData({ guestSubmitting: true });
    store.addGuestMember(name).then(function (r) {
      self.setData({ guestSubmitting: false });
      if (!r || r.error || !r.data || !r.data.id) {
        wx.showToast({ title: (r && r.error && r.error.message) || '添加失败，请重试', icon: 'none' });
        return;
      }
      self.setData({ memberSheetOpen: false, guestName: '' });
      self._refreshMembersOnly(function () {
        const ids = self.data.memberIds || [];
        const names = self.data.memberNames || [];
        let idx = ids.indexOf(r.data.id);
        if (idx < 0) idx = names.indexOf(r.data.name);
        if (idx >= 0 && self.data.draft) {
          self._assignMember(idx, true, function (assignedName) {
            self._writeOwnerMemory(assignedName);
          });
        }
      });
    }).catch(function () {
      self.setData({ guestSubmitting: false });
      wx.showToast({ title: '添加失败，请检查网络', icon: 'none' });
    });
  },

  copyMemberInvite() {
    const self = this;
    const suggest = String(this.data.guestName || '').trim() || '家人';
    const doCopy = function (code) {
      if (!code) {
        wx.showToast({ title: '邀请码暂未获取，请稍后重试', icon: 'none' });
        return;
      }
      const text = '来和我一起用「家事回声」分担家务～ 点卡片直接加入，或打开小程序 → 加入家庭，输入邀请码 ' + code + '（无字母 O、I，无数字 0、1），称呼填「' + suggest + '」。';
      wx.setClipboardData({
        data: text,
        success: function () { wx.showToast({ title: '邀请文案已复制', icon: 'success' }); },
      });
    };
    if (this.data.inviteCodeText) {
      doCopy(this.data.inviteCodeText);
      return;
    }
    if (typeof store.getInviteCode === 'function') {
      store.getInviteCode().then(function (code) {
        self.setData({ inviteCodeText: code || '' });
        doCopy(code);
      });
    }
  },

  // 微信卡片分享（必须用户点 open-type="share" 或右上角菜单触发）：直达独立承接页，绕开 setup 引导哨兵。
  onShareAppMessage() {
    let code = this.data.inviteCodeText || '';
    if (!code) {
      try {
        const ctx = typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
        code = ctx.inviteCode || '';
      } catch (e) {}
    }
    const suggest = String(this.data.guestName || '').trim();
    let path = '/pages/join/join';
    if (code) {
      path += '?inviteCode=' + encodeURIComponent(code);
      if (suggest) path += '&suggest=' + encodeURIComponent(suggest);
    }
    return { title: this.data.memberShareTitle, path: path };
  },

  // 归属变更统一入口：同步 assigneeId / viewType / 归属条回显，隐私红线不静默改可见范围。
  // onApplied(name)：改派实际生效后回调（用于胶囊手动点选时写入归属记忆）。
  _assignMember(idx, allowVisibilityPrompt, onApplied) {
    const self = this;
    const names = this.data.memberNames || [];
    const ids = this.data.memberIds || [];
    const name = names[idx];
    const d = this.data.draft;
    if (!name || !d) return;
    const me = this.meName || '我';
    const isSelf = name === me;
    const apply = function () {
      // 手动归属版本号：使在途 LLM 返回时能让位于用户刚手动改派的负责人。
      self._ownerManualVersion = (self._ownerManualVersion || 0) + 1;
      const cur = self.data.draft;
      const keepFollow = cur && cur.viewType === 'follow_up';
      const vt = keepFollow ? 'follow_up' : (isSelf ? 'todo' : 'wait_other');
      const vi = VIEWS.findIndex(function (v) { return v.key === vt; });
      self.setData({
        assigneeIndex: idx,
        ownerMode: isSelf ? 'self' : 'other',
        'draft.assignee': name,
        'draft.assigneeId': ids[idx] || '',
        'draft.assigneeUnknown': false,
        assigneeVirtual: !isSelf && (typeof store.isVirtualOwnerId === 'function' && store.isVirtualOwnerId(ids[idx])),
        'draft.viewType': vt,
        viewIndex: vi < 0 ? 0 : vi,
        'draft.viewLabel': VIEWS[vi < 0 ? 0 : vi].label,
        unknownInitial: String(name || '人').charAt(0),
      }, function () {
        self._syncOwnerDisplay();
        if (typeof onApplied === 'function') onApplied(name);
      });
    };
    if (!isSelf && allowVisibilityPrompt && d.visibility === 'only_me') {
      wx.showModal({
        title: '这条事务目前仅自己可见',
        content: '指派给家人后，对方需要看到这条事务。是否改为「家人可见」？选择「保持仅自己」则不改变可见范围。',
        confirmText: '改为家人可见',
        cancelText: '保持仅自己',
        success: function (r) {
          if (r.confirm) {
            self.setData({
              visibilityIndex: 1,
              'draft.visibility': 'core_family',
              'draft.visibilityLabel': '家人可见',
            });
          }
          apply();
        },
      });
      return;
    }
    apply();
  },

  onAssigneeChange(e) {
    const idx = parseInt(e.detail.value, 10);
    this._assignMember(idx, true);
  },

  onOwnerModeChange(e) {
    const mode = e.currentTarget.dataset.mode;
    const d = this.data.draft;
    if (!d || (mode !== 'self' && mode !== 'other')) return;
    const me = this.meName || '我';
    const names = this.data.memberNames || [];
    if (mode === 'self') {
      const idx = names.indexOf(me);
      this._assignMember(idx >= 0 ? idx : 0, false);
      return;
    }
    let idxOther = -1;
    for (let i = 0; i < names.length; i++) { if (names[i] !== me) { idxOther = i; break; } }
    if (idxOther === -1) {
      wx.showToast({ title: '还没有家人成员，请先邀请家人', icon: 'none' });
      return;
    }
    this._assignMember(idxOther, true);
  },

  onVisibilityChange(e) {
    const idx = parseInt(e.detail.value, 10);
    this.setData({
      visibilityIndex: idx,
      'draft.visibility': VISIBILITY[idx].key,
      'draft.visibilityLabel': VISIBILITY[idx].label,
    });
  },

  onViewChange(e) {
    const idx = parseInt(e.detail.value, 10);
    this.setData({
      viewIndex: idx,
      'draft.viewType': VIEWS[idx].key,
      'draft.viewLabel': VIEWS[idx].label,
    });
  },

  // ---------- 生日录入（独立入口，不碰 NLP draft） ----------
  openBirthday() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const months = [], days = [];
    for (let i = 1; i <= 12; i++) months.push(String(i));
    for (let i = 1; i <= 30; i++) days.push(String(i));
    const init = {
      eventTypeIndex: 0, eventType: 'birthday',
      nameLabel: BIRTHDAY_TYPES[0].nameLabel,
      placeholder: BIRTHDAY_TYPES[0].placeholder,
      name: '', relationIndex: 4, // 默认「朋友/闺蜜」= 最严隐私，用户可改
      sinceYear: '', // 纪念日/忌日起始年份（选填，用于「第 N 周年」）
      calendarType: 'solar', calendarIndex: 0,
      solarDate: y + '-' + m + '-' + d,
      lunarMonth: 8, lunarDay: 15, isLeapMonth: false,
      monthRange: months, dayRange: days,
      visibilityIndex: 0,
      visibilityLabels: VISIBILITY.map(function (v) { return v.label; }),
      visibilityLabel: VISIBILITY[0].label,
      visibility: VISIBILITY[0].key,
      previewText: '',
    };
    this.setData({ birthdayOpen: true, birthdayForm: init });
    this._syncBirthdayPrivacy();
  },

  closeBirthday() { this.setData({ birthdayOpen: false, birthdayForm: null }); },

  onBirthdayName(e) { this.setData({ 'birthdayForm.name': e.detail.value }); },

  // 类型 chips（四类）：切换后按类型重置默认隐私与标签/占位文案（生日仍由关系表驱动）
  onBirthdayType(e) {
    const idx = parseInt(e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.idx : '', 10);
    const t = BIRTHDAY_TYPES[idx];
    if (!t) return;
    const self = this;
    this.setData({
      'birthdayForm.eventTypeIndex': idx,
      'birthdayForm.eventType': t.key,
      'birthdayForm.nameLabel': t.nameLabel,
      'birthdayForm.placeholder': t.placeholder,
      'birthdayForm.sinceYear': '',
    }, function () { self._syncBirthdayPrivacy(); });
  },

  // 起始年份只留数字，最多 4 位（输入过程允许空串，保存时再校验范围）
  onBirthdaySinceYear(e) {
    const v = String(e && e.detail ? e.detail.value : '').replace(/\D/g, '').slice(0, 4);
    this.setData({ 'birthdayForm.sinceYear': v });
  },

  onBirthdayRelation(e) {
    const idx = parseInt(e.detail.value, 10);
    this.setData({ 'birthdayForm.relationIndex': idx }, () => this._syncBirthdayPrivacy());
  },

  onBirthdayCalendar(e) {
    const idx = parseInt(e.detail.value, 10);
    const self = this;
    this.setData({ 'birthdayForm.calendarIndex': idx, 'birthdayForm.calendarType': idx === 1 ? 'lunar' : 'solar' }, function () {
      self._syncBirthdayPreview();
    });
  },

  onBirthdaySolarDate(e) { this.setData({ 'birthdayForm.solarDate': e.detail.value }); },

  onBirthdayLunarMonth(e) {
    const self = this;
    this.setData({ 'birthdayForm.lunarMonth': parseInt(e.detail.value, 10) + 1 }, function () { self._syncBirthdayPreview(); });
  },

  onBirthdayLunarDay(e) {
    const self = this;
    this.setData({ 'birthdayForm.lunarDay': parseInt(e.detail.value, 10) + 1 }, function () { self._syncBirthdayPreview(); });
  },

  onBirthdayLeap(e) {
    const self = this;
    this.setData({ 'birthdayForm.isLeapMonth': !!e.detail.value }, function () { self._syncBirthdayPreview(); });
  },

  onBirthdayVisibility(e) {
    const idx = parseInt(e.detail.value, 10);
    this.setData({
      'birthdayForm.visibilityIndex': idx,
      'birthdayForm.visibility': VISIBILITY[idx].key,
      'birthdayForm.visibilityLabel': VISIBILITY[idx].label,
    });
  },

  // 关系 → 默认可见性（用户仍可手改）；非生日类型走类型常量默认值，不看关系表
  _syncBirthdayPrivacy() {
    const f = this.data.birthdayForm;
    if (!f) return;
    const type = BIRTHDAY_TYPES[f.eventTypeIndex] || BIRTHDAY_TYPES[0];
    if (type.key !== 'birthday') {
      const tvi = VISIBILITY.findIndex(function (v) { return v.key === type.visibility; });
      this.setData({
        'birthdayForm.visibilityIndex': tvi < 0 ? 0 : tvi,
        'birthdayForm.visibility': type.visibility,
        'birthdayForm.visibilityLabel': VISIBILITY[tvi < 0 ? 0 : tvi].label,
        'birthdayForm.privacyHint': type.hint,
      });
      return;
    }
    const rel = BIRTHDAY_RELATIONS[f.relationIndex] || BIRTHDAY_RELATIONS[6];
    const vi = VISIBILITY.findIndex(function (v) { return v.key === rel.visibility; });
    const hints = {
      self: '自己的生日默认仅自己可见，用于提醒自己准备。',
      spouse: '配偶生日提前 7 天提醒，家人可见。',
      child: '孩子生日提前 7 天提醒，家人可见、孩子有期待感。',
      parent: '父母生日提前 7 天提醒，家人可见。',
      friend: '隐私红线：朋友/闺蜜生日默认仅自己可见，不进家庭共享。',
      colleague: '同事/领导生日当天提醒，仅自己可见。',
      other: '其他关系默认仅自己可见。',
    };
    this.setData({
      'birthdayForm.visibilityIndex': vi < 0 ? 0 : vi,
      'birthdayForm.visibility': rel.visibility,
      'birthdayForm.visibilityLabel': VISIBILITY[vi < 0 ? 0 : vi].label,
      'birthdayForm.privacyHint': hints[rel.key] || hints.other,
    });
  },

  // 农历月日 → 当年公历预览（下一次生日）
  _syncBirthdayPreview() {
    const f = this.data.birthdayForm;
    if (!f || f.calendarType !== 'lunar') return;
    const now = new Date();
    let y = now.getFullYear();
    let conv = lunar.lunar2solar(y, f.lunarMonth, f.lunarDay, f.isLeapMonth);
    if (conv && (conv.cYear < y || (conv.cYear === y && new Date(conv.cYear, conv.cMonth - 1, conv.cDay).getTime() < now.getTime()))) {
      y += 1;
      conv = lunar.lunar2solar(y, f.lunarMonth, f.lunarDay, f.isLeapMonth);
    }
    const text = conv
      ? conv.cYear + '年' + conv.cMonth + '月' + conv.cDay + '日' + (f.isLeapMonth && lunar.leapMonth(y) !== f.lunarMonth ? '（该年无闰月，按平月）' : '')
      : '该年份超出 1900-2100 范围';
    this.setData({ 'birthdayForm.previewText': text });
  },

  saveBirthday() {
    const f = this.data.birthdayForm;
    if (!f) return;
    const type = BIRTHDAY_TYPES[f.eventTypeIndex] || BIRTHDAY_TYPES[0];
    const isBirthday = type.key === 'birthday';
    const name = String(f.name || '').trim();
    if (!name) { wx.showToast({ title: isBirthday ? '请填写是谁' : '请填写名称', icon: 'none' }); return; }

    const rel = BIRTHDAY_RELATIONS[f.relationIndex] || BIRTHDAY_RELATIONS[6];
    const advance = isBirthday ? rel.advance : type.advance;
    const isOnce = !!type.once;
    // 起始年份：仅纪念日/忌日生效，用于「第 N 周年」；非法/未填按 0（不显示周年文案）
    const sinceRaw = parseInt(f.sinceYear, 10);
    const sinceYear = (!isBirthday && !isOnce && sinceRaw >= 1900 && sinceRaw <= 2100) ? sinceRaw : 0;
    let dueAt = 0, calendarType = 'solar', lunarMonth = 0, lunarDay = 0, isLeapMonth = false, dueText = '';
    if (f.calendarType === 'lunar') {
      const now = new Date();
      let y = now.getFullYear();
      let conv = lunar.lunar2solar(y, f.lunarMonth, f.lunarDay, f.isLeapMonth);
      if (conv) {
        const curYearTs = new Date(conv.cYear, conv.cMonth - 1, conv.cDay).getTime();
        if (curYearTs < now.getTime()) { y += 1; conv = lunar.lunar2solar(y, f.lunarMonth, f.lunarDay, f.isLeapMonth); }
      }
      if (!conv) { wx.showToast({ title: '日期超出范围', icon: 'none' }); return; }
      calendarType = 'lunar'; lunarMonth = f.lunarMonth; lunarDay = f.lunarDay; isLeapMonth = f.isLeapMonth;
      dueAt = new Date(conv.cYear, conv.cMonth - 1, conv.cDay, 9, 0, 0).getTime();
      dueText = (isOnce ? '农历' : '每年农历') + f.lunarMonth + '月' + f.lunarDay + '日';
    } else {
      if (!f.solarDate) { wx.showToast({ title: isBirthday ? '请选择公历生日' : '请选择公历日期', icon: 'none' }); return; }
      // picker 返回值固定为 YYYY-MM-DD（旧实现误把年份当下标当「日」用，导致生日日期溢出，
      // 2027-01-01 重要日子泛化排查时一并修正）：parts = [年, 月, 日]
      const parts = String(f.solarDate).split('-').map(Number);
      const py = parts[0], pm = parts[1], pd = parts[2];
      if (!(py >= 1900 && py <= 2100 && pm >= 1 && pm <= 12 && pd >= 1 && pd <= 31)) {
        wx.showToast({ title: '请选择日期', icon: 'none' }); return;
      }
      if (isOnce) {
        // 一次性里程碑：按所选日期的完整年月日，不滚动到明年、不按年循环
        dueAt = new Date(py, pm - 1, pd, 9, 0, 0).getTime();
        dueText = py + '年' + pm + '月' + pd + '日';
      } else {
        // 年度循环：用今年（若已过则明年）作为下一次投影起点，年份只对纪念日/忌日起始年有意义
        const now = new Date();
        let y = now.getFullYear();
        let ts = new Date(y, pm - 1, pd, 9, 0, 0).getTime();
        if (ts < now.getTime()) { y += 1; ts = new Date(y, pm - 1, pd, 9, 0, 0).getTime(); }
        dueAt = ts;
        dueText = '每年' + pm + '月' + pd + '日';
      }
    }

    const self = this;
    const title = isBirthday ? name + '生日' : name;
    const note = isBirthday
      ? rel.label + '生日 · 提前' + advance + '天提醒'
      : (type.label + ' · ' + (advance > 0 ? '提前' + advance + '天提醒' : '当天提醒') + (isOnce ? ' · 一次性' : ''));
    taskStore.create({
      title: title,
      note: note,
      assignee: this.meName || '我',
      visibility: f.visibility,
      viewType: 'todo',
      state: 'active',
      dueAt: dueAt,
      dueText: dueText,
      repeat: isOnce ? '' : '每年',
      calendarType: calendarType,
      lunarMonth: lunarMonth,
      lunarDay: lunarDay,
      isLeapMonth: isLeapMonth,
      relation: isBirthday ? rel.key : '',
      advanceDays: advance,
      // 家庭档案 P1：提前 N 天真正驱动提醒排期（原仅展示不生效）
      remind: remind.buildLeadRemind(advance),
      // 家庭档案 P0：生日识别键（档案生日列表只认 kind='birthday'）+ 云端可持久化的元数据
      // 重要日子泛化：kind 保持 'birthday' 不变（零迁移），类型记在 meta.eventType，缺省=birthday
      kind: 'birthday',
      meta: {
        eventType: type.key,
        relation: isBirthday ? rel.key : '',
        calendarType: calendarType,
        lunarMonth: lunarMonth,
        lunarDay: lunarDay,
        isLeapMonth: isLeapMonth,
        advanceDays: advance,
        sinceYear: sinceYear,
        oneTime: isOnce,
      },
      rawText: '',
    }).then(function (result) {
      if (result.error) { wx.showToast({ title: '保存失败', icon: 'none' }); return; }
      wx.showToast({ title: isBirthday ? '生日提醒已保存' : '已保存', icon: 'success' });
      self.closeBirthday();
      // 带参直达（来自档案页）：保存成功自动返回上一页，档案页 onShow 重新拉列表刷新
      if (self._birthdayFromArchive && typeof wx.navigateBack === 'function') {
        setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 400);
      }
    });
  },

  cancelDraft() {
    // 放弃草稿：保留原话带回展开输入态；作废未完成的解析定时器，避免旧解析把放弃的草稿复活。
    this._featureDraftTrigger = false;
    this._inputVersion = (this._inputVersion || 0) + 1;
    this._aiRequestVersion = null;
    if (this._parseTimer) {
      clearTimeout(this._parseTimer);
      this._parseTimer = null;
    }
    const raw = this.data.rawText || (this.data.draft && this.data.draft.rawText) || '';
    this._lastParsedRaw = '';
    this.setData({
      draft: null, similarHint: null, dupExisting: null,
      rawText: raw, inputExpanded: true, rawDirty: false, autoFocus: false,
      parsing: false, aiBusy: false, engineLabel: '',
      ownerMode: 'self', ownerResultText: '记在我名下，确认后直接进入「进行中」', saveButtonText: '',
    });
  },

  // 底部吸底唯一主按钮：脏原话只重整理不保存（不触发订阅授权与写库），干净态走原 confirmSave。
  onMainAction() {
    if (this.data.rawDirty) {
      this.parse();
      return;
    }
    this.confirmSave();
  },

  confirmSave() {
    // P1：订阅授权必须在用户 tap 同步栈内触发，结果缓存到实例供保存成功后消费。
    this._authPromise = push.requestAuth();
    this._saveDraft(false);
  },

  // force=true 仅用于用户在同标题提示中点击「仍要创建」后。
  _saveDraft(force) {
    const d = this.data.draft;
    if (!d || !d.title || !d.title.trim()) {
      wx.showToast({ title: '事项不能为空', icon: 'none' });
      return;
    }
    const names = this.data.memberNames || [];
    const ids = this.data.memberIds || [];
    const isSelf = this.data.ownerMode === 'self' && !d.assigneeUnknown;
    const owner = isSelf ? (this.meName || '我') : (d.assignee || this.meName || '我');
    const ownerIdx = names.indexOf(owner);
    // P2 草稿负责人不在当前家庭成员中：禁止兜底绑成「我」或落无主任务而让 viewType/state 打架，
    // 必须显式改派给家庭成员或改为「我来做」。同时防御 assigneeUnknown 标记缺失的绕过路径。
    if (d.assigneeUnknown || (!isSelf && ownerIdx === -1)) {
      const self = this;
      wx.showModal({
        title: '负责人不在家庭成员中',
        content: '「' + (d.assignee || '未指定') + '」不是当前家庭角色，请改派给家庭成员，或改为「我来做」。',
        confirmText: '改为我来做',
        cancelText: '返回修改',
        success: function (r) {
          if (r.confirm) self.onOwnerModeChange({ currentTarget: { dataset: { mode: 'self' } } });
        },
      });
      return;
    }
    if (this._saving) return;
    this._saving = true;
    const self = this;
    const selfIdx = names.indexOf(this.meName || '我');
    const assigneeId = isSelf
      ? (ids[selfIdx >= 0 ? selfIdx : 0] || '')
      : (d.assigneeId || (ownerIdx >= 0 ? ids[ownerIdx] : ''));
    // viewType 与 state 双轨一致：follow_up 人工标记保留，其余按归属归一化。
    const vt = d.viewType === 'follow_up'
      ? 'follow_up'
      : (isSelf ? 'todo' : 'wait_other');
    // 重要日子（NLP 识别纪念日/忌日）：落库为档案 kind='birthday'，每年提醒、默认仅自己；
    // 纪念日提前 3 天，忌日当天；sinceYear 来自原话年份（如「2018年5月20日 结婚纪念日」）。
    const evType = (d.eventType === 'anniversary' || d.eventType === 'memorial') ? d.eventType : '';
    const evAdvance = evType === 'anniversary' ? 3 : 0;
    const finalRepeat = evType ? '每年' : (d.repeat || '');
    const evMeta = evType ? {
      eventType: evType,
      relation: '',
      calendarType: 'solar',
      lunarMonth: 0,
      lunarDay: 0,
      isLeapMonth: false,
      advanceDays: evAdvance,
      sinceYear: Number(d.sinceYear) || 0,
      oneTime: false,
    } : {};
    const demo = store.isDemoMode();
    taskStore.create({
      title: d.title.trim(),
      // 保存前再从备注剥离金额（标题已在解析层剥离），避免金额随云端同步
      note: amountEngine.stripAmount(d.note || ''),
      location: d.location || '',
      assignee: owner,
      assigneeId: assigneeId,
      visibility: evType ? 'only_me' : (d.visibility === 'family' ? 'core_family' : d.visibility),
      viewType: vt,
      // 自己给自己建的事直接进入「进行中」，跳过「接下」这一步。
      state: isSelf ? 'active' : 'pending',
      dueAt: d.dueAt || 0,
      dueText: d.dueText || '',
      repeat: finalRepeat,
      // 结构化周期规则（JSON 字符串，随 repeat_rule 上云）；金额绝不进云端字段
      repeatRule: finalRepeat ? JSON.stringify(repeatEngine.parseRepeatRule(finalRepeat, d.dueAt)) : '',
      rawText: d.rawText,
      kind: evType ? 'birthday' : '',
      meta: evMeta,
      advanceDays: evType ? evAdvance : 0,
      // 重要日子按提前量排期（与记个日子弹层同口径）；普通事务不传，走默认场景模板
      remind: evType ? remind.buildLeadRemind(evAdvance) : undefined,
      force: force,
    }).then(function (result) {
      self._saving = false;
      if (result && result.data && result.data.conflict) {
        self._showDuplicatePrompt(self._decorate(result.data.existing));
        return;
      }
      // 无 error 但也没有 data 时属「假成功」，不得弹「已创建事务」再跳详情。
      const createdId = result && result.data && result.data.id != null
        ? String(result.data.id) : '';
      if ((result && result.error) || !createdId || createdId === 'undefined') {
        if (result && result.error && typeof store.guardError === 'function') {
          store.guardError(result.error);
        }
        wx.showToast({ title: '保存失败', icon: 'none' });
        return;
      }
      // 金额只存本机：不随 tasks 入库/上云；标题与备注已在解析层剥离数字。
      if (d.amount > 0) taskAmount.setAmount(createdId, d.amount, createdId);
      // 引导完成锚点：第一条「真实」事务创建成功。演示模式不计入，
      // 保证退出演示后引导卡仍在。
      if (!demo) store.markGuideDone();
      // P1：订阅成功后同步提醒计划到云端（异步，不阻塞跳转；仅正式模式）。
      if (!demo && self._authPromise) {
        self._authPromise.then(function (agreed) {
          if (!agreed) return null;
          return push.syncTaskPlans(result.data, remind);
        }).catch(function () {});
      }
      self._authPromise = null;
      // P2 B2：确认入库后回写 chat_drafts.status='confirmed'，bot 不补发客服消息。
      if (self._p2DraftId && self._p2UnionId) {
        Promise.resolve(p2Client.confirmDraft(self._p2DraftId, self._p2UnionId)).catch(function () {});
        self._p2DraftId = '';
      }
      // 草稿已落库：清空表单，避免从详情页删除后返回时残留「幽灵草稿」，
      // 也让连续记账从空白开始，避免新内容被误追加到旧句尾。
      self._featureDraftTrigger = false;
      self.setData({
        draft: null, similarHint: null, dupExisting: null, rawText: '',
        inputExpanded: false, rawDirty: false,
        ownerMode: 'self', ownerResultText: '记在我名下，确认后直接进入「进行中」', saveButtonText: '',
      });
      wx.showToast({
        title: demo ? '已创建（演示数据不保留）' : '已创建事务',
        icon: 'success',
      });
      // redirectTo 用详情页替换创建页：返回时直达来源 tab 页并恢复底部导航，
      // 不再停在草稿已清空的空白创建页上让用户多点一次返回。
      // 句柄需保存，供 onUnload 清理掉这段 500ms 的跳转窗口。
      if (self._jumpTimer) clearTimeout(self._jumpTimer);
      self._jumpTimer = setTimeout(function () {
        self._jumpTimer = null;
        wx.redirectTo({
          url: '/pages/detail/detail?id=' + encodeURIComponent(createdId),
          // 跳转失败时草稿已清空，停在创建页会让用户以为没保存成功，
          // 兜底直接回今日页（事务已入库，首页列表可见）。
          fail: function () { wx.switchTab({ url: '/pages/index/index' }); },
        });
      }, 500);
    }).catch(function () {
      self._saving = false;
      wx.showToast({ title: '保存失败', icon: 'none' });
    });
  },

  _showDuplicatePrompt(existing) {
    this.setData({ dupExisting: existing });
  },

  _formatDue(ts) {
    const d = new Date(ts);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  },

  viewExisting() {
    const id = this.data.dupExisting && this.data.dupExisting.id;
    this.setData({ dupExisting: null, draft: null, similarHint: null });
    if (id) wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  viewSimilar() {
    const id = this.data.similarHint && this.data.similarHint.id;
    if (id) wx.navigateTo({ url: '/pages/detail/detail?id=' + id });
  },

  closeDup() { this.setData({ dupExisting: null }); },

  forceCreate() {
    this.setData({ dupExisting: null });
    this._authPromise = this._authPromise || push.requestAuth();
    this._saveDraft(true);
  },

  // 二级页不渲染原生 tabBar，此入口是页内主动导航的唯一出口。
  // switchTab 会关闭创建页，未落库的草稿随之丢弃，与系统左上角返回语义一致。
  goHome() { wx.switchTab({ url: '/pages/index/index' }); },

  noop() {},

  // 用户在 500ms 跳转窗口内手动返回时，创建页已卸载但定时器仍会执行，
  // 会在来源 tab 页上凭空再压一层详情页。此处必须清掉。
  onUnload() {
    this._unloaded = true;
    this._inputVersion = (this._inputVersion || 0) + 1;
    this._aiRequestVersion = null;
    if (this._parseTimer) {
      clearTimeout(this._parseTimer);
      this._parseTimer = null;
    }
    if (this._jumpTimer) {
      clearTimeout(this._jumpTimer);
      this._jumpTimer = null;
    }
  },
});
