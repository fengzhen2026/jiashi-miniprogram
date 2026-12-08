// 家序 · 本地数据层（演示后端）回归测试
// 运行：node _test_modes.js
// 门面上线后，本脚本直接测 utils/local-store.js（纯本地、不依赖云 SDK）；
// 门面委托逻辑由 _test_facade.js 覆盖。
let mem = {};
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
};

const store = require('./utils/local-store');
const ai = require('./utils/ai');
const config = require('./utils/config');
const taskStore = store.createTaskStore();

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name); }
}
function reset() { mem = {}; }

(async function () {
  // P0-03：全新正式模式不写任何示例数据
  reset();
  let r = await taskStore.list();
  ok(r.data.length === 0, 'P0-03a 正式模式初始为空');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'jiashi_seeded_v1'), 'P0-03b 正式模式不写 seed 标记');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'demo_tasks_v1'), 'P0-03c 正式模式不写 demo key');

  // P0-04：正式模式创建事务不兜底「妈妈」
  r = await taskStore.create({ title: '我自己的事' });
  ok(r.data && r.data.assignee === '', 'P0-04 正式模式 assignee 不兜底硬编码人名');

  // P0-05：无成员时不把「朵朵」识别为负责人
  reset();
  const d = ai.parseText('接朵朵放学，让爸爸接', { members: [] });
  ok(d.assignee !== '朵朵' && d.assignee !== '爸爸', 'P0-05 无成员时不解析出硬编码负责人');

  // P0-07：演示模式只写 demo_* key
  reset();
  store.setMode('demo');
  store.seedDemo();
  ok(Object.prototype.hasOwnProperty.call(mem, 'demo_tasks_v1'), 'P0-07a demo key 已写入');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'jiashi_tasks_v1'), 'P0-07b live key 未被写入');
  const demoList = await taskStore.list();
  ok(demoList.data.length === 6, 'P0-07c 演示数据 6 条');
  ok(demoList.data.every(function (t) { return t.demo === true; }), 'P0-07d 演示项均带 demo 标记');
  const buckets = store.groupByDue(demoList.data);
  ok(buckets.some(function (g) { return g.key === 'today'; }), 'P0-07e 今天桶有样本');

  // P0-08：findSimilar 不跨模式串数据
  reset();
  store.setMode('live');
  await taskStore.create({ title: '仅正式事务' });
  store.setMode('demo');
  ok(store.findSimilar('仅正式事务', 0).length === 0, 'P0-08 演示模式不读正式数据');

  // P0-15：resetAll 不再灌示例
  reset();
  store.setMode('live');
  await taskStore.create({ title: 'A' });
  store.resetAll();
  const afterReset = await taskStore.list();
  ok(afterReset.data.length === 0, 'P0-15a 清空后为空');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'jiashi_seeded_v1'), 'P0-15b 清空后不写 seed 标记');
  ok(store.guideState() === 'pending', 'P0-15c 清空后引导卡重新待命');

  // 退出演示：清 demo key 并回 live
  reset();
  store.setMode('demo');
  store.seedDemo();
  store.clearDemo();
  ok(store.currentMode() === 'live', 'P0-09a 退出演示回到 live');
  ok(!Object.prototype.hasOwnProperty.call(mem, 'demo_tasks_v1'), 'P0-09b demo key 已清除');

  // P0-12/13/14：存量迁移双条件精确匹配，不误删同名自建事项
  reset();
  mem['jiashi_seeded_v1'] = true;
  mem['jiashi_tasks_v1'] = [
    { id: 's1', title: '接朵朵放学', rawText: '周四下午4点半接朵朵，让爸爸接' },
    { id: 'u1', title: '交物业费', rawText: '我自己录的物业费' },
    { id: 'u2', title: '我的真实事项', rawText: '真实' },
  ];
  mem['jiashi_members_v1'] = [
    { id: 'm1', name: '妈妈', isMe: true },
    { id: 'mu', name: '张三', isMe: false },
  ];
  mem['jiashi_memory_v1'] = [
    { id: 'p1', name: '朵朵', detail: '示例' },
    { id: 'pu', name: '李四', detail: '真实' },
  ];
  const mig = store.migrationV2();
  ok(mig.pending === true, 'P0-12a 存量用户触发迁移');
  ok(mig.items.length === 3, 'P0-12b 命中 1 事务 + 1 成员 + 1 记忆');
  ok(!mig.items.some(function (x) { return x.id === 'u1'; }), 'P0-13a 同名不同原文不误删');
  store.applyMigration(mig.items);
  ok(mem['jiashi_tasks_v1'].length === 2, 'P0-13b 两条真实事务保留');
  ok(mem['jiashi_members_v1'].length === 1 && mem['jiashi_members_v1'][0].name === '张三', 'P0-13c 真实成员保留');
  ok(mem['jiashi_memory_v1'].length === 1 && mem['jiashi_memory_v1'][0].name === '李四', 'P0-13d 真实记忆保留');
  ok(store.migrationV2().pending === false, 'P0-14 迁移只弹一次');

  // 引导状态 API
  reset();
  ok(store.guideState() === 'pending', 'GUIDE-01 引导默认 pending');
  store.markGuideDone();
  ok(store.guideState() === 'done', 'GUIDE-02 首条事务后 done');
  ok(store.isOnboarded() === false, 'ONBOARD-01 全新未引导');
  store.markOnboarded();
  ok(store.isOnboarded() === true, 'ONBOARD-02 标记生效');

  // P0-16：回退开关存在
  ok(config.DEMO_MODE_ENABLED === true, 'P0-16 回退开关可读');

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail) process.exitCode = 1;
})().catch(function (e) {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
