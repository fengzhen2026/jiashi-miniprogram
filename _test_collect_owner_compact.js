// 收集页减负 + 归属头像小胶囊 + 归属记忆（含自称守卫）+ 防丢稿脏标记 + 顶部日期天气胶囊 验收测试
// 使用真实 ai.parseText / due 模块，仅桩 store / push / llm-engine / p2-client。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const appDir = __dirname;
const realAi = require('./utils/ai');
const realDue = require('./utils/due');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name); }
  else {
    fail += 1;
    console.log('FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const state = {
  demo: false,
  familyId: 'famA',
  members: [
    { id: 'u1', name: '我', isMe: true, color: '#3157d5' },
    { id: 'u2', name: '妈妈', color: '#d96b8f', avatarUrl: 'https://cdn.example.com/mom.jpg' },
    { id: 'u3', name: '爸爸', color: '' }, // 故意缺 color 测 #98a2b3 兜底
  ],
  city: null,
  membersPromise: null, // 可注入延迟 Promise 测版本守卫
  p2Res: null,
};

const storage = {};
const calls = { taskCreate: [], pushAuth: 0, modals: [], toasts: [], switchTab: [] };
function resetCalls() {
  calls.taskCreate.length = 0;
  calls.pushAuth = 0;
  calls.modals.length = 0;
  calls.toasts.length = 0;
  calls.switchTab.length = 0;
}

const taskStoreObj = {
  list: () => Promise.resolve({ data: [] }),
  create: (p) => {
    calls.taskCreate.push(p);
    return Promise.resolve({ data: { id: 'task_' + calls.taskCreate.length } });
  },
};

const storeStub = {
  isDemoMode: () => state.demo,
  getFamilyContext: () => ({ familyId: state.familyId, meId: 'u1', meName: '我' }),
  getSession: () => Promise.resolve({ unionId: 'union_test_1' }),
  getCity: () => state.city,
  setCity: (c) => { state.city = c; },
  listMembers: () => state.membersPromise || Promise.resolve(state.members.map((m) => Object.assign({}, m))),
  listMemory: () => Promise.resolve([]),
  findSimilar: () => [],
  createTaskStore: () => taskStoreObj,
  guardError: () => {},
  markGuideDone: () => {},
};

global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  showToast: (o) => { calls.toasts.push(o && o.title); },
  showModal: (o) => { calls.modals.push(o); },
  navigateTo: () => {},
  redirectTo: () => {},
  switchTab: (o) => { calls.switchTab.push(o && o.url); },
  showLoading: () => {},
  hideLoading: () => {},
};

const origLoad = Module._load;
Module._load = function (req) {
  if (req === '../../utils/store') return storeStub;
  if (req === '../../utils/push') {
    return {
      requestAuth: () => { calls.pushAuth += 1; return Promise.resolve(false); },
      syncTaskPlans: () => Promise.resolve(),
    };
  }
  if (req === '../../utils/llm-engine') {
    return {
      shouldRefine: () => false,
      refine: (base, ctx, opts) => state.llmRefineImpl
        ? state.llmRefineImpl(base, ctx, opts)
        : Promise.resolve(Object.assign({}, base)),
    };
  }
  if (req === '../../utils/p2-client') {
    return {
      getDraft: () => Promise.resolve(state.p2Res),
      confirmDraft: () => Promise.resolve({}),
    };
  }
  return origLoad.apply(this, arguments);
};

let def = null;
global.Page = (d) => { def = d; };
require(path.join(appDir, 'pages', 'collect', 'collect.js'));
Module._load = origLoad;

function makePage() {
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)) });
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => {
      if (k.indexOf('.') !== -1) {
        const parts = k.split('.');
        let o = p.data;
        for (let i = 0; i < parts.length - 1; i += 1) {
          const seg = parts[i];
          const arrMatch = seg.match(/^(.*)\[(\d+)\]$/);
          if (arrMatch) o = o[arrMatch[1]][Number(arrMatch[2])];
          else o = o[seg];
        }
        let last = parts[parts.length - 1];
        const m = last.match(/^(.*)\[(\d+)\]$/);
        if (m) o[m[1]][Number(m[2])] = patch[k];
        else o[last] = patch[k];
      } else {
        p.data[k] = patch[k];
      }
    });
    if (cb) cb();
  };
  return p;
}

async function makeDraftPage(raw) {
  const p = makePage();
  p.onLoad({});
  await wait(20);
  p.data.rawText = raw;
  const d = realAi.parseText(raw, p.aiCtx);
  p._applyDraft(d);
  return p;
}

function chipTap(p, idx) {
  p.onOwnerChipTap({ currentTarget: { dataset: { idx } } });
}

function memKey(p) {
  return p._ownerMemoryKey();
}

(async function () {
  const wxml = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxss'), 'utf8');
  const jsSrc = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.js'), 'utf8');

  // ---------- 1. WXML 静态契约 ----------
  ok(wxml.indexOf('{{draft.viewLabel}}') === -1, 'S01 已移除「分类 / draft.viewLabel」展示行');
  ok(wxml.indexOf('dock-ghost') === -1 && wxml.indexOf('bindtap="onMainAction"') !== -1, 'S02 吸底去取消大按钮，单主按钮走 onMainAction');
  ok(wxml.indexOf('onOwnerChipTap') !== -1 && wxml.indexOf('binderror="onOwnerAvatarError"') !== -1, 'S03 归属胶囊绑定 onOwnerChipTap 与头像防裂图');
  ok(wxml.indexOf('wx:if="{{!draft || inputExpanded}}"') !== -1, 'S04 输入卡互斥折叠条件在位');
  ok(wxml.indexOf('owner-opt') === -1 && wxml.indexOf('saveButtonText') !== -1, 'S05 双大按钮已移除，归属后缀文案绑定保留');
  ok(wxml.indexOf('picker mode="region"') !== -1 && wxml.indexOf('bindchange="onCityChange"') !== -1 && wxml.indexOf('bindtap="goHome"') !== -1, 'S06 A1 头部含首页同款选城市胶囊与今日回出口');
  ok(/\.today-chip\s*\{/.test(wxss) && wxss.indexOf('dock-primary-dirty') !== -1, 'S07 NAV-08b today-chip 与脏态按钮样式均存在');
  // CPY / CLR / NAV 关键字符串联合复验
  ok(wxml.indexOf("{{parsing ? '整理中…' : '帮我整理'}}") !== -1
    && wxml.indexOf('wx:if="{{!demoMode}}" class="engine-tag ') !== -1
    && wxml.indexOf('wx:if="{{rawText}}"') !== -1
    && wxml.indexOf('hero-top') !== -1, 'S08 CPY / CLR / NAV 静态锁定字符串联合复验');
  ok(jsSrc.indexOf("wx.showToast({ title: '已填入，点「帮我整理」即可'") !== -1, 'S09 CPY-02 初始示例填入 toast 文案保留');

  // ---------- 2. 头像视图模型与防裂图 ----------
  {
    const p = await makeDraftPage('明天下午去超市买牛奶');
    const om = p.data.ownerMembers;
    ok(om.length === p.data.memberNames.length && om[1].name === p.data.memberNames[1] && om[2].name === p.data.memberNames[2], 'A01 ownerMembers 与 memberNames 等长同序');
    ok(om[1].avatarUrl === 'https://cdn.example.com/mom.jpg' && om[1].initial === '妈' && om[0].initial === '我', 'A02 有图带头像 URL，initial 取姓名首字');
    ok(om[2].color === '#98a2b3' && om[2].avatarUrl === '' && om[2].initial === '爸', 'A03 缺 color 成员底色兜底 #98a2b3');
    p.onOwnerAvatarError({ currentTarget: { dataset: { idx: 1 } } });
    ok(p.data.ownerMembers[1].avatarUrl === '' && p.data.ownerMembers[1].initial === '妈' && p.data.ownerMembers[1].color === '#d96b8f', 'A04 头像加载失败后清空 avatarUrl 回落首字色块');

    // 单成员家庭：ownerMembers 只有「我」
    const savedMembers = state.members;
    state.members = [{ id: 'u1', name: '我', isMe: true, color: '#3157d5' }];
    const solo = await makeDraftPage('明天去倒垃圾');
    ok(solo.data.ownerMembers.length === 1 && solo.data.ownerMembers[0].name === '我', 'A05 单成员家庭只渲染「我」');
    state.members = savedMembers;
    p.onUnload();
    solo.onUnload();
  }

  // ---------- 3. 归属胶囊直选与隐私弹窗 ----------
  {
    resetCalls();
    const p = await makeDraftPage('周五下午去体检');
    chipTap(p, 1); // 妈妈
    ok(p.data.draft.assignee === '妈妈' && p.data.ownerMode === 'other' && p.data.draft.viewType === 'wait_other', 'C01 点「妈妈」1 次直达 assignee/ownerMode/viewType 同步');
    ok(p.data.saveButtonText.indexOf('派给 妈妈') !== -1, 'C02 底部按钮归属后缀同步更新为派给妈妈');

    // only_me 指派他人触发隐私确认：confirm 改为家人可见
    p.setData({ visibilityIndex: 0, 'draft.visibility': 'only_me', 'draft.visibilityLabel': '仅自己' });
    chipTap(p, 2); // 爸爸
    ok(calls.modals.length === 1 && calls.modals[0].confirmText === '改为家人可见', 'C03 only_me 指派他人触发隐私确认弹窗');
    calls.modals.shift().success({ confirm: true });
    ok(p.data.draft.assignee === '爸爸' && p.data.visibilityIndex === 1 && p.data.draft.visibility === 'core_family', 'C04 弹窗选「改为家人可见」：归属爸爸且可见范围放开');

    // only_me 选「保持仅自己」：仍完成归属修改、不改可见范围、写记忆
    p.setData({ visibilityIndex: 0, 'draft.visibility': 'only_me', 'draft.visibilityLabel': '仅自己' });
    chipTap(p, 1); // 妈妈
    const m2 = calls.modals.shift();
    m2.success({ confirm: false });
    ok(p.data.draft.assignee === '妈妈' && p.data.draft.visibility === 'only_me' && storage[memKey(p)] === '妈妈', 'C05 弹窗选「保持仅自己」：归属生效且不改可见范围、记忆照常写入');

    // 未知负责人警示胶囊与保存阻断弹窗里的「改为我来做」（走保留的 onOwnerModeChange）。
    // 注：本地规则解析只提取家庭成员，assigneeUnknown 真实来源于 P2 云端草稿携带非本家庭成员名。
    resetCalls();
    const dUnk = realAi.parseText('明天下午三点接朵朵放学', p.aiCtx);
    dUnk.assignee = '保姆'; // 模拟云端/服务号草稿解析出「保姆」，而家庭成员中无此人
    dUnk.rawText = '让保姆明天下午三点接朵朵放学';
    p._applyDraft(dUnk, { applyMemory: false });
    ok(p.data.draft.assigneeUnknown === true && p.data.unknownInitial === '保', 'C06 未知负责人置 assigneeUnknown 且 unknownInitial 取首字');
    const beforeAssignee = p.data.draft.assignee;
    p.confirmSave();
    ok(calls.taskCreate.length === 0 && calls.modals.length === 1, 'C07 未知负责人保存被阻断弹窗，不落库');
    calls.modals.shift().success({ confirm: true }); // 改为我来做 → 内部调 onOwnerModeChange
    ok(p.data.draft.assigneeUnknown === false && p.data.ownerMode === 'self' && p.data.draft.assignee === '我', 'C08 阻断弹窗「改为我来做」调 onOwnerModeChange 成功归我', beforeAssignee);
    p.onUnload();
  }

  // ---------- 4. 归属记忆优先级、隔离与失效 ----------
  {
    for (const k of Object.keys(storage)) delete storage[k];
    state.familyId = 'famA';
    state.demo = false;
    let p = await makeDraftPage('明天下午去超市买牛奶');
    ok(p.data.draft.assignee === '我', 'M01 无记忆无人名句默认「我」');
    chipTap(p, 1); // 手动选妈妈
    ok(storage['jiashi_collect_assignee_live_famA'] === '妈妈', 'M02 手动点妈妈写入家庭隔离 key');
    p.onUnload();

    p = makePage();
    p.onLoad({});
    await wait(20);
    ok(p.data.draft === null, 'M03 重进页面初始为输入态');
    const d1 = realAi.parseText('明天下午去超市买牛奶', p.aiCtx);
    p._applyDraft(d1);
    ok(p.data.draft.assignee === '妈妈' && p.data.ownerMode === 'other', 'M04 下次无人名句套用记忆默认「妈妈」');

    // 文本明确指派「让爸爸…」优先于记忆，且不覆盖记忆
    const d2 = realAi.parseText('让爸爸周六修水管', p.aiCtx);
    p._applyDraft(d2);
    ok(p.data.draft.assignee === '爸爸' && storage[memKey(p)] === '妈妈', 'M05 文本明确人优先于记忆，且不覆盖记忆存储');

    // 点回「我」重置记忆
    chipTap(p, 0);
    ok(storage[memKey(p)] === '我', 'M06 手动点回「我」显式重置记忆');

    // 记忆失效（成员退群/删除）：回退「我」且不置 assigneeUnknown
    chipTap(p, 1); // 先记妈妈
    state.members = state.members.filter((m) => m.name !== '妈妈');
    p.data.memberNames = state.members.map((m) => m.name);
    p.data.memberIds = state.members.map((m) => m.id);
    const d3 = realAi.parseText('明天下午去超市买牛奶', p.aiCtx);
    p._applyDraft(d3);
    ok(p.data.draft.assignee === '我' && p.data.draft.assigneeUnknown === false, 'M07 记忆成员已删除：回退「我」且不置未知负责人');
    state.members = [
      { id: 'u1', name: '我', isMe: true, color: '#3157d5' },
      { id: 'u2', name: '妈妈', color: '#d96b8f' },
      { id: 'u3', name: '爸爸', color: '#2f8f83' },
    ];

    // 家庭隔离与演示隔离
    storage['jiashi_collect_assignee_live_famA'] = '妈妈';
    state.familyId = 'famB';
    p._applyDraft(realAi.parseText('明天下午去超市买牛奶', p.aiCtx));
    ok(p.data.draft.assignee === '我', 'M08 A 家庭记忆不串 B 家庭');
    state.familyId = 'famA';
    state.demo = true;
    p.data.demoMode = true;
    p._applyDraft(realAi.parseText('明天下午去超市买牛奶', p.aiCtx));
    ok(p.data.draft.assignee === '我', 'M09 正式记忆不串演示模式');
    state.demo = false;
    p.data.demoMode = false;

    // applyMemory:false（P2 路径）不套记忆
    p._applyDraft(realAi.parseText('明天下午去超市买牛奶', p.aiCtx), { applyMemory: false });
    ok(p.data.draft.assignee === '我', 'M10 applyMemory:false 不套本机记忆');
    p.onUnload();
  }

  // ---------- 5. 自称守卫（真实 ai.parseText）----------
  {
    const cases = [
      ['明天下午去超市买牛奶', '妈妈'],
      ['我自己周五去体检', '我'],
      ['我明天去拔牙', '我'],
      ['我来倒垃圾', '我'],
      ['让爸爸周六修水管', '爸爸'],
      ['帮我记住周三缴费', '妈妈'],
      ['我爸生日聚餐', '妈妈'],
      ['把发票给我', '我'], // 实测解析器从「给我」提取出 assignee='我'，走规则①文本明确人直接归我
    ];
    const p = await makeDraftPage('初始化');
    storage[memKey(p)] = '妈妈';
    let allMatch = true;
    const detail = [];
    cases.forEach(([raw, expected]) => {
      const d = realAi.parseText(raw, p.aiCtx);
      p._applyDraft(d);
      const got = p.data.draft.assignee;
      detail.push(raw + '→' + got);
      if (got !== expected) allMatch = false;
    });
    ok(allMatch, 'G01 自称守卫 8 组真实解析用例全部符合优先级', detail);
    ok(storage[memKey(p)] === '妈妈', 'G02 解析过程不反向污染记忆');
    p.onUnload();
  }

  // ---------- 6. 防丢稿脏标记与底部主按钮分流 ----------
  {
    resetCalls();
    const p = await makeDraftPage('明天下午去超市买牛奶');
    ok(p.data.rawDirty === false && p.data.inputExpanded === false, 'D01 草稿落地为干净折叠态');

    p.expandInput();
    ok(p.data.inputExpanded === true, 'D02 点「修改 ›」展开输入卡');
    p.onInput({ detail: { value: '后天下午去超市买酸奶' } });
    ok(p.data.rawDirty === true, 'D03 改原话后标记 rawDirty=true');

    p.onMainAction();
    await wait(15);
    ok(calls.taskCreate.length === 0 && calls.pushAuth === 0 && p.data.parsing === true, 'D04 脏态点主按钮只触发 parse，不保存也不弹订阅授权');
    await wait(170);
    ok(p.data.rawDirty === false && p.data.inputExpanded === false && p.data.draft.title.indexOf('酸奶') !== -1, 'D05 重解析完成后恢复干净态并收起输入卡');

    // 改回原话也清脏
    p.expandInput();
    p.onInput({ detail: { value: '后天下午去超市买酸奶' } });
    p.onInput({ detail: { value: p._lastParsedRaw } });
    ok(p.data.rawDirty === false, 'D06 原话改回已解析文本时脏标记自动消除');

    resetCalls();
    p.onMainAction(); // 干净态 → confirmSave
    await wait(20);
    ok(calls.pushAuth === 1 && calls.taskCreate.length === 1, 'D07 干净态主按钮走 confirmSave：授权 1 次且落库 1 次');
    ok(calls.taskCreate[0].rawText === p._lastParsedRaw || !!calls.taskCreate[0].title, 'D08 落库内容来自当前草稿');
    p.onUnload();

    // 展开态点示例直接重解析并收起；放弃保留原话回展开输入态
    const p2 = await makeDraftPage('周五下午三点在社区医院体检');
    p2.expandInput();
    p2.useExample({ currentTarget: { dataset: { text: '周六上午去超市买牛奶' } } });
    ok(p2.data.rawText === '周六上午去超市买牛奶' && p2.data.inputExpanded === false && p2.data.rawDirty === true, 'D09 展开态点示例立即收起并进入重整理');
    await wait(170);
    ok(p2.data.draft && p2.data.draft.title.indexOf('牛奶') !== -1 && p2.data.rawDirty === false, 'D10 示例重解析成功更新草稿并清脏');
    p2.expandInput();
    p2.cancelDraft();
    ok(p2.data.draft === null && p2.data.rawText.length > 0 && p2.data.inputExpanded === true && p2.data.rawDirty === false, 'D11 「放弃」清草稿保留原话并回展开输入态');
    await wait(160);
    ok(p2.data.draft === null, 'D12 放弃后无残留解析定时器把草稿复活');
    p2.onUnload();
  }

  // ---------- 7. 首页「试试」自动解析与版本守卫、P2 直达 ----------
  {
    const p = makePage();
    const text = '明天下午去超市买牛奶';
    p.onLoad({ text: encodeURIComponent(text) });
    await wait(20);
    ok(p.data.rawText === text, 'P01 CLR-UI-02 口径：预填后 20ms 内同步写入 rawText');
    await wait(220);
    ok(p.data.draft && p.data.rawText === text && p.data.inputExpanded === false, 'P02 成员就绪后自动整理出草稿，无需再点帮我整理');
    p.onUnload();

    // 成员尚未返回时用户改字 → 版本守卫拦截自动 parse，不覆盖用户输入、不产草稿
    let release;
    state.membersPromise = new Promise((r) => { release = r; });
    const p3 = makePage();
    p3.onLoad({ text: encodeURIComponent('首页预填内容') });
    p3.onInput({ detail: { value: '用户手动改的新话' } });
    release(state.members.map((m) => Object.assign({}, m)));
    await wait(220);
    ok(p3.data.rawText === '用户手动改的新话' && p3.data.draft === null, 'P03 成员异步返回前用户已改字：版本守卫拦截自动解析');
    state.membersPromise = null;
    p3.onUnload();

    // P2 服务号直达：不套本机记忆
    storage['jiashi_collect_assignee_live_famA'] = '妈妈';
    state.p2Res = {
      draft_id: 'pd1',
      raw_text: '明天下午去超市买牛奶',
      parsed_json: { title: '去超市买牛奶', assignee: '', visibility: 'core_family', viewType: 'todo', dueAt: 0, dueText: '', needsConfirm: [], locationCandidates: [] },
    };
    const p4 = makePage();
    p4.onLoad({ draft: 'pd1' });
    await wait(50);
    ok(p4.data.draft && p4.data.draft.assignee === '我' && p4.data.draft.rawText === '明天下午去超市买牛奶', 'P04 P2 直达草稿 applyMemory=false，不套本机记忆「妈妈」');
    p4.onUnload();
  }

  // ---------- 8. 顶部日期天气胶囊（本地逻辑 + 城市切换）----------
  {
    state.city = { province: '北京市', city: '北京', district: '海淀区' };
    const p = makePage();
    p.refreshHeaderDate();
    ok(/^\d{1,2}月\d{1,2}日 周[一二三四五六日]/.test(p.data.dateLine) && p.data.chipMain.indexOf(p.data.dateLine) === 0 && p.data.hasCity === true, 'H01 日期星期常驻胶囊主文案');
    // 节日/节气优先于天气；天气带提示拆出 chipTip
    p.setData({ festLabel: '', termLabel: '大雪', lunarLabel: '十月十五', weatherText: '🌧️ 中雨 12° · 带伞' });
    p.renderHeaderChip();
    ok(p.data.chipMain === p.data.dateLine + ' · 大雪' && p.data.chipTip === '', 'H02 节气优先于天气与农历');
    p.setData({ termLabel: '', weatherText: '🌧️ 中雨 12° · 带伞' });
    p.renderHeaderChip();
    ok(p.data.chipMain === p.data.dateLine + ' · 🌧️ 中雨 12°' && p.data.chipTip === '带伞', 'H03 天气进入附加位且带伞提示拆出上色');
    state.city = null;
    p.setData({ weatherText: '', termLabel: '', festLabel: '', lunarLabel: '' });
    p.refreshHeaderDate();
    ok(p.data.chipMain.indexOf('设置城市') !== -1 && p.data.hasCity === false, 'H04 未设城市且无农历提示时显示设置城市入口');
    p.onCityChange({ detail: { value: ['北京市', '北京', '朝阳区'] } });
    ok(state.city && state.city.city === '北京' && p.data.hasCity === true, 'H05 onCityChange 选城市后写入并更新胶囊');
    p.onUnload();
    state.city = null;
  }

  // ---------- 9. 复测挖出的 4 个边界漏洞防回归（B1~B4）----------
  {
    // B1：展开改脏原话后点「收起」→ 还原已解析原文并清脏标记，不得出现折叠条旧话+按钮重整理矛盾
    storageClearOwnerMemo();
    const p = makePage();
    p.onLoad({});
    await wait(20);
    p.setData({ rawText: '周五下午去社区医院体检' });
    p._applyDraft(realAi.parseText(p.data.rawText, p.aiCtx));
    p.expandInput();
    p.onInput({ detail: { value: '周六下午去公园野餐' } });
    ok(p.data.rawDirty === true, 'R01 改原话后标脏');
    p.collapseInput();
    ok(p.data.inputExpanded === false && p.data.rawDirty === false && p.data.rawText === '周五下午去社区医院体检'
      && (p.data.draft.rawText || p.data.rawText) === p.data.rawText && p.data.parsing === false,
      'R02 收起时放弃未整理修改并还原原话，折叠条与按钮状态一致');

    // B3 扩充：更多「我+时间/打算」句式不得被记忆「妈妈」串单，同时亲属称谓不误伤
    const memoKey = p._ownerMemoryKey();
    storage[memoKey] = '妈妈';
    const selfSentences = ['我晚上去健身', '我一会去拿快递', '我打算明天去体检', '我周末去加班', '我中午睡一觉', '我晚上要开会'];
    let allSelfOk = true;
    selfSentences.forEach((s) => {
      p._applyDraft(realAi.parseText(s, p.aiCtx));
      if (p.data.draft.assignee !== '我') allSelfOk = false;
    });
    ok(allSelfOk, 'R03 扩充后自称守卫覆盖晚上/中午/一会/打算等句式，均归「我」不串给妈妈');
    const relSentences = ['明天下午去超市买牛奶', '我爸生日聚餐', '我妈下周复查', '帮我记住周三缴费', '我媳妇要生了'];
    let relMemoOk = true;
    relSentences.forEach((s) => {
      p._applyDraft(realAi.parseText(s, p.aiCtx));
      if (p.data.draft.assignee !== '妈妈') relMemoOk = false;
    });
    ok(relMemoOk, 'R04 亲属称谓与无人名句不误伤，仍正常套记忆默认「妈妈」');

    // B2：弱网成员列表为空时，本人草稿不被误判 assigneeUnknown 阻断创建；非本人未知成员仍拦截
    const origMembers = state.members;
    state.members = [];
    const pEmpty = makePage();
    pEmpty.onLoad({});
    await wait(20);
    pEmpty.setData({ rawText: '明天下午去超市买牛奶' });
    pEmpty._applyDraft(realAi.parseText(pEmpty.data.rawText, pEmpty.aiCtx));
    resetCalls();
    ok(pEmpty.data.draft.assignee === '我' && pEmpty.data.draft.assigneeUnknown === false, 'R05 成员列表暂空时本人草稿 assigneeUnknown=false');
    pEmpty.confirmSave();
    await wait(30);
    ok(calls.taskCreate.length === 1 && calls.taskCreate[0].assignee === '我', 'R06 成员列表暂空时确认创建正常落库不弹未知阻断');
    pEmpty.onUnload();
    state.members = origMembers;

    // B2 反向验证：非成员负责人（P2 保姆）依然 assigneeUnknown=true 且阻断保存
    const pUnk = makePage();
    pUnk.onLoad({});
    await wait(20);
    pUnk._applyDraft(Object.assign({}, realAi.parseText('下午接朵朵放学', pUnk.aiCtx), { assignee: '保姆', rawText: '下午接朵朵放学' }));
    resetCalls();
    pUnk.confirmSave();
    ok(pUnk.data.draft.assigneeUnknown === true && calls.taskCreate.length === 0
      && calls.modals.some((m) => m.title === '负责人不在家庭成员中'), 'R07 非本人未知负责人仍标记未知并阻断落库');
    pUnk.onUnload();

    // B4：LLM 慢返回不得覆盖请求期间用户手动点胶囊改派的负责人
    storageClearOwnerMemo();
    const pLlm = makePage();
    pLlm.onLoad({});
    await wait(20);
    pLlm.setData({ rawText: '明天下午三点提醒家里买牛奶' });
    pLlm._applyDraft(realAi.parseText(pLlm.data.rawText, pLlm.aiCtx));
    state.llmRefineImpl = (base) => new Promise((r) => setTimeout(() => {
      r(Object.assign({}, base, { assignee: '妈妈', title: '买牛奶（AI）', engine: 'llm' }));
    }, 60));
    const llmP = pLlm._runLLM(pLlm.data.draft, { force: true });
    await wait(15);
    pLlm.onOwnerChipTap({ currentTarget: { dataset: { idx: 2 } } }); // 手动选「爸爸」
    await llmP;
    ok(pLlm.data.draft.assignee === '爸爸' && pLlm.data.assigneeIndex === 2
      && pLlm.data.saveButtonText.indexOf('爸爸') !== -1, 'R08 LLM 慢返回不覆盖手动改派的「爸爸」，底部按钮归属同步');
    state.llmRefineImpl = null;
    pLlm.onUnload();
    p.onUnload();
  }

  function storageClearOwnerMemo() {
    Object.keys(storage).forEach((k) => { if (k.indexOf('jiashi_collect_assignee_') === 0) delete storage[k]; });
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
