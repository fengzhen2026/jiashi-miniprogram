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

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})();
