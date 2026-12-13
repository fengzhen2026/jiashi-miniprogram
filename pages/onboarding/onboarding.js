// 家序 · 首启欢迎屏 + 存量示例迁移
// 首次启动只做一次二选一：演示模式（本地示例数据，免登录）/ 正式模式（云端，登录建家庭）。
// DEMO_MODE_ENABLED=false 时跳过欢迎屏直接进正式模式。不自动删除任何存量数据。

const store = require('../../utils/store');
const config = require('../../utils/config');
const ai = require('../../utils/ai');

function typeLabel(type) {
  return type === 'task' ? '事务' : (type === 'member' ? '成员' : '记忆');
}

// 能力卡用真实解析器现场试算：卡片上显示的识别结果不是写死的文案，
// 改了引擎规则后这里会同步变化，避免欢迎屏与实际能力脱节。
const ABILITY_CTX = {
  members: [
    { name: '妈妈', aliases: [] },
    { name: '爸爸', aliases: [] },
    { name: '朵朵', aliases: [] },
  ],
  me: { name: '妈妈' },
};
// 能力域角标：让用户横滑时感知场景归属，不必读完标题才知道这是哪一类能力。
const DOMAIN_LABEL = { log: '记录', flow: '流转', memory: '记忆' };
// 9 张卡按「发生频率 × 痛点 × 能力密度」排序：前 4 张 conf 1.0/0.8 且一张多能力，
// 缴费单独置第 9 张（高频但引擎只解析出日期，放末位不挤占前屏信息密度）。
const ABILITY_ITEMS = [
  { no: '01', domain: 'flow', title: '接娃不忘，还能交办', desc: '时间、地点、交给谁一句话说清，周期接娃自动排期。', sample: '每周四下午4点半去实验小学接朵朵，让爸爸接' },
  { no: '02', domain: 'log', title: '带娃看病，记得准', desc: '「带朵朵去」「下周三」自动拆成负责人和时间。', sample: '下周三带朵朵去医院看牙' },
  { no: '03', domain: 'memory', title: '隐私自动分级', desc: '体检报告这类敏感事默认只有自己可见，不用手动设。', sample: '下周三去医院拿我的体检报告' },
  { no: '04', domain: 'log', title: '出行一句话拆好', desc: '出发地、到达地、中文时刻从一句话里拆成行程。', sample: '后天早上七点半从北京飞广州的航班' },
  { no: '05', domain: 'log', title: '取件顺手记', desc: '哪天、去哪取，说出来就记好，不用打开备忘录。', sample: '周六下午去菜鸟驿站取快递' },
  { no: '06', domain: 'flow', title: '要问要催，单独成桶', desc: '要问、要催、要回复的事进入「需跟进」，和自己的待办分开。', sample: '让爸爸下周问一下钢琴老师的情况' },
  { no: '07', domain: 'log', title: '买菜买东西，说一句', desc: '时间和地点自动拆好，家庭采购不用逐个填表。', sample: '明天去盒马买点菜' },
  { no: '08', domain: 'memory', title: '周期安排自动排', desc: '每周、每天这类重复安排自动排下一次，不用重复记。', sample: '每周六上午十点全家大扫除' },
  { no: '09', domain: 'flow', title: '缴费也能交办', desc: '学费水电费交给谁去缴，说清楚就进「等对方」。', sample: '让爸爸下周去学校交朵朵的学费' },
];
const VIEW_LABEL = { todo: '待我处理', wait_other: '等对方', follow_up: '需跟进', done: '已完成' };

function buildAbilities() {
  return ABILITY_ITEMS.map(function (item) {
    let d = null;
    try { d = ai.parseText(item.sample, ABILITY_CTX); } catch (e) { d = null; }
    const bits = [];
    if (d) {
      if (d.isTrip) bits.push('识别为行程');
      if (d.dueText) bits.push(d.dueText);
      // 语义型能力放在 location 之前：slice(0,3) 优先展示隐私/多时间/否定这类
      // 「引擎真的懂了」的信号，避免被地点/负责人挤掉后卡片名不副实。
      if (d.visibility === 'only_me') bits.push('仅自己可见');
      if (d.altTimes && d.altTimes.length) bits.push('识别到 ' + (d.altTimes.length + 1) + ' 个时间');
      if (d.negated) bits.push('提示核对' + (d.negationWord || ''));
      if (d.location) bits.push(d.location);
      if (d.assignee) bits.push('负责人 ' + d.assignee);
      if (d.repeat) bits.push(d.repeat);
      if (d.viewType && d.viewType !== 'todo') bits.push(VIEW_LABEL[d.viewType] || d.viewType);
    }
    return Object.assign({}, item, {
      domainLabel: DOMAIN_LABEL[item.domain] || '',
      result: bits.length ? bits.slice(0, 3).join(' · ') : '已拆成结构化草稿',
    });
  });
}

Page({
  data: {
    // 用 JS 字符串承载真实换行，WXML 里写 \n 只会显示字面字符
    slogan: '说过的事有人接，\n重要的人记得住，\n过去的找得回。',
    demoEnabled: config.DEMO_MODE_ENABLED,
    ready: false,        // 已引导用户直接跳走，不闪现欢迎屏
    migration: null,     // { items: [{ key, id, title, type, typeLabel, checked }] }
    checkedCount: 0,
    abilities: buildAbilities(),
  },

  onLoad() {
    if (!config.DEMO_MODE_ENABLED) {
      store.setMode('live');
      wx.reLaunch({ url: '/pages/setup/setup' });
      return;
    }
    // 已完成引导：快通道，不再展示欢迎屏。
    if (store.isOnboarded()) {
      this.routeByMode();
      return;
    }
    const m = store.migrationV2();
    const migration = (m.pending && m.items.length) ? {
      items: m.items.map(function (it) {
        return {
          key: it.type + ':' + it.id,
          id: it.id,
          title: it.title,
          type: it.type,
          typeLabel: typeLabel(it.type),
          checked: true,
        };
      }),
    } : null;
    this.setData({
      ready: true,
      migration: migration,
      checkedCount: migration ? migration.items.length : 0,
    });
  },

  routeByMode() {
    // 演示模式直接进示例首页；正式模式若未登录，由首页 guardError 自动引导到 setup。
    wx.reLaunch({ url: '/pages/index/index' });
  },

  enter(mode) {
    const target = (mode === 'demo' && config.DEMO_MODE_ENABLED) ? 'demo' : 'live';
    store.setMode(target);
    store.resetGuide();
    store.markOnboarded();
    if (target === 'demo') {
      store.seedDemo();
      wx.reLaunch({ url: '/pages/index/index' });
    } else {
      wx.reLaunch({ url: '/pages/setup/setup' });
    }
  },

  startDemo() { this.enter('demo'); },
  startLive() { this.enter('live'); },
  skip() { this.enter('live'); },

  // ---------- 存量示例：勾选清除，不自动删 ----------
  toggleMigrationItem(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const items = ((this.data.migration && this.data.migration.items) || []).slice();
    if (!items[idx]) return;
    items[idx] = Object.assign({}, items[idx], { checked: !items[idx].checked });
    const count = items.filter(function (it) { return it.checked; }).length;
    this.setData({ 'migration.items': items, checkedCount: count });
  },

  applyMigration() {
    const items = (this.data.migration && this.data.migration.items) || [];
    const picked = items.filter(function (it) { return it.checked; })
      .map(function (it) { return { id: it.id, type: it.type }; });
    store.applyMigration(picked);
    this.setData({ migration: null, checkedCount: 0 });
    wx.showToast({ title: picked.length ? '已清理 ' + picked.length + ' 条' : '已保留全部', icon: 'none' });
  },

  skipMigration() {
    store.markMigrationDone();
    this.setData({ migration: null, checkedCount: 0 });
  },
});
