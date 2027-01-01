// 家序 · 重要日子补全四项定向测试（NLP 识别纪念日 / 一次性里程碑 / 第 N 周年文案 / 忌日专属图标）
// 覆盖：ai.parseText 绝对月日与纪念日/忌日识别 · llm-engine 合并保留规则 · archive-link 类型标签/一次性判定/周年文案
//      · archive-birthday 子页渲染（图标/周年/里程碑固定日期与已过沉底） · collect._saveDraft 落库契约
// 运行：node _test_important_days.js
process.chdir(__dirname);
const fs = require('fs');
const path = require('path');
const Module = require('module');

const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showToast: () => {}, showModal: () => {}, navigateTo: () => {}, redirectTo: () => {},
  switchTab: () => {}, navigateBack: () => {}, showLoading: () => {}, hideLoading: () => {},
};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function pad2(n) { return n < 10 ? '0' + n : '' + n; }

const ai = require('./utils/ai');
const llm = require('./utils/llm-engine');
const archiveLink = require('./utils/archive-link');

// ============ 1. NLP 识别纪念日/忌日（真实 ai.parseText） ============
const fixedNow = new Date(2027, 0, 1, 10, 0, 0);
function parseAt(raw, now, members) {
  return ai.parseText(raw, { now: now || fixedNow, members: members || [], me: { id: 'u1', name: '我' } });
}
function ymd(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

const d1 = parseAt('5月20日结婚纪念日');
ok(d1.eventType === 'anniversary' && d1.title === '结婚纪念日' && d1.repeat === '每年'
  && d1.visibility === 'only_me' && d1.dueText === '每年5月20日' && d1.dueAt === new Date(2027, 4, 20, 9, 0, 0).getTime()
  && d1.sinceYear === 0,
  'NLP1 5月20日结婚纪念日 → anniversary/每年/仅自己/每年5月20日',
  { title: d1.title, ev: d1.eventType, rep: d1.repeat, vis: d1.visibility, dt: d1.dueText, dueAt: d1.dueAt });

const d2 = parseAt('每年5月20日结婚纪念日');
ok(d2.eventType === 'anniversary' && d2.title === '结婚纪念日' && d2.dueText === '每年5月20日',
  'NLP2 「每年」前缀不残留标题且不重复拼接', { title: d2.title, dt: d2.dueText });

const d3 = parseAt('2018年5月20日 结婚纪念日');
ok(d3.eventType === 'anniversary' && d3.sinceYear === 2018 && d3.title === '结婚纪念日'
  && d3.dueAt === new Date(2027, 4, 20, 9, 0, 0).getTime(),
  'NLP3 原话年份提取为 sinceYear=2018（今年已过/未过按最近一次投影）',
  { title: d3.title, since: d3.sinceYear, dueAt: ymd(d3.dueAt) });

const d4 = parseAt('3月8日 爷爷忌日');
ok(d4.eventType === 'memorial' && d4.title === '爷爷忌日' && d4.repeat === '每年'
  && d4.visibility === 'only_me' && d4.dueAt === new Date(2027, 2, 8, 9, 0, 0).getTime(),
  'NLP4 3月8日 爷爷忌日 → memorial/每年/仅自己', { title: d4.title, ev: d4.eventType, dueAt: d4.dueAt });

const d5 = parseAt('5月20日 纪念日', new Date(2027, 5, 1, 10, 0, 0));
ok(d5.eventType === 'anniversary' && ymd(d5.dueAt) === '2028-05-20' && d5.dueText === '每年5月20日',
  'NLP5 今年已过的月日滚动到明年', { dueAt: ymd(d5.dueAt), dt: d5.dueText });

const d6 = parseAt('结婚纪念日');
ok(d6.eventType === '' && d6.dueAt === 0, 'NLP6 无日期不归类（避免生成无日期纪念日）', { ev: d6.eventType, dueAt: d6.dueAt });

const d7 = parseAt('明天下午三点开会');
ok(d7.eventType === '' && d7.title === '开会' && d7.visibility === 'core_family' && d7.repeat === '',
  'NLP7 普通语句零回归', { ev: d7.eventType, title: d7.title, vis: d7.visibility });

const d8 = parseAt('每月5号交房租');
ok(d8.eventType === '' && d8.repeat === '每月' && d8.title === '交房租',
  'NLP8 「每月5号」仍按每月重复，不被显式月日吞掉', { rep: d8.repeat, title: d8.title, dt: d8.dueText });

// LLM 合并：纪念日类型/起始年/仅自己/每年 不被模型覆盖
const merged = llm._mergeModel(d1, { title: '结婚纪念日', visibility: 'core_family', repeat: '每周', timeHint: { kind: 'none' } },
  { now: fixedNow, members: [] }, 'test-model');
ok(merged.eventType === 'anniversary' && merged.visibility === 'only_me' && merged.repeat === '每年' && merged.sinceYear === 0,
  'LLM1 模型改写保留 eventType/仅自己/每年', { ev: merged.eventType, vis: merged.visibility, rep: merged.repeat });
const merged2 = llm._mergeModel(d3, { title: '结婚纪念日', visibility: 'core_family' }, { now: fixedNow, members: [] }, 'test-model');
ok(merged2.sinceYear === 2018 && merged2.eventType === 'anniversary', 'LLM2 模型改写保留 sinceYear', { since: merged2.sinceYear });

// ============ 2. archive-link：标签/一次性判定/周年文案 ============
ok(archiveLink.EVENT_TAG.memorial.icon === '🕯\uFE0F' && archiveLink.EVENT_TAG.memorial.label === '忌日',
  'LINK1 忌日专属图标 🕯️（带 VS16）');
ok(archiveLink.archiveKindTagOf({ kind: 'birthday' }) === '🎂 生日'
  && archiveLink.archiveKindTagOf({ kind: 'birthday', meta: { eventType: 'anniversary' } }) === '💐 纪念日'
  && archiveLink.archiveKindTagOf({ kind: 'birthday', meta: { eventType: 'memorial' } }) === '🕯\uFE0F 忌日'
  && archiveLink.archiveKindTagOf({ kind: 'birthday', meta: { eventType: 'other' } }) === '⭐ 里程碑',
  'LINK2 跟进页来源标按四类区分（缺省生日）');
ok(archiveLink.archiveKindTagOf({ kind: 'expire', sourceId: '1' }) === '⏰ 到期',
  'LINK3 非重要日子 kind 来源标不受影响');
ok(archiveLink.isOneTimeEvent({ kind: 'birthday', meta: { eventType: 'other' } }) === true
  && archiveLink.isOneTimeEvent({ kind: 'birthday', meta: { eventType: 'anniversary' } }) === false
  && archiveLink.isOneTimeEvent({ kind: 'birthday' }) === false
  && archiveLink.isOneTimeEvent({ kind: '', meta: { eventType: 'other' } }) === false,
  'LINK4 一次性里程碑判定：仅 kind=birthday 且 eventType=other');
ok(archiveLink.anniversaryText('anniversary', 2018, 2027) === '第 9 周年'
  && archiveLink.anniversaryText('memorial', 2020, 2027) === '第 7 周年'
  && archiveLink.anniversaryText('anniversary', 2027, 2027) === ''
  && archiveLink.anniversaryText('anniversary', 0, 2027) === ''
  && archiveLink.anniversaryText('birthday', 2018, 2027) === ''
  && archiveLink.anniversaryText('other', 2018, 2027) === ''
  && archiveLink.anniversaryText('anniversary', 2030, 2027) === '',
  'LINK5 第 N 周年文案：仅纪念日/忌日、起始年有效且 N≥1');

// ============ 3. archive-birthday 子页渲染（桩 taskStore） ============
function loadPage(relPath, stubMap) {
  const target = path.join(__dirname, relPath);
  const origLoad = Module._load;
  const prevPage = global.Page;
  let def = null;
  global.Page = (d) => { def = d; };
  Module._load = function (req, parent) {
    if (parent && parent.filename === target && Object.prototype.hasOwnProperty.call(stubMap, req)) return stubMap[req];
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(target)];
    require(target);
  } finally {
    Module._load = origLoad;
    global.Page = prevPage;
  }
  return def;
}
function instantiate(def) {
  const p = Object.create(def);
  p.data = JSON.parse(JSON.stringify(def.data));
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) { p.data[k] = patch[k]; });
    if (cb) cb();
  };
  return p;
}

const nowReal = new Date();
const baseY = nowReal.getFullYear();
const baseM = nowReal.getMonth();
const baseD = nowReal.getDate();
function tsOffset(dayOffset, hour) {
  return new Date(baseY, baseM, baseD + dayOffset, hour || 9, 0, 0).getTime();
}
function ymdLabel(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
const occYearOf = (ts) => new Date(ts).getFullYear();
const annDue = tsOffset(30);
const memDue = tsOffset(3);
const mileFutureDue = tsOffset(5);
const milePastDue = tsOffset(-5);
const bdDue = tsOffset(50);
const archiveTasks = [
  { id: 'a1', title: '结婚纪念日', kind: 'birthday', state: 'active', visibility: 'only_me', dueAt: annDue,
    repeat: '每年', meta: { eventType: 'anniversary', sinceYear: occYearOf(annDue) - 9 } },
  { id: 'm1', title: '爷爷忌日', kind: 'birthday', state: 'active', visibility: 'only_me', dueAt: memDue,
    repeat: '每年', meta: { eventType: 'memorial', sinceYear: occYearOf(memDue) - 3 } },
  { id: 'o1', title: '姐姐入学', kind: 'birthday', state: 'active', visibility: 'only_me', dueAt: mileFutureDue,
    repeat: '', meta: { eventType: 'other', oneTime: true, sinceYear: 0 } },
  { id: 'o2', title: '搬家', kind: 'birthday', state: 'active', visibility: 'only_me', dueAt: milePastDue,
    repeat: '', meta: { eventType: 'other', oneTime: true, sinceYear: 0 } },
  { id: 'b1', title: '朵朵生日', kind: 'birthday', state: 'active', visibility: 'core_family', dueAt: bdDue,
    repeat: '每年', meta: { eventType: 'birthday', relation: 'child' }, relation: 'child' },
];
const archiveStubStore = {
  createTaskStore: () => ({
    list: () => Promise.resolve({ data: archiveTasks }),
    update: (id, patch) => Promise.resolve({ data: { id: id, patch: patch } }),
  }),
};
const archiveDef = loadPage('./pages/archive-birthday/archive-birthday.js', { '../../utils/store': archiveStubStore });
const ap = instantiate(archiveDef);
ap.load();
wait(20).then(async () => {
  const rows = ap.data.list || [];
  const byTitle = {};
  rows.forEach(function (r) { byTitle[r.title] = r; });
  ok(ap.data.viewState === 'ready' && rows.length === 5, 'AB1 子页加载 5 条', { vs: ap.data.viewState, n: rows.length });

  const ann = byTitle['结婚纪念日'];
  ok(!!ann && ann.typeTag === '纪念日' && ann.annivText === '第 9 周年' && ann.icon === ''
    && ann.dateText === (new Date(annDue).getMonth() + 1) + '月' + new Date(annDue).getDate() + '日',
    'AB2 纪念日行：类型小标 + 第 9 周年 + 无专属图标', ann);
  const mem = byTitle['爷爷忌日'];
  ok(!!mem && mem.typeTag === '忌日' && mem.icon === '🕯\uFE0F' && mem.annivText === '第 3 周年',
    'AB3 忌日行：专属图标 🕯️ + 第 3 周年', mem);
  const mile = byTitle['姐姐入学'];
  ok(!!mile && mile.typeTag === '里程碑' && mile.dateText === ymdLabel(mileFutureDue)
    && mile.whenText === '还有 5 天' && mile.annivText === '' && mile.past === false && mile.soon === true,
    'AB4 里程碑行：完整年月日 / 还有 5 天 / 无周年文案', mile);
  const past = byTitle['搬家'];
  ok(!!past && past.past === true && past.whenText === '已过 5 天' && past.soon === false,
    'AB5 已过里程碑：固定日期不滚动，标注已过 N 天', past);
  const bd = byTitle['朵朵生日'];
  ok(!!bd && bd.typeTag === '' && bd.rel === '孩子' && bd.annivText === '' && bd.icon === '',
    'AB6 生日行保持原样（关系标签/无周年/无图标）', bd);
  const order = rows.map(function (r) { return r.title; });
  ok(order.indexOf('爷爷忌日') < order.indexOf('姐姐入学')
    && order.indexOf('姐姐入学') < order.indexOf('结婚纪念日')
    && order.indexOf('结婚纪念日') < order.indexOf('朵朵生日')
    && order[order.length - 1] === '搬家',
    'AB7 排序：临近升序，已过里程碑沉底', order);

  // ============ 4. collect._saveDraft：NLP 纪念日/忌日落库契约 ============
  const payloads = [];
  const collectStubMap = {
    '../../utils/store': {
      createTaskStore: () => ({
        create: (p) => { payloads.push(p); return Promise.resolve({ data: { id: 't' + payloads.length } }); },
        list: () => Promise.resolve({ data: [] }),
      }),
      isDemoMode: () => true,
      markGuideDone: () => {},
      guardError: () => {},
      getFamilyContext: () => ({ familyId: 'fam1', meId: 'u1', meName: '我' }),
    },
    '../../utils/llm-engine': { shouldRefine: () => false, refine: (b) => Promise.resolve(b) },
    '../../utils/push': { requestAuth: () => Promise.resolve(false), syncTaskPlans: () => Promise.resolve() },
    '../../utils/p2-client': { getDraft: () => Promise.resolve(null), confirmDraft: () => Promise.resolve({}) },
  };
  const collectDef = loadPage('./pages/collect/collect.js', collectStubMap);
  const cp = instantiate(collectDef);
  cp.meName = '我';
  cp.data.memberNames = ['我', '妈妈'];
  cp.data.memberIds = ['u1', 'u2'];
  cp.data.ownerMode = 'self';
  function saveDraftRaw(raw) {
    const d = parseAt(raw, fixedNow, [{ id: 'u1', name: '我' }, { id: 'u2', name: '妈妈' }]);
    d.assignee = '我';
    d.assigneeId = 'u1';
    cp.data.draft = d;
    cp._saveDraft(true);
  }
  saveDraftRaw('2018年5月20日 结婚纪念日');
  await wait(60);
  saveDraftRaw('3月8日 爷爷忌日');
  await wait(60);
  saveDraftRaw('明天下午三点开会');
  await wait(60);

  const pa = payloads[0] || {};
  ok(pa.title === '结婚纪念日' && pa.kind === 'birthday' && pa.meta && pa.meta.eventType === 'anniversary'
    && pa.meta.sinceYear === 2018 && pa.meta.advanceDays === 3 && pa.visibility === 'only_me'
    && pa.repeat === '每年' && /"yearly"/.test(pa.repeatRule || '')
    && pa.advanceDays === 3 && pa.remind && pa.remind.rules && pa.remind.rules[0].offsetMinutes === -4320
    && pa.dueAt === new Date(2027, 4, 20, 9, 0, 0).getTime(),
    'SAVE1 NLP 纪念日落库：kind=birthday/每年/yearly 规则/仅自己/提前3天/sinceYear',
    { title: pa.title, kind: pa.kind, meta: pa.meta, vis: pa.visibility, repeat: pa.repeat, rule: pa.repeatRule, remind: pa.remind });

  const pm = payloads[1] || {};
  ok(pm.title === '爷爷忌日' && pm.kind === 'birthday' && pm.meta && pm.meta.eventType === 'memorial'
    && pm.meta.advanceDays === 0 && pm.visibility === 'only_me' && pm.repeat === '每年'
    && pm.remind && pm.remind.rules && pm.remind.rules[0].offsetMinutes === 0,
    'SAVE2 NLP 忌日落库：kind=birthday/每年/当天提醒(offset 0)/仅自己',
    { title: pm.title, kind: pm.kind, meta: pm.meta, remind: pm.remind });

  const po = payloads[2] || {};
  ok(po.title === '开会' && po.kind === '' && po.repeat === '' && po.repeatRule === ''
    && po.meta && Object.keys(po.meta).length === 0 && po.remind === undefined,
    'SAVE3 普通事务零回归：kind 空/meta 空/不传 remind', { kind: po.kind, meta: po.meta, repeat: po.repeat, remind: po.remind });

  const saveSrc = fs.readFileSync('./pages/collect/collect.js', 'utf8');
  const detSrc = fs.readFileSync('./pages/detail/detail.js', 'utf8');
  const detWxml = fs.readFileSync('./pages/detail/detail.wxml', 'utf8');
  const abWxml = fs.readFileSync('./pages/archive-birthday/archive-birthday.wxml', 'utf8');
  ok(saveSrc.indexOf('d.eventType === \'anniversary\'') !== -1 && saveSrc.indexOf('store.isDemoMode()') !== -1,
    'SRC1 收集页保存接线 eventType 归一');
  ok(/isOneTimeEvent\(task\)/.test(detSrc), 'SRC2 详情页完成时对一次性里程碑不排下一次');
  ok(/annivText/.test(detWxml) && /eventIcon/.test(detWxml), 'SRC3 详情页接周年行与忌日图标');
  ok(/item\.icon \|\| item\.initial/.test(abWxml) && /item\.annivText/.test(abWxml),
    'SRC4 重要日子子页接图标与周年文案');

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
});
