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

  const receipts = [];
  const detail = makePage(detailDef);
  detail._completeWithRepeat = function (receipt) { receipts.push(receipt); };

  detail.complete();
  const modal = calls.modal[calls.modal.length - 1];
  ok(modal.content === '' && modal.editable === true && modal.placeholderText.indexOf('可不填') !== -1,
    'DONE-01 完成事务默认值为空且提示使用 placeholder', modal);

  modalHandler = function (o) { o.success({ confirm: true, content: '   ' }); };
  detail.complete();
  ok(receipts[receipts.length - 1] === '已完成', 'DONE-02 回执留空确认默认记录已完成');

  modalHandler = function (o) { o.success({ confirm: true, content: '已缴清' }); };
  detail.complete();
  ok(receipts[receipts.length - 1] === '已缴清', 'DONE-03 回执有值时精确记录');

  const beforeCancel = receipts.length;
  modalHandler = function (o) { o.success({ confirm: false, cancel: true }); };
  detail.complete();
  ok(receipts.length === beforeCancel, 'DONE-04 取消完成不写入回执');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error(err);
  process.exit(1);
});
