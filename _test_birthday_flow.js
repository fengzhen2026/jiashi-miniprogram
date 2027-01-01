// 生日提醒链路定向测试（BF1-BF10）
// 验证：事务落盘生日字段、关系→隐私/提醒强度映射、农历字段传递、公历零回归。
// 运行目录无关：脚本内使用相对路径读取 pages/，固定到脚本所在目录（2026-12-31 全量回归修复）
process.chdir(__dirname);
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showToast: () => {},
};

// 捕获 Page 定义
let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/collect/collect.js');
const localStore = require('./utils/local-store');
const calendar = require('./utils/calendar');
const lunar = require('./utils/lunar');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
}

// 构造 collect 页面实例
function newPage() {
  const p = Object.create(pageDef);
  p.data = JSON.parse(JSON.stringify(pageDef.data));
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (key) {
      const val = patch[key];
      const parts = key.split('.');
      if (parts.length === 1) { p.data[key] = val; return; }
      let o = p.data;
      for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
      o[parts[parts.length - 1]] = val;
    });
    if (cb) cb();
  };
  return p;
}

// BF1 入口存在
ok(typeof pageDef.openBirthday === 'function' && typeof pageDef.saveBirthday === 'function',
  'BF1 生日入口与保存方法已接线');

// BF2 打开弹层初始化
const p = newPage();
p.openBirthday();
ok(p.data.birthdayOpen && p.data.birthdayForm && p.data.birthdayForm.relationIndex === 4,
  'BF2 弹层初始化，默认关系=朋友(最严隐私)', p.data.birthdayForm && p.data.birthdayForm.relationIndex);

// BF2b 类型 chips 四类：默认类型=生日 + chips 数据四类
ok(p.data.birthdayForm.eventType === 'birthday' && p.data.birthdayForm.eventTypeIndex === 0
  && p.data.birthdayForm.nameLabel === '是谁',
  'BF2b 默认类型=生日（nameLabel=是谁）', p.data.birthdayForm && { t: p.data.birthdayForm.eventType, l: p.data.birthdayForm.nameLabel });
ok(Array.isArray(p.data.birthdayTypes) && p.data.birthdayTypes.length === 4
  && p.data.birthdayTypes.map(function (t) { return t.label; }).join('/') === '生日/纪念日/忌日/里程碑',
  'BF2c 类型 chips 四类（生日/纪念日/忌日/里程碑）', p.data.birthdayTypes);

// BF3-BF5 关系→隐私映射
const relMap = [
  { idx: 0, want: 'only_me' }, { idx: 1, want: 'core_family' }, { idx: 2, want: 'core_family' },
  { idx: 3, want: 'core_family' }, { idx: 4, want: 'only_me' }, { idx: 5, want: 'only_me' },
];
relMap.forEach(function (r, i) {
  p.onBirthdayRelation({ detail: { value: String(r.idx) } });
  ok(p.data.birthdayForm.visibility === r.want,
    'BF3.' + i + ' 关系idx=' + r.idx + ' → 可见性=' + r.want, p.data.birthdayForm.visibility);
});

// BF6 关系→提醒强度（advanceDays 从常量派生）
const relConst = require('fs').readFileSync('./pages/collect/collect.js', 'utf8');
ok(/spouse[^\n]*advance:\s*7/.test(relConst) && /friend[^\n]*advance:\s*3/.test(relConst),
  'BF6 配偶提前7天/朋友提前3天已定义');

// BF12 类型 chips 四类切换：非生日不看关系表、默认仅自己；切回生日恢复关系派生
p.onBirthdayRelation({ detail: { value: '1' } }); // 配偶 → core_family
p.onBirthdayType({ currentTarget: { dataset: { idx: 1 } } });
ok(p.data.birthdayForm.eventType === 'anniversary' && p.data.birthdayForm.visibility === 'only_me'
  && /提前 3 天/.test(p.data.birthdayForm.privacyHint) && p.data.birthdayForm.nameLabel === '名称'
  && /结婚纪念日/.test(p.data.birthdayForm.placeholder),
  'BF12.0 切纪念日：仅自己+提前3天+名称标签/占位', { v: p.data.birthdayForm.visibility, h: p.data.birthdayForm.privacyHint, pl: p.data.birthdayForm.placeholder });
p.onBirthdayType({ currentTarget: { dataset: { idx: 2 } } });
ok(p.data.birthdayForm.eventType === 'memorial' && p.data.birthdayForm.visibility === 'only_me'
  && /当天/.test(p.data.birthdayForm.privacyHint) && /忌日/.test(p.data.birthdayForm.placeholder),
  'BF12.1 切忌日：仅自己+当天提醒', { v: p.data.birthdayForm.visibility, h: p.data.birthdayForm.privacyHint });
p.onBirthdayType({ currentTarget: { dataset: { idx: 3 } } });
ok(p.data.birthdayForm.eventType === 'other' && p.data.birthdayForm.visibility === 'only_me'
  && /当天/.test(p.data.birthdayForm.privacyHint),
  'BF12.2 切里程碑：仅自己+当天提醒', { v: p.data.birthdayForm.visibility, h: p.data.birthdayForm.privacyHint });
p.onBirthdayType({ currentTarget: { dataset: { idx: 0 } } });
ok(p.data.birthdayForm.eventType === 'birthday' && p.data.birthdayForm.visibility === 'core_family'
  && p.data.birthdayForm.nameLabel === '是谁',
  'BF12.3 切回生日：关系派生恢复（配偶→core_family）', { v: p.data.birthdayForm.visibility, t: p.data.birthdayForm.eventType });

// BF7-BF10 事务落盘字段（async：store.create 返回 Promise）
(async function () {
  const ts = localStore.createTaskStore();
  const dueAt = new Date(2027, 7, 10, 9, 0, 0).getTime();
  const created = await ts.create({
    title: '朵朵生日', note: '孩子生日 · 提前7天提醒', visibility: 'family',
    viewType: 'todo', state: 'active', dueAt: dueAt, dueText: '每年8月10日',
    repeat: '每年', calendarType: 'solar', lunarMonth: 0, lunarDay: 0,
    isLeapMonth: false, relation: 'child', advanceDays: 7,
  });
  ok(!created.error && created.data && created.data.calendarType === 'solar',
    'BF7 公历生日落盘成功', created);
  ok(created.data && created.data.relation === 'child' && created.data.advanceDays === 7,
    'BF8 关系与提醒强度字段落盘', created.data && { relation: created.data.relation, advance: created.data.advanceDays });
  const list = (await ts.list()).data || [];
  const found = list.find(function (t) { return t.id === created.data.id; });
  ok(found && found.calendarType === 'solar' && found.relation === 'child',
    'BF9 生日字段可从存储读回', found && { calendarType: found.calendarType, relation: found.relation });

  // BF10 农历生日：calendar 投影用 lunarMonth/lunarDay 字段
  const lunarCreated = await ts.create({
    title: '妈妈生日', visibility: 'core_family', dueAt: new Date(2026, 8, 20, 9, 0, 0).getTime(),
    repeat: '每年', calendarType: 'lunar', lunarMonth: 8, lunarDay: 10, isLeapMonth: false,
    relation: 'parent', advanceDays: 7,
  });
  const conv = lunar.lunar2solar(2027, 8, 10, false);
  const days = calendar.expandRepeat(lunarCreated.data.dueAt, '每年', 2027, conv.cMonth, {
    calendarType: 'lunar', lunarMonth: 8, lunarDay: 10, isLeapMonth: false,
  });
  ok(days.length === 1 && days[0] === conv.cDay,
    'BF10 农历生日字段驱动跨年动态投影', { days, want: conv.cDay });

  // BF13-BF14 四类保存落盘：meta.eventType 持久化 + 生日路径回归
  mem['jiashi_mode_v1'] = 'demo'; // 让 store.createTaskStore() 走 local-store
  const p2 = newPage();
  p2.openBirthday();
  p2.onBirthdayType({ currentTarget: { dataset: { idx: 1 } } });
  p2.onBirthdayName({ detail: { value: '结婚纪念日' } });
  p2.saveBirthday();
  const p3 = newPage();
  p3.openBirthday();
  p3.onBirthdayName({ detail: { value: '探-小满' } });
  p3.saveBirthday();
  await new Promise(function (r) { setTimeout(r, 80); });
  const all = (await ts.list()).data || [];
  const ann = all.find(function (t) { return t.title === '结婚纪念日'; });
  ok(!!ann && ann.kind === 'birthday' && ann.repeat === '每年' && ann.meta && ann.meta.eventType === 'anniversary'
    && ann.advanceDays === 3 && ann.relation === '' && ann.visibility === 'only_me',
    'BF13 纪念日保存：eventType=anniversary/提前3天/无关系/仅自己',
    ann && { kind: ann.kind, meta: ann.meta, adv: ann.advanceDays, rel: ann.relation, vis: ann.visibility });
  const bd = all.find(function (t) { return t.title === '探-小满生日'; });
  ok(!!bd && bd.meta && bd.meta.eventType === 'birthday' && bd.relation === 'friend' && bd.advanceDays === 3,
    'BF14 生日保存回归：eventType=birthday/关系与提前量不变',
    bd && { meta: bd.meta, rel: bd.relation, adv: bd.advanceDays });

  // BF15 WXML 接线：类型 chips 绑定 + 非生日隐藏关系行
  const wxml = require('fs').readFileSync('./pages/collect/collect.wxml', 'utf8');
  ok(/bindtap="onBirthdayType"/.test(wxml)
    && /birthdayForm\.eventType === 'birthday'/.test(wxml)
    && /birthdayForm\.placeholder/.test(wxml),
    'BF15 弹层 WXML：类型 chips 接线 + 非生日隐藏关系行 + 占位动态');

  // BF16 起始年份输入：只留数字最多4位；切类型清空
  const p4 = newPage();
  p4.openBirthday();
  p4.onBirthdayType({ currentTarget: { dataset: { idx: 1 } } });
  p4.onBirthdaySinceYear({ detail: { value: '20a18x' } });
  ok(p4.data.birthdayForm.sinceYear === '2018', 'BF16a 起始年份只留数字且最多4位', p4.data.birthdayForm.sinceYear);
  p4.onBirthdayType({ currentTarget: { dataset: { idx: 2 } } });
  ok(p4.data.birthdayForm.sinceYear === '', 'BF16b 切换类型清空起始年份', p4.data.birthdayForm.sinceYear);

  // BF17 公历日期修复 + 纪念日 sinceYear 落盘（动态选未来日期，避免依赖运行日）
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtYmd(dt) { return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()); }
  const fut = new Date();
  fut.setMonth(fut.getMonth() + 3);
  fut.setDate(15);
  const ymd = fmtYmd(fut);
  const p5 = newPage();
  p5.openBirthday();
  p5.onBirthdayType({ currentTarget: { dataset: { idx: 1 } } });
  p5.onBirthdayName({ detail: { value: '结婚纪念日-带年' } });
  p5.onBirthdaySolarDate({ detail: { value: ymd } });
  p5.onBirthdaySinceYear({ detail: { value: '2018' } });
  p5.saveBirthday();
  await new Promise(function (r) { setTimeout(r, 80); });
  const all2 = (await ts.list()).data || [];
  const ann2 = all2.find(function (t) { return t.title === '结婚纪念日-带年'; });
  ok(!!ann2 && ann2.meta.sinceYear === 2018
    && ann2.dueAt === new Date(fut.getFullYear(), fut.getMonth(), 15, 9, 0, 0).getTime()
    && ann2.dueText === '每年' + (fut.getMonth() + 1) + '月15日'
    && ann2.repeat === '每年' && ann2.meta.eventType === 'anniversary' && ann2.meta.oneTime === false,
    'BF17 纪念日：公历日期投影正确（YYYY-MM-DD）+ sinceYear=2018 落盘',
    ann2 && { dueAt: ann2.dueAt, want: new Date(fut.getFullYear(), fut.getMonth(), 15, 9, 0, 0).getTime(), dt: ann2.dueText, meta: ann2.meta });

  // BF18 里程碑：一次性/不循环/固定完整日期（已过日期不回卷到明年）/仅自己
  const past = new Date();
  past.setDate(past.getDate() - 5);
  const p6 = newPage();
  p6.openBirthday();
  p6.onBirthdayType({ currentTarget: { dataset: { idx: 3 } } });
  p6.onBirthdayName({ detail: { value: '姐姐入学-里程碑' } });
  p6.onBirthdaySolarDate({ detail: { value: fmtYmd(past) } });
  p6.saveBirthday();
  await new Promise(function (r) { setTimeout(r, 80); });
  const all3 = (await ts.list()).data || [];
  const mile = all3.find(function (t) { return t.title === '姐姐入学-里程碑'; });
  ok(!!mile && mile.kind === 'birthday' && mile.repeat === '' && mile.meta.eventType === 'other'
    && mile.meta.oneTime === true && mile.meta.sinceYear === 0
    && mile.dueAt === new Date(past.getFullYear(), past.getMonth(), past.getDate(), 9, 0, 0).getTime()
    && mile.dueText === past.getFullYear() + '年' + (past.getMonth() + 1) + '月' + past.getDate() + '日'
    && mile.visibility === 'only_me' && mile.advanceDays === 0 && /一次性/.test(mile.note || ''),
    'BF18 里程碑：一次性/不循环/固定完整日期/仅自己', mile && { repeat: mile.repeat, meta: mile.meta, dueAt: mile.dueAt, dt: mile.dueText, note: mile.note });

  // BF19 普通生日日期回归：YYYY-MM-DD 的月日投影到未来（修复旧实现把年份当日的缺陷）
  const p7 = newPage();
  p7.openBirthday();
  p7.onBirthdayName({ detail: { value: '探-日期回归' } });
  p7.onBirthdaySolarDate({ detail: { value: ymd } });
  p7.saveBirthday();
  await new Promise(function (r) { setTimeout(r, 80); });
  const all4 = (await ts.list()).data || [];
  const bd2 = all4.find(function (t) { return t.title === '探-日期回归生日'; });
  ok(!!bd2 && bd2.dueAt === new Date(fut.getFullYear(), fut.getMonth(), 15, 9, 0, 0).getTime()
    && bd2.repeat === '每年' && bd2.dueText === '每年' + (fut.getMonth() + 1) + '月15日',
    'BF19 生日公历日期投影正确（不再把年份当日用）', bd2 && { dueAt: bd2.dueAt, dt: bd2.dueText });

  // BF20 WXML：起始年份输入接线
  ok(/onBirthdaySinceYear/.test(wxml) && /birthdayForm\.sinceYear/.test(wxml),
    'BF20 弹层 WXML：起始年份输入已接线');

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})();
