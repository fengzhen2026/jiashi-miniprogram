// 回归：收集页一键清空、异步请求作废、完成事务回执占位提示
// 运行：node _test_clear_input.js
const path = require('path');
const fs = require('fs');
const Module = require('module');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) {
    pass++;
    console.log('PASS  ' + name);
  } else {
    fail++;
    console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : ''));
  }
}
function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

const appDir = __dirname;
const calls = { modal: [], toast: [] };
let modalHandler = null;
let refineImpl = function () { return Promise.resolve({}); };

global.wx = {
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function (o) { calls.toast.push(o.title); },
  showModal: function (o) {
    calls.modal.push(o);
    if (modalHandler) modalHandler(o);
  },
  navigateTo: function () {},
  redirectTo: function () {},
  switchTab: function () {},
  navigateBack: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  showActionSheet: function () {},
};

const storeStub = {
  isDemoMode: function () { return false; },
  getFamilyContext: function () { return { familyId: 'f1', meId: 'u1', meName: '我' }; },
  listMembers: function () {
    return Promise.resolve([{ id: 'u1', name: '我', role: '管理员', isMe: true }]);
  },
  findMemberByName: function () { return Promise.resolve('u1'); },
  findSimilar: function () { return Promise.resolve([]); },
  markGuideDone: function () {},
  createTaskStore: function () { return {}; },
};
const aiStub = {
  parseText: function (raw) {
    return {
      title: '草稿：' + raw,
      rawText: raw,
      assignee: '我',
      visibility: 'core_family',
      viewType: 'todo',
      dueAt: 0,
      dueText: '',
      needsConfirm: [],
      confidence: 1,
    };
  },
  formatDue: function () { return ''; },
};
const dueStub = {
  toDateStr: function () { return ''; },
  toDateLabel: function () { return ''; },
  toTimeStr: function () { return ''; },
  probeHasClock: function () { return false; },
  // collect._applyDraft/_setDue 现会调用 toDueDisplay 生成展示串；本测试只关心清理逻辑，
  // 返回与真实结构一致的空对象即可，不参与断言。
  toDueDisplay: function () { return { rel: '', week: '', date: '', combo: '' }; },
};
const llmStub = {
  shouldRefine: function () { return false; },
  refine: function (draft, ctx, options) { return refineImpl(draft, ctx, options); },
};

function stubModule(relativePath, exports) {
  const filename = require.resolve(path.join(appDir, relativePath));
  const mod = new Module(filename);
  mod.filename = filename;
  mod.loaded = true;
  mod.exports = exports;
  require.cache[filename] = mod;
}

stubModule('utils/store.js', storeStub);
stubModule('utils/ai.js', aiStub);
stubModule('utils/due.js', dueStub);
stubModule('utils/llm-engine.js', llmStub);

function makePage(def) {
  const page = Object.assign({}, def);
  page.data = JSON.parse(JSON.stringify(def.data || {}));
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (key) {
      const keys = key.split('.');
      let obj = this.data;
      for (let i = 0; i < keys.length - 1; i++) {
        if (!obj[keys[i]]) obj[keys[i]] = {};
        obj = obj[keys[i]];
      }
      obj[keys[keys.length - 1]] = patch[key];
    }, this);
    if (cb) cb.call(this);
  };
  return page;
}

let collectDef = null;
global.Page = function (def) { collectDef = def; };
require(path.join(appDir, 'pages', 'collect', 'collect.js'));

let detailDef = null;
global.Page = function (def) { detailDef = def; };
require(path.join(appDir, 'pages', 'detail', 'detail.js'));

(async function () {
  const wxml = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxml'), 'utf8');
  ok(wxml.indexOf('wx:if="{{rawText}}"') !== -1 && wxml.indexOf('bindtap="clearRawText"') !== -1,
    'CLR-UI-01 输入框存在条件式清空入口');

  const page = makePage(collectDef);
  page.onLoad({ text: encodeURIComponent('首页预填内容') });
  await wait(20);
  ok(page.data.rawText === '首页预填内容', 'CLR-UI-02 首页预填仍正常带入');

  page.data.draft = { title: '旧草稿' };
  page.data.similarHint = { title: '相似事务' };
  page.data.dupExisting = { title: '重复事务' };
  page.data.engineLabel = '本地规则';
  page.data.parsing = true;
  page.data.aiBusy = true;
  page.clearRawText();
  ok(page.data.rawText === '' && page.data.draft === null && page.data.similarHint === null &&
    page.data.dupExisting === null && page.data.engineLabel === '' &&
    page.data.parsing === false && page.data.aiBusy === false,
  'CLR-UI-03 一键清空输入、草稿及关联状态');

  page.data.rawText = '旧内容';
  page.parse();
  page.clearRawText();
  await wait(180);
  ok(page.data.draft === null && page.data.rawText === '', 'CLR-ASYNC-01 清空作废延迟规则解析');

  page.data.rawText = '旧内容';
  page.parse();
  page.onInput({ detail: { value: '新内容' } });
  await wait(180);
  ok(page.data.draft === null && page.data.rawText === '新内容', 'CLR-ASYNC-02 旧解析不覆盖新输入');

  let resolveOld = null;
  refineImpl = function () {
    return new Promise(function (resolve) { resolveOld = resolve; });
  };
  page.data.rawText = '相同内容';
  page.data.draft = { title: '当前草稿', rawText: '相同内容', needsConfirm: [] };
  const pendingAfterClear = page._runLLM(page.data.draft, {});
  page.clearRawText();
  resolveOld({ title: '旧 AI 结果', rawText: '相同内容', needsConfirm: [] });
  await pendingAfterClear;
  ok(page.data.draft === null && page.data.aiBusy === false, 'CLR-ASYNC-03 清空后旧 AI 结果不回填');

  page.data.rawText = '相同内容';
  page.data.draft = { title: '第一次草稿', rawText: '相同内容', needsConfirm: [] };
  const pendingSameText = page._runLLM(page.data.draft, {});
  page.clearRawText();
  page.onInput({ detail: { value: '相同内容' } });
  page.data.draft = { title: '新草稿', rawText: '相同内容', needsConfirm: [] };
  resolveOld({ title: '旧 AI 结果', rawText: '相同内容', needsConfirm: [] });
  await pendingSameText;
  ok(page.data.draft && page.data.draft.title === '新草稿', 'CLR-ASYNC-04 相同文本重输也不被旧请求覆盖');

  let resolveA = null;
  let resolveB = null;
  refineImpl = function () {
    return new Promise(function (resolve) {
      if (!resolveA) resolveA = resolve;
      else resolveB = resolve;
    });
  };
  page.data.rawText = '并发内容';
  page.data.draft = { title: '请求 A 草稿', rawText: '并发内容', needsConfirm: [] };
  const pendingA = page._runLLM(page.data.draft, {});
  page.clearRawText();
  page.onInput({ detail: { value: '并发内容' } });
  page.data.draft = { title: '请求 B 草稿', rawText: '并发内容', needsConfirm: [] };
  const pendingB = page._runLLM(page.data.draft, {});
  resolveA({ title: '旧 AI 结果', rawText: '并发内容', needsConfirm: [] });
  await pendingA;
  ok(page.data.aiBusy === true && page.data.draft.title === '请求 B 草稿',
    'CLR-ASYNC-05 旧请求不清理新请求的整理中状态');
  resolveB({
    title: '新 AI 结果', rawText: '并发内容', assignee: '我',
    visibility: 'core_family', viewType: 'todo', dueAt: 0, dueText: '',
    needsConfirm: [], confidence: 1,
  });
  await pendingB;
  ok(page.data.aiBusy === false && page.data.draft.title === '新 AI 结果',
    'CLR-ASYNC-06 新请求正常落地并结束整理中状态');

  page.data.rawText = '卸载前内容';
  page.data.draft = null;
  page.parse();
  page.onUnload();
  await wait(180);
  ok(page.data.draft === null, 'CLR-ASYNC-07 页面卸载作废未执行解析');

  // 完成回执自定义弹层：不再依赖 wx.showModal，直接驱动页面事件方法。
  const detailWxml = fs.readFileSync(path.join(appDir, 'pages', 'detail', 'detail.wxml'), 'utf8');
  ok(detailWxml.indexOf('placeholder-class="rc-placeholder"') !== -1 &&
    detailWxml.indexOf('bindtap="clearReceipt"') !== -1 &&
    detailWxml.indexOf('bindtap="pickReceipt"') !== -1,
  'DONE-UI-01 弹层含浅色 placeholder、一键清空、推荐 chip');
  ok(detailWxml.indexOf('adjust-position="false"') !== -1 &&
    detailWxml.indexOf('bindkeyboardheightchange="onKeyboardHeightChange"') !== -1 &&
    detailWxml.indexOf('rc-mask-kb') !== -1,
  'DONE-UI-02 键盘自适应：关闭系统推页、绑定高度事件、弹层底部对齐样式');

  const receipts = [];
  const detail = makePage(detailDef);
  detail._completeWithRepeat = function (receipt) { receipts.push(receipt); };

  // task 为 null（测试桩未 loadTask）时仍须安全打开，推荐回退到默认 3 项。
  const modalCountBefore = calls.modal.length;
  detail.complete();
  ok(calls.modal.length === modalCountBefore, 'DONE-01 完成事务不再调用原生 showModal');
  ok(detail.data.completeVisible === true && detail.data.receiptText === '' &&
    detail.data.receiptSuggestions.length === 3,
  'DONE-02 打开弹层输入为空、推荐默认 3 项且空 task 不崩溃', detail.data.receiptSuggestions);

  detail.onReceiptInput({ detail: { value: '   ' } });
  detail.confirmComplete();
  ok(receipts[receipts.length - 1] === '已完成', 'DONE-03 回执留空确认默认记录已完成');
  ok(detail.data.completeVisible === false && detail.data.receiptText === '' &&
    detail.data.receiptSuggestions.length === 0,
  'DONE-04 确认后关闭弹层并清空回执与推荐态');

  detail.complete();
  detail.onReceiptInput({ detail: { value: '  已缴清  ' } });
  detail.confirmComplete();
  ok(receipts[receipts.length - 1] === '已缴清', 'DONE-05 回执有值时 trim 后精确记录');

  const beforeCancel = receipts.length;
  detail.complete();
  detail.onReceiptInput({ detail: { value: '不该保存' } });
  detail.cancelComplete();
  detail.confirmComplete();
  ok(receipts.length === beforeCancel && detail.data.receiptText === '' &&
    detail.data.completeVisible === false,
  'DONE-06 取消完成不写入回执且状态清空');

  // 推荐命中、去重与上限：多组命中合并去重，固定输出 3 项。
  detail.data.task = { title: '给爸妈缴水电费', note: '顺便取回快递', rawText: '' };
  detail.complete();
  const sug = detail.data.receiptSuggestions;
  const uniq = sug.filter(function (x, i) { return sug.indexOf(x) === i; });
  ok(sug.length === 3 && uniq.length === 3 && sug[0] === '已缴清',
    'DONE-07 事务相关推荐命中优先且去重封顶 3 项', sug);

  detail.pickReceipt({ currentTarget: { dataset: { text: '已缴清' } } });
  ok(detail.data.receiptText === '已缴清', 'DONE-08 点选推荐填入输入框而非直接提交');
  detail.onReceiptInput({ detail: { value: '改成已线下付' } });
  ok(detail.data.receiptText === '改成已线下付', 'DONE-09 填入后仍可手动编辑');

  detail.clearReceipt();
  ok(detail.data.receiptText === '' && detail.data.completeVisible === true,
    'DONE-10 一键清空回执但弹层保持打开');

  // 重复确认防护：确认后弹层关闭，第二次确认须被幂等丢弃。
  detail.complete();
  const beforeRepeat = receipts.length;
  detail.confirmComplete();
  detail.confirmComplete();
  ok(receipts.length === beforeRepeat + 1, 'DONE-11 重复确认不重复写入回执');

  // 键盘自适应：弹层可见时记录键盘高度；收起归零；关闭态忽略事件。
  detail.complete();
  detail.onKeyboardHeightChange({ detail: { height: 300 } });
  ok(detail.data.keyboardHeight === 300, 'DONE-12 键盘弹起记录高度供弹层避让');
  detail.onKeyboardHeightChange({ detail: { height: 0 } });
  ok(detail.data.keyboardHeight === 0, 'DONE-13 键盘收起高度归零');
  detail.cancelComplete();
  detail.onKeyboardHeightChange({ detail: { height: 280 } });
  ok(detail.data.keyboardHeight === 0, 'DONE-14 弹层关闭后忽略键盘事件');

  // 词表扩展：取快递命中原缺口（旧表仅"取回/去取"），标签为「按这件事推荐」。
  detail.data.task = { title: '今天取快递', note: '菜鸟驿站', rawText: '今天去菜鸟驿站取一下快递' };
  detail.complete();
  ok(detail.data.receiptSuggestions[0] === '已取回',
    'DONE-15 取快递命中推荐（补全取件缺口）', detail.data.receiptSuggestions);
  ok(detail.data.receiptSuggestLabel === '按这件事推荐',
    'DONE-16 命中任务词时标签为「按这件事推荐」', detail.data.receiptSuggestLabel);
  detail.cancelComplete();

  // 回复场景不再错配到「已收到/已到账」，而是「已回复」。
  detail.data.task = { title: '回复王阿姨钢琴老师', note: '', rawText: '答应过下周回复人家' };
  detail.complete();
  ok(detail.data.receiptSuggestions.indexOf('已回复') !== -1 &&
    detail.data.receiptSuggestions.indexOf('已到账') === -1,
  'DONE-17 回复命中「已回复」且不再错配到账', detail.data.receiptSuggestions);
  detail.cancelComplete();

  // 无任务（全兜底）时标签应为「常用回执」，不谎称按这件事推荐。
  detail.data.task = null;
  detail.complete();
  ok(detail.data.receiptSuggestLabel === '常用回执',
    'DONE-18 空任务兜底标签为「常用回执」', detail.data.receiptSuggestLabel);
  ok(detail.data.receiptText === '' &&
    detail.data.receiptHint.indexOf('已按这件事预填') === -1,
  'DONE-19 未命中不预填兜底词，提示保持通用', detail.data.receiptText);
  detail.cancelComplete();

  // 自动预填：命中任务词时，输入框直接躺第一专项词，且提示明确告知是预填。
  detail.data.task = { title: '今天取快递', note: '菜鸟驿站', rawText: '' };
  detail.complete();
  ok(detail.data.receiptText === '已取回',
    'DONE-20 命中任务词时预填第一专项词', detail.data.receiptText);
  ok(detail.data.receiptHint.indexOf('已按这件事预填') !== -1,
    'DONE-21 预填时提示文案标明「已按这件事预填」', detail.data.receiptHint);

  // 预填后可覆盖：点 chip 与手动输入都切回通用提示，避免「已预填」提示残留。
  detail.pickReceipt({ currentTarget: { dataset: { text: '已领到' } } });
  ok(detail.data.receiptText === '已领到' &&
    detail.data.receiptHint.indexOf('已按这件事预填') === -1,
  'DONE-22 点 chip 覆盖预填值并切回通用提示', detail.data.receiptText);
  detail.complete_check = null;
  detail.cancelComplete();

  detail.data.task = { title: '缴水电费', note: '', rawText: '' };
  detail.complete();
  detail.onReceiptInput({ detail: { value: '已线下缴' } });
  ok(detail.data.receiptHint.indexOf('已按这件事预填') === -1,
    'DONE-23 手动编辑预填值后切回通用提示', detail.data.receiptHint);
  const beforePreset = receipts.length;
  detail.confirmComplete();
  ok(receipts[receipts.length - 1] === '已线下缴' && receipts.length === beforePreset + 1,
    'DONE-24 预填值编辑后按最终值落库', receipts[receipts.length - 1]);

  // wxml 绑定：副标题走 receiptHint，否则动态提示无法生效。
  ok(detailWxml.indexOf('{{receiptHint') !== -1,
    'DONE-25 弹层副标题绑定 receiptHint 动态提示');

  // L1/L2/L3 扩词表验收：8 条内置示例语义贴合 + 反义方向拦截 + 单组封顶。
  const seedTasks = [
    { title: '接朵朵放学', note: '实验小学门口，周四兴趣班后', rawText: '每周四下午4点半去实验小学接朵朵，让爸爸接', want: ['已接到'], ban: ['已缴清', '已就诊'] },
    { title: '预约儿童体检', note: '社区医院，带上疫苗本', rawText: '下周带朵朵去社区医院体检', want: ['已预约'], ban: ['已就诊', '已体检'] },
    { title: '等快递退款到账', note: '订单号尾号 8821，预计 3-5 天', rawText: '那件外套退款还没到', want: ['已到账'], ban: ['已寄出', '已发货'] },
    { title: '看看王阿姨推荐的钢琴老师', note: '答应过下周回复人家', rawText: '王阿姨推荐的钢琴老师，让爸爸下周问一下', want: ['已问过'], ban: ['已到账', '已寄出'] },
    { title: '交物业费', note: '已在小程序缴清', rawText: '物业费每季度交一下', want: ['已缴清'], ban: ['已寄出', '已就诊'] },
    { title: '今天取快递', note: '菜鸟驿站，凭取件码', rawText: '今天去菜鸟驿站取一下快递', want: ['已取回'], ban: ['已寄出', '已发货'] },
    { title: '交下学期校服费', note: '实验小学 · 每学期一次', rawText: '每学期去实验小学交校服费', want: ['已缴清'], ban: ['已寄出', '已报名'] },
    { title: '北京到广州的航班', note: '已识别为行程 · 请核对航班号', rawText: '明天下午3点从北京回广州的航班', want: ['已出发'], ban: ['已缴清', '已就诊'] },
  ];
  let seedOk = 0;
  seedTasks.forEach(function (item) {
    detail.data.task = item;
    detail.complete();
    const list = detail.data.receiptSuggestions;
    const good = list.length === 3 &&
      item.want.every(function (w) { return list.indexOf(w) !== -1; }) &&
      item.ban.every(function (w) { return list.indexOf(w) === -1; });
    if (good) seedOk++;
    else console.log('  [seed mismatch] ' + item.title + ' => ' + list.join(' / '));
    detail.cancelComplete();
  });
  ok(seedOk === 8, 'DONE-26 8 条内置示例语义贴合 8/8', seedOk + '/8');

  detail.data.task = { title: '等快递退款到账', note: '', rawText: '' };
  detail.complete();
  ok(detail.data.receiptSuggestions.indexOf('已到账') !== -1 &&
    detail.data.receiptSuggestions.indexOf('已寄出') === -1 &&
    detail.data.receiptSuggestions.indexOf('已发货') === -1,
  'DONE-27 退款到账拦截反义「已寄出/已发货」', detail.data.receiptSuggestions);
  detail.cancelComplete();

  detail.data.task = { title: '今天取快递', note: '', rawText: '' };
  detail.complete();
  ok(detail.data.receiptSuggestions.indexOf('已取回') !== -1 &&
    detail.data.receiptSuggestions.indexOf('已寄出') === -1,
  'DONE-28 取件拦截反义「已寄出」', detail.data.receiptSuggestions);
  detail.cancelComplete();

  detail.data.task = { title: '预约儿童体检', note: '', rawText: '' };
  detail.complete();
  ok(detail.data.receiptSuggestions.indexOf('已预约') !== -1 &&
    detail.data.receiptSuggestions.indexOf('已就诊') === -1 &&
    detail.data.receiptSuggestions.indexOf('已体检') === -1,
  'DONE-29 预约拦截结果态「已就诊/已体检」', detail.data.receiptSuggestions);
  detail.cancelComplete();

  detail.data.task = { title: '给爸妈缴水电费', note: '顺便取回快递', rawText: '' };
  detail.complete();
  const multi = detail.data.receiptSuggestions;
  ok(multi[0] === '已缴清' && multi.indexOf('已取回') !== -1 &&
    multi.filter(function (x) { return x === '已缴清' || x === '已付款'; }).length === 2,
  'DONE-30 单组≤2 且第 3 项优先取同任务其他命中组', multi);
  detail.cancelComplete();

  detail.data.task = { title: '周末买菜做饭', note: '', rawText: '' };
  detail.complete();
  ok(detail.data.receiptSuggestions.indexOf('已买好') !== -1 &&
    detail.data.receiptSuggestions.indexOf('已做好') !== -1,
  'DONE-31 L2 新增「买菜/做饭」组命中', detail.data.receiptSuggestions);
  detail.cancelComplete();

  detail.data.task = { title: '接朵朵放学', note: '', rawText: '' };
  detail.complete();
  ok(detail.data.receiptSuggestLabel === '按这件事推荐' &&
    detail.data.receiptText === '已接到',
  'DONE-32 pattern 精确组与 hasReceiptMatch 同源（标签+预填）',
  detail.data.receiptSuggestLabel + '/' + detail.data.receiptText);
  detail.cancelComplete();

  // 防回归：detail._recomputeView 内部不得引用未定义变量 self（12-25 canRemove 行笔误曾导致详情页必现「加载失败，请重试」）
  if (!storeStub.dueTextOf) storeStub.dueTextOf = function (t) { return (t && t.dueText) || ''; };
  const dPage = makePage(detailDef);
  dPage.data.meId = 'me-100';
  dPage.data.activeMemberId = 'me-100';
  dPage.data.members = [{ id: 'me-100', name: '我' }, { id: 'other-1', name: '妈妈' }];
  let recomputeErr = '';
  try {
    dPage._recomputeView({ id: 't-rec', title: '测详情视图', state: 'active', viewType: 'wait_other', visibility: 'core_family', assigneeId: 'other-1', logs: [], dueAt: 0 });
  } catch (e) { recomputeErr = String(e && e.message || e); }
  ok(recomputeErr === '' && dPage.data.canRemove === false && dPage.data.viewLabel,
    'CLR-DETAIL-01 _recomputeView 无未定义 self 引用且 canRemove 按当前 meId 计算', recomputeErr);

  dPage.data.meId = 'other-1';
  dPage._recomputeView({ id: 't-rec', title: '测详情视图', state: 'active', viewType: 'wait_other', visibility: 'core_family', assigneeId: 'other-1', logs: [], dueAt: 0 });
  ok(dPage.data.canRemove === true, 'CLR-DETAIL-02 meId 与 assigneeId 一致时 canRemove=true（确认未读错上下文）');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error(err);
  process.exit(1);
});
