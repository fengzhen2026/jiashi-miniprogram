// 家序 · done_at 完成时间列 + 周报扩展（按自然周）定向测试
// 运行：node _test_done_at.js
// 覆盖：T-01 迁移 SQL 口径 / T-02 云端映射与 update 写清 / T-03 缺列降级 / T-04 本地演示数据层 /
//       T-05 周报页按自然周统计 / T-06 家庭页摘要与详情页 / T-07 页面与文案
const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const mem = {};
global.wx = {
  getStorageSync: function (k) { return mem[k] === undefined ? '' : mem[k]; },
  setStorageSync: function (k, v) { mem[k] = v; },
  removeStorageSync: function (k) { delete mem[k]; },
  showToast: function () {}, showModal: function () {}, showLoading: function () {}, hideLoading: function () {},
  setClipboardData: function () {},
};

// ---------- 云端 mock：仅 tasks 表，update/select 记录调用 ----------
const cloudOps = [];
let failDoneAtOnce = false;
function fakeFrom(table) {
  const st = { table: table, op: 'select', row: null, where: [] };
  const q = {
    select() { return q; },
    eq(k, v) { st.where.push([k, v]); return q; },
    update(row) { st.op = 'update'; st.row = row; return q; },
    then(okFn, badFn) {
      let res;
      if (st.op === 'update') {
        cloudOps.push({ table: table, row: Object.assign({}, st.row) });
        if (failDoneAtOnce && Object.prototype.hasOwnProperty.call(st.row, 'done_at')) {
          res = { data: null, error: { code: '42703', message: 'column "done_at" of relation "tasks" does not exist' } };
        } else {
          const base = { id: 1, family_id: 42, owner_id: 'u1', title: '测试任务', state: 'pending', logs: [], created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' };
          res = { data: [Object.assign({}, base, st.row)], error: null };
        }
      } else {
        res = { data: [{ id: 1, family_id: 42, owner_id: 'u1', title: '测试任务', state: 'pending', logs: [], remind_json: '' }], error: null };
      }
      return Promise.resolve(res).then(okFn, badFn);
    },
    catch(badFn) { return q.then(null, badFn); },
  };
  return q;
}
const cloudPath = require.resolve(path.join(__dirname, 'utils', 'cloud.js'));
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true,
  exports: {
    cloud: {
      auth: { getSession: function () { return Promise.resolve({ data: { user: { id: 'u1', name: '爸爸' } } }); } },
      database: { from: fakeFrom },
    },
  },
};
mem.jiashi_family_ctx_v1 = { familyId: 42, meId: 'u1', meName: '爸爸' };

const cloudStore = require('./utils/cloud-store');
const localStore = require('./utils/local-store');

const ts = function (y, m, d, h, mi) { return new Date(y, m - 1, d, h || 0, mi || 0, 0, 0).getTime(); };

(async function () {
  // ---------- T-01 迁移 SQL 口径 ----------
  const sqlPath = path.join(__dirname, 'scripts', 'migrate_tasks_done_at.sql');
  const sql = fs.existsSync(sqlPath) ? fs.readFileSync(sqlPath, 'utf8') : '';
  ok(sql.length > 0, 'T-01a 迁移脚本 scripts/migrate_tasks_done_at.sql 存在');
  ok(/ADD COLUMN IF NOT EXISTS done_at BIGINT NOT NULL DEFAULT 0/.test(sql), 'T-01b 幂等加列 done_at BIGINT NOT NULL DEFAULT 0');
  ok(/state = 'done'/.test(sql) && /type' = 'complete'/.test(sql) && /EXTRACT\(EPOCH FROM t\.updated_at\)/.test(sql),
    'T-01c 回填：仅 state=done 且 done_at=0，优先最后一条 complete 日志 at，无日志退回 updated_at');
  ok(/CREATE INDEX IF NOT EXISTS idx_tasks_family_done_at/.test(sql) && /WHERE done_at > 0/.test(sql), 'T-01d 部分索引 (family_id, done_at) WHERE done_at > 0');
  ok(/RLS 零改动/.test(sql), 'T-01e 注明 RLS 零改动（tasks 既有策略已覆盖新列）');

  // ---------- T-02 云端映射 ----------
  const t1 = cloudStore._rowToTask({ id: 1, family_id: 42, owner_id: 'u1', title: 'x', state: 'done', done_at: 1798688626270 });
  ok(t1.doneAt === 1798688626270, 'T-02a rowToTask 读 done_at → doneAt', t1.doneAt);
  const t2 = cloudStore._rowToTask({ id: 2, family_id: 42, owner_id: 'u1', title: 'x', state: 'pending' });
  ok(t2.doneAt === 0, 'T-02b 未迁移库 / 无 done_at 列时 doneAt=0 兜底', t2.doneAt);

  const r1 = cloudStore._taskToRow({ title: '已完成新任务', state: 'done' }, {});
  ok(typeof r1.done_at === 'number' && r1.done_at > 0, 'T-02c taskToRow：state=done 建行带 done_at', r1.done_at);
  const r2 = cloudStore._taskToRow({ title: '普通任务', state: 'pending' }, {});
  ok(!Object.prototype.hasOwnProperty.call(r2, 'done_at'), 'T-02d taskToRow：未完成不写 done_at（避免无谓列探测）');
  const r3 = cloudStore._taskToRow({ title: '显式完成时间', doneAt: 1700000000000 }, {});
  ok(r3.done_at === 1700000000000, 'T-02e taskToRow：支持显式 doneAt', r3.done_at);

  const taskStore = cloudStore.createTaskStore();
  const before = Date.now();
  let u = await taskStore.update(1, { state: 'done' });
  let last = cloudOps[cloudOps.length - 1].row;
  ok(!u.error && typeof last.done_at === 'number' && last.done_at >= before && last.done_at <= Date.now(), 'T-02f 云端 update(state=done) 写 done_at=当前毫秒', last.done_at);
  ok(!u.error && u.data.doneAt === last.done_at, 'T-02g update 返回的 task.doneAt 与入库 done_at 一致', u.data && u.data.doneAt);

  u = await taskStore.update(1, { state: 'active' });
  last = cloudOps[cloudOps.length - 1].row;
  ok(!u.error && last.done_at === 0, 'T-02h 重新打开 / 改回 active → done_at 清 0', last.done_at);
  ok(!u.error && u.data.doneAt === 0, 'T-02i 返回 task.doneAt=0');

  u = await taskStore.update(1, { doneAt: 1700000000123 });
  last = cloudOps[cloudOps.length - 1].row;
  ok(!u.error && last.done_at === 1700000000123, 'T-02j 显式 patch.doneAt 直接落列（回填 / 校正场景）', last.done_at);

  u = await taskStore.update(1, { title: '只改标题' });
  last = cloudOps[cloudOps.length - 1].row;
  ok(!u.error && !Object.prototype.hasOwnProperty.call(last, 'done_at'), 'T-02k 未传 state / doneAt 的更新不碰 done_at');

  // ---------- T-03 缺列降级 ----------
  cloudOps.length = 0;
  failDoneAtOnce = true;
  u = await taskStore.update(1, { state: 'done' });
  failDoneAtOnce = false;
  ok(!u.error, 'T-03a done_at 列缺失（42703）→ 自动去列重试，更新不失败', u.error);
  ok(cloudOps.length === 2 && Object.prototype.hasOwnProperty.call(cloudOps[0].row, 'done_at') && !Object.prototype.hasOwnProperty.call(cloudOps[1].row, 'done_at'),
    'T-03b 首次带 done_at 被拒，重试去掉 done_at 后成功', cloudOps.map(function (o) { return Object.keys(o.row).indexOf('done_at') >= 0; }));

  // ---------- T-04 本地演示数据层 ----------
  mem.jiashi_mode_v1 = 'demo';
  const ls = localStore.createTaskStore();
  const created = await ls.create({ title: '演示完成测试', force: true });
  ok(!created.error && created.data && created.data.doneAt === 0, 'T-04a 本地新建未完成任务 doneAt=0', created.data && created.data.doneAt);
  const cid = created.data.id;
  let lu = await ls.update(cid, { state: 'done' });
  ok(!lu.error && lu.data.doneAt > 0, 'T-04b 本地 update(state=done) 写 doneAt', lu.data && lu.data.doneAt);
  const doneAt1 = lu.data.doneAt;
  ok(lu.data.viewType === 'done' || (await ls.list()).data.some(function (t) { return t.id === cid && t.viewType === 'done'; }), 'T-04c 本地完成后列表视图为 done');
  lu = await ls.update(cid, { state: 'active', viewType: 'todo' });
  ok(!lu.error && lu.data.doneAt === 0, 'T-04d 本地重新打开 doneAt 清 0', lu.data && lu.data.doneAt);
  lu = await ls.update(cid, { doneAt: 1700000000456 });
  ok(!lu.error && lu.data.doneAt === 1700000000456 && lu.data.doneAt !== doneAt1, 'T-04e 本地显式 doneAt 落库');
  lu = await ls.update(cid, { title: '改名不碰完成时间' });
  ok(!lu.error && lu.data.doneAt === 1700000000456, 'T-04f 本地其它字段更新不清 doneAt');

  localStore.resetAll();
  mem.jiashi_mode_v1 = 'demo'; // clearDemo 会把模式切回 live，重新置 demo 再播种
  localStore.seedDemo();
  const K = localStore.keys();
  const seedList = await ls.list();
  const seedDone = (seedList.data || []).filter(function (t) { return t.state === 'done'; });
  ok(seedDone.length >= 1 && seedDone.every(function (t) { return Number(t.doneAt) > 0; }), 'T-04g 演示种子已完成任务带 doneAt', seedDone.map(function (t) { return t.doneAt; }));

  // 旧本地数据：state=done 但没有 doneAt → list 归一化以 updatedAt 兜底
  const raw = mem[K.TASK] || [];
  const legacyRow = { id: 'legacy_done_1', title: '旧完成项', state: 'done', viewType: 'todo', updatedAt: ts(2026, 12, 30, 10), createdAt: ts(2026, 12, 20), logs: [] };
  mem[K.TASK] = raw.concat([legacyRow]);
  const norm = (await ls.list()).data.filter(function (t) { return t.id === 'legacy_done_1'; })[0];
  ok(norm && norm.viewType === 'done' && norm.doneAt === ts(2026, 12, 30, 10), 'T-04h 旧本地已完成行 list 归一化回填 doneAt=updatedAt', norm);
  mem.jiashi_mode_v1 = 'live';

  // ---------- T-05 周报页按自然周统计 ----------
  // 固定时间：2026-12-31（周四）15:00 → 自然周 12/28（周一）00:00 ~ 1/4（下周一）00:00
  const NOW = ts(2026, 12, 31, 15, 0);
  const W_START = ts(2026, 12, 28, 0, 0);
  const W_END = ts(2027, 1, 4, 0, 0);
  const mockTasks = [
    { id: 'a', title: '周三完成', assignee: '妈妈', viewType: 'done', state: 'done', doneAt: ts(2026, 12, 30, 10), createdAt: ts(2026, 12, 29, 9), updatedAt: ts(2026, 12, 30, 10) },
    // doneAt 在上周（12/27 23:59），updatedAt 却在本周 → 必须只认 doneAt，不能计入
    { id: 'b', title: '上周完成', assignee: '爸爸', viewType: 'done', state: 'done', doneAt: ts(2026, 12, 27, 23, 59), createdAt: ts(2026, 12, 20, 9), updatedAt: ts(2026, 12, 28, 8) },
    // 旧数据无 doneAt → 回退 updatedAt（本周二）计入
    { id: 'c', title: '旧数据完成', assignee: '妈妈', viewType: 'done', state: 'done', doneAt: 0, updatedAt: ts(2026, 12, 29, 12), createdAt: ts(2026, 12, 1, 9) },
    // 周一边界 00:00:00 完成 → 计入
    { id: 'd', title: '周一零点完成', assignee: '朵朵', viewType: 'done', state: 'done', doneAt: W_START, createdAt: ts(2026, 12, 10, 9) },
    { id: 'e', title: '待接下的事', assignee: '爸爸', viewType: 'todo', state: 'pending', dueAt: ts(2027, 1, 5, 9), createdAt: ts(2026, 12, 28, 9) },
    { id: 'f', title: '进行中的新事', assignee: '妈妈', viewType: 'todo', state: 'active', createdAt: ts(2026, 12, 31, 9) },
    { id: 'g', title: '老进行中', assignee: '妈妈', viewType: 'todo', state: 'active', createdAt: ts(2026, 12, 20, 9) },
    { id: 'h', title: '完成但无任何时间', assignee: '妈妈', viewType: 'done', state: 'done', doneAt: 0, updatedAt: 0, createdAt: 0 },
  ];
  const mockMembers = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }];
  const mockHome = [
    { id: 1, createdAt: new Date(ts(2026, 12, 30, 10)).toISOString() },
    { id: 2, createdAt: new Date(W_START).toISOString() },
    { id: 3, createdAt: new Date(ts(2026, 12, 27, 23)).toISOString() },
  ];
  let mockTaskResult = { data: mockTasks, error: null };
  let guardCalled = 0;

  // 注入 store / home-store mock（report.js 在模块顶层调 store.createTaskStore()）
  function inject(name, mock) {
    const p = path.resolve(__dirname, 'utils', name + '.js');
    require.cache[p] = { id: p, filename: p, loaded: true, exports: mock };
  }
  inject('store', {
    createTaskStore: function () { return { list: function () { return Promise.resolve(mockTaskResult); } }; },
    listMembers: function () { return Promise.resolve(mockMembers); },
    getFamilyContext: function () { return { familyId: 42 }; },
    guardError: function () { guardCalled++; return false; },
  });
  inject('home-store', {
    createStore: function () { return { list: function () { return Promise.resolve({ data: mockHome, error: null }); } }; },
  });

  let captured = null;
  global.Page = function (opts) { captured = opts; };
  require('./pages/report/report.js');
  ok(!!captured && typeof captured.load === 'function' && typeof captured.onLoad === 'function', 'T-05a 周报页可加载（Page 注册 load/onLoad）');

  const page = Object.create(captured);
  page.data = JSON.parse(JSON.stringify(captured.data));
  page.setData = function (p) { Object.assign(this.data, p); };
  await page.load(NOW);
  const d = page.data;
  ok(d.weekLabel === '12/28 — 1/3', 'T-05b weekLabel 为自然周「周一 — 周日」', d.weekLabel);
  ok(d.doneCount === 3, 'T-05c 本周完成只计自然周内完成（a / c 旧数据回退 / d 周一零点），上周完成 b 不计', { doneCount: d.doneCount, list: d.doneList });
  ok(d.doneList.length === 3 && d.doneList.map(function (x) { return x.id; }).join(',') === 'a,c,d', 'T-05d 完成列表仅本周且按 doneAt 倒序', d.doneList);
  ok(d.doneList[0].doneText === '12/30 完成' && d.doneList[1].doneText === '12/29 完成' && d.doneList[2].doneText === '12/28 完成', 'T-05e 完成项带完成日期文案', d.doneList.map(function (x) { return x.doneText; }));
  ok(d.doneList.every(function (x) { return x.doneMs >= W_START && x.doneMs < W_END; }) === false || d.doneList.some(function (x) { return x.id === 'c' && x.doneMs === ts(2026, 12, 29, 12); }),
    'T-05f 旧数据 doneMs 取 updatedAt 回退值', d.doneList.map(function (x) { return x.doneMs; }));
  ok(d.unclosedCount === 1 && d.riskList.length === 1 && d.riskList[0].id === 'e' && d.riskList[0].stateLabel === '待接下', 'T-05g 未闭环仍按全量未完成任务统计', d.riskList);
  ok(d.activeCount === 2, 'T-05h 进行中全量统计（f / g）', d.activeCount);
  ok(d.newCount === 3, 'T-05i 本周新增事务 = createdAt 落在自然周内（a / e / f）', d.newCount);
  ok(d.homeNewCount === 2, 'T-05j 本周新增家藏 = createdAt 落在自然周内（周一边界含）', d.homeNewCount);
  ok(d.memberCount === 3 && d.hasData === true, 'T-05k 成员数与 hasData 正常');

  // 跨周切换：把 NOW 挪到下周一（1/4 00:00）→ 上周的 a/c/d 都不再计入，label 进下一周
  const page2 = Object.create(captured);
  page2.data = JSON.parse(JSON.stringify(captured.data));
  page2.setData = function (p) { Object.assign(this.data, p); };
  await page2.load(ts(2027, 1, 4, 0, 0));
  ok(page2.data.doneCount === 0 && page2.data.doneList.length === 0, 'T-05l 跨到下周后上周完成不再计入（自然周重置，不再全量累计）', page2.data.doneCount);
  ok(page2.data.weekLabel === '1/4 — 1/10', 'T-05m 下一周 label 正确', page2.data.weekLabel);

  // 周日 23:59 仍算本周
  const page3 = Object.create(captured);
  page3.data = JSON.parse(JSON.stringify(captured.data));
  page3.setData = function (p) { Object.assign(this.data, p); };
  await page3.load(ts(2027, 1, 3, 23, 59));
  ok(page3.data.doneCount === 3 && page3.data.weekLabel === '12/28 — 1/3', 'T-05n 周日 23:59 仍属本周（下周一 00:00 才切周）', { c: page3.data.doneCount, l: page3.data.weekLabel });

  // 错误路径：任务加载失败 → 空态，不显示 0 统计
  mockTaskResult = { data: null, error: { code: 'NO_SESSION', message: '请先登录' } };
  const page4 = Object.create(captured);
  page4.data = JSON.parse(JSON.stringify(captured.data));
  page4.setData = function (p) { Object.assign(this.data, p); };
  page4.data.hasData = true;
  await page4.load(NOW);
  ok(page4.data.hasData === false && guardCalled === 1, 'T-05o 任务加载失败 → hasData=false 且交给 guardError', { has: page4.data.hasData, g: guardCalled });

  // 空数据：hasData=false
  mockTaskResult = { data: [], error: null };
  const page5 = Object.create(captured);
  page5.data = JSON.parse(JSON.stringify(captured.data));
  page5.setData = function (p) { Object.assign(this.data, p); };
  await page5.load(NOW);
  ok(page5.data.hasData === false && page5.data.doneCount === 0, 'T-05p 没有任何事务 → 空态不生成空白周报');

  // 分享文案含本周完成数（用回到完整数据的页面数据）
  let modal = null;
  const oldModal = wx.showModal;
  wx.showModal = function (o) { modal = o; };
  page.share();
  wx.showModal = oldModal;
  ok(!!modal && modal.content.indexOf('完成 3 件') >= 0 && modal.content.indexOf('待闭环 1 件') >= 0, 'T-05q 分享卡文案使用本周完成 / 未闭环数', modal && modal.content);

  // ---------- T-06 页面接线（源码断言） ----------
  const famJs = fs.readFileSync(path.join(__dirname, 'pages', 'family', 'family.js'), 'utf8');
  ok(/t\.doneAt \|\| t\.updatedAt/.test(famJs) && famJs.indexOf('done_at 列尚未上线') < 0, 'T-06a 家庭页摘要优先用 doneAt（不再写「尚未上线」）');
  ok(/monday = new Date\(now\.getFullYear\(\), now\.getMonth\(\), now\.getDate\(\) - \(\(now\.getDay\(\) \+ 6\) % 7\)\)/.test(famJs), 'T-06b 家庭页摘要仍以周一 00:00 为周起点（与周报同口径）');
  const detailJs = fs.readFileSync(path.join(__dirname, 'pages', 'detail', 'detail.js'), 'utf8');
  ok(/let doneAt = Number\(found\.doneAt\) \|\| 0;/.test(detailJs) && /if \(!doneAt\) \{/.test(detailJs), 'T-06c 详情页完成时间优先 doneAt，缺失回退日志 / updatedAt');
  ok(/patch = \{ state: 'done' \}/.test(detailJs), 'T-06d 详情页完成仍只传 state=done（done_at 由数据层统一写）');

  // ---------- T-07 页面与文案 ----------
  const wxml = fs.readFileSync(path.join(__dirname, 'pages', 'report', 'report.wxml'), 'utf8');
  ok(wxml.indexOf('item.doneText') >= 0 && wxml.indexOf('本周已完成') >= 0, 'T-07a 周报 wxml：卡片标题「本周已完成」+ 完成项显示完成时间');
  ok(wxml.indexOf('本周新增 {{newCount}} 件事 · 新增家藏 {{homeNewCount}} 件') >= 0, 'T-07b 周报 wxml：本周新增事务 / 家藏摘要行');
  ok(wxml.indexOf('按自然周（周一至周日）') >= 0, 'T-07c 周报 wxml：说明按自然周口径');
  const wxss = fs.readFileSync(path.join(__dirname, 'pages', 'report', 'report.wxss'), 'utf8');
  ok(wxss.indexOf('.week-extra') >= 0 && wxss.indexOf('.week-extra-text') >= 0, 'T-07d 周报 wxss：新增摘要行样式');
  const reportJs = fs.readFileSync(path.join(__dirname, 'pages', 'report', 'report.js'), 'utf8');
  ok(/function weekWindow/.test(reportJs) && reportJs.indexOf('now - 6 * day') < 0, 'T-07e 周报不再用「最近 7 天滑动窗口」，改为自然周 weekWindow');
  ok(/doneAt/.test(reportJs) && /homeNewCount/.test(reportJs) && /newCount/.test(reportJs), 'T-07f 周报逻辑含 doneAt 统计 + 新增家藏/事务扩展');

  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(function (e) {
  console.log('EXCEPTION', e && e.stack || e);
  process.exit(1);
});
