// 家序 · 记忆页三源关联层与轻量指标定向测试
// 运行：node _test_relation.js
// M1 覆盖 REL-01 ~ REL-12 与 MET-01 ~ MET-03；M2 追加 REL-13 ~ REL-16 页面桩用例。

const assert = require('assert');
const rel = require('./utils/relation-store');
const metrics = require('./utils/memory-metrics');

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 29, 4, 0, 0); // 固定时间，避免跨日抖动

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.error('FAIL ' + name); }
}
function test(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.then(function () { ok(true, name); }, function (e) { ok(false, name + ' -> ' + (e && e.message || e)); });
    ok(true, name);
    return Promise.resolve();
  } catch (e) {
    ok(false, name + ' -> ' + (e && e.message || e));
    return Promise.resolve();
  }
}

function hasEdge(g, k1, k2, kind) {
  return g.edges.filter(function (e) {
    const hit = (e.aKey === k1 && e.bKey === k2) || (e.aKey === k2 && e.bKey === k1);
    return hit && (!kind || e.kind === kind);
  })[0] || null;
}

function run() {
  return Promise.resolve()

    .then(function () {
      return test('REL-01 type:id 复合键隔离 Number 12 与 String "12"', function () {
        const g = rel.computeGraph({
          memories: [{ id: '12', kind: 'person', name: '朵朵', detail: '' }],
          items: [{ id: 12, title: '泳镜', belongTo: 'm1' }],
          members: [{ id: 'm1', name: '朵朵' }],
          tasks: [],
        }, { now: NOW });
        assert(g.nodes.has('memory:12') && g.nodes.has('item:12'));
        assert.notStrictEqual(g.nodes.get('memory:12'), g.nodes.get('item:12'));
        assert(hasEdge(g, 'memory:12', 'item:12'), 'memory:12 与 item:12 之间应存在独立边');
        assert(g.relRows.every(function (r) { return r.aType !== 'task' && r.bType !== 'task'; }));
      });
    })

    .then(function () {
      return test('REL-02 驼峰字段映射 assigneeId / belongTo 生效', function () {
        const g = rel.computeGraph({
          memories: [{ id: 'p1', kind: 'person', name: '朵朵' }],
          members: [{ id: 'm3', name: '朵朵' }],
          tasks: [
            { id: 't_camel', title: '送资料', assigneeId: 'm3', state: 'pending' },
            { id: 't_snake', title: '取快递', assignee_id: 'm3', state: 'pending' },
          ],
          items: [{ id: 21, title: '跳绳', belongTo: 'm3' }],
        }, { now: NOW });
        assert(!hasEdge(g, 'memory:p1', 'task:t_camel'), '任务不再作为主关系边端点');
        const drawer = rel.buildDrawer(g, 'memory:p1');
        assert(drawer.tasks.some(function (t) { return t.id === 't_camel'; }), 'assigneeId 应在抽屉关联事务中体现');
        assert(!drawer.tasks.some(function (t) { return t.id === 't_snake'; }), '蛇形 assignee_id 不应误读');
        assert(hasEdge(g, 'memory:p1', 'item:21', 'belong'), 'belongTo 应触发 belong 边');
      });
    })

    .then(function () {
      return test('REL-03 已完成任务保留在关联事务，超 30 天未更新的共现权重 ×0.5', function () {
        const g = rel.computeGraph({
          memories: [
            { id: 'm_mom', kind: 'person', name: '妈妈' },
            { id: 'm_dad', kind: 'person', name: '爸爸' },
            { id: 'p1', kind: 'place', name: '人民公园' },
          ],
          tasks: [
            { id: 'done_new1', title: '带妈妈去人民公园', location: '人民公园', state: 'done', updatedAt: NOW - 2 * DAY },
            { id: 'done_new2', title: '陪妈妈逛人民公园', location: '人民公园', state: 'done', updatedAt: NOW - 2 * DAY },
            { id: 'done_old1', title: '带爸爸去人民公园', location: '人民公园', state: 'done', updatedAt: NOW - 40 * DAY },
            { id: 'done_old2', title: '陪爸爸逛人民公园', location: '人民公园', state: 'done', updatedAt: NOW - 40 * DAY },
          ],
          items: [],
        }, { now: NOW });
        const eNew = hasEdge(g, 'memory:m_mom', 'memory:p1');
        const eOld = hasEdge(g, 'memory:m_dad', 'memory:p1');
        assert(eNew && eOld, '人物↔地点共现边应由 done 任务保留产出');
        assert.strictEqual(eNew.weight, 2);
        assert.strictEqual(eOld.weight, 1, '陈旧 done 权重应从 2 衰减为 1');
        assert.strictEqual(eOld.strong, false);
        assert.strictEqual(rel.buildDrawer(g, 'memory:m_dad').taskTotal, 2, '超期 done 任务仍在抽屉任务列表中');
      });
    })

    .then(function () {
      return test('REL-04 only_me 家记按 ownerId 与 meId 门控', function () {
        const base = {
          memories: [{ id: 'mp', kind: 'place', name: '玄关' }],
          items: [
            { id: 1, title: '私物甲', location: '玄关', visibility: 'only_me', ownerId: 'other' },
            { id: 2, title: '私物乙', location: '玄关', visibility: 'only_me', ownerId: 'me' },
            { id: 3, title: '本地物', location: '玄关', visibility: 'only_me' },
          ],
          tasks: [],
        };
        const g = rel.computeGraph(base, { now: NOW, meId: 'me' });
        assert(!g.nodes.has('item:1'), '他人 only_me 家记不应进入节点');
        assert(g.nodes.has('item:2') && g.nodes.has('item:3'), '本人与本地无 ownerId 的 only_me 家记应保留');
        g.edges.forEach(function (e) {
          assert(e.aKey !== 'item:1' && e.bKey !== 'item:1', '不得产生 item:1 的任何边');
        });
      });
    })

    .then(function () {
      return test('REL-05 家记 value / note 私密串绝不外泄到图输出', function () {
        const secret = '13800138000';
        const g = rel.computeGraph({
          memories: [{ id: 'mp', kind: 'place', name: '书房' }],
          items: [
            { id: 201, title: '网络账号本', category: '账号', value: secret, note: secret, location: '书房' },
            { id: 202, title: '普通水杯', category: '水杯', value: secret, note: secret, location: '书房' },
          ],
          tasks: [],
        }, { now: NOW, meId: 'me' });
        const dump = JSON.stringify({
          nodes: Array.from(g.nodes.values()),
          edges: g.edges,
          relRows: g.relRows,
          weakRows: g.weakRows,
          memoryRows: g.memoryRows,
        });
        assert(dump.indexOf(secret) < 0, '输出 JSON 中不得包含 value/note 私密内容');
      });
    })

    .then(function () {
      return test('REL-06 敏感分类家记标题替换为分类名', function () {
        const g = rel.computeGraph({
          memories: [],
          items: [{ id: 301, title: '朵朵乙肝疫苗记录', category: '健康', location: '家' }],
          tasks: [],
        }, { now: NOW });
        const n = g.nodes.get('item:301');
        assert(n && n.title === '健康', '健康类家记标题应显示分类名，实际：' + (n && n.title));
        assert(JSON.stringify(n).indexOf('乙肝') < 0, '敏感原标题不得出现在节点 JSON');
      });
    })

    .then(function () {
      return test('REL-07 实体边只含 人物/偏好/地点/家记，任务归入抽屉与地点线索卡', function () {
        const g = rel.computeGraph({
          members: [
            { id: 'ma', name: '陈一' },
            { id: 'mb', name: '陈二' },
            { id: 'mc', name: '陈三', aliases: ['三三'] },
          ],
          memories: [
            { id: 'ka', kind: 'person', name: '陈一' },
            { id: 'kb', kind: 'person', name: '陈二' },
            { id: 'kc', kind: 'person', name: '三三' },
            { id: 'kpiano', kind: 'person', name: '王阿姨' },
            { id: 'lpiano', kind: 'place', name: '钢琴教室' },
            { id: 'lentry', kind: 'place', name: '玄关' },
            { id: 'lspace', kind: 'place', name: '天文馆' },
          ],
          tasks: [
            { id: 'ta', title: '送材料', assigneeId: 'ma', state: 'pending', updatedAt: NOW },
            { id: 'tpiano', title: '陪王阿姨试课', location: '钢琴教室', state: 'pending', updatedAt: NOW },
            { id: 'tdue', title: '更换护照', dueAt: NOW + DAY, location: '', state: 'pending' },
            { id: 'tsp1', title: '买星图', location: '天文馆', state: 'pending', updatedAt: NOW },
            { id: 'tsp2', title: '订门票', location: '天文馆', state: 'pending', updatedAt: NOW },
          ],
          items: [
            { id: 401, title: '羽毛球拍', category: '运动', belongTo: 'mb' },
            { id: 402, title: '三三的水壶', category: '水杯', belongTo: '' },
            { id: 403, title: '雨伞', category: '日用', location: '玄关柜' },
            { id: 404, title: '护照', category: '出行', expireAt: new Date(NOW + 2 * DAY).toISOString().slice(0, 10) },
          ],
        }, { now: NOW });

        const kinds = g.edges.map(function (e) { return e.kind; });
        ['belong', 'alias', 'cooccur', 'located'].forEach(function (k) {
          assert(kinds.indexOf(k) >= 0, '缺少实体边类型：' + k);
        });
        g.edges.forEach(function (e) {
          assert(g.nodes.get(e.aKey).type !== 'task' && g.nodes.get(e.bKey).type !== 'task', 'edges 中不得出现 task 端点');
        });

        const eBelong = hasEdge(g, 'memory:kb', 'item:401', 'belong');
        const eAlias = hasEdge(g, 'memory:kc', 'item:402', 'alias');
        assert(eBelong && eBelong.weight >= 2 && eBelong.strong);
        assert(eAlias && eAlias.weight >= 2 && eAlias.strong);
        [eBelong.id, eAlias.id].forEach(function (id) {
          assert(g.relRows.some(function (r) { return r.id === id; }), '强绑定边应出现在 relRows');
        });
        assert(rel.buildDrawer(g, 'memory:ka').tasks.some(function (t) { return t.id === 'ta'; }), 'assigneeId 关联任务应在陈一抽屉');
        assert(rel.buildDrawer(g, 'item:404').tasks.some(function (t) { return t.id === 'tdue'; }), '到期相近任务应在护照抽屉');
        const sky = g.placeSummaries.filter(function (x) { return x.title === '天文馆'; })[0];
        assert(sky && sky.taskCount === 2, '天文馆应聚合为 1 张地点线索卡（关联 2 件事），不进平铺关系行');
      });
    })

    .then(function () {
      return test('REL-08 纯文本共现 weight=1 进 weakRows 不进 relRows', function () {
        const g = rel.computeGraph({
          memories: [
            { id: 'p', kind: 'person', name: '王阿姨' },
            { id: 'l', kind: 'place', name: '钢琴教室' },
          ],
          tasks: [{ id: 't1', title: '送王阿姨去试听', location: '钢琴教室', state: 'pending', updatedAt: NOW }],
          items: [],
        }, { now: NOW });
        const e = hasEdge(g, 'memory:p', 'memory:l');
        assert(e && e.weight === 1 && !e.strong);
        assert(g.weakRows.some(function (r) { return r.id === e.id; }));
        assert(!g.relRows.some(function (r) { return r.id === e.id; }));
      });
    })

    .then(function () {
      return test('REL-09 同端点多次共现合并为一条边并累加权重', function () {
        const tasks = [1, 2, 3].map(function (i) {
          return { id: 't' + i, title: '带朵朵去第' + i + '次课', location: '实验小学', state: 'pending', updatedAt: NOW - i * 1000 };
        });
        const g = rel.computeGraph({
          memories: [
            { id: 'p', kind: 'person', name: '朵朵' },
            { id: 'l', kind: 'place', name: '实验小学' },
          ],
          tasks: tasks,
          items: [],
        }, { now: NOW });
        const matched = g.edges.filter(function (e) {
          return (e.aKey === 'memory:p' && e.bKey === 'memory:l') || (e.aKey === 'memory:l' && e.bKey === 'memory:p');
        });
        assert.strictEqual(matched.length, 1, '同端点应只合并为一条边');
        assert.strictEqual(matched[0].weight, 3);
        assert.strictEqual(matched[0].strong, true);
        assert(matched[0].sources.length === 3);
        assert.strictEqual(g.relRows.filter(function (r) { return r.id === matched[0].id; }).length, 1);
      });
    })

    .then(function () {
      return test('REL-10 defaultTab 自适应：5 条 → mem；20 条记忆 + ≥10 强关联 → rel', function () {
        const small = rel.computeGraph({
          memories: [1, 2, 3, 4, 5].map(function (i) { return { id: 'm' + i, kind: 'person', name: '人物' + i }; }),
          tasks: [], items: [],
        }, { now: NOW });
        assert.strictEqual(small.defaultTab, 'mem');

        const mems = [];
        for (let i = 1; i <= 10; i++) {
          const n = i < 10 ? '0' + i : String(i);
          mems.push({ id: 'p' + n, kind: 'person', name: '家人' + n });
          mems.push({ id: 'l' + n, kind: 'place', name: '场馆' + n });
        }
        const tasks = [];
        for (let k = 1; k <= 10; k++) {
          const n = k < 10 ? '0' + k : String(k);
          tasks.push({ id: 'a' + n, title: '带家人' + n + '活动', location: '场馆' + n, state: 'pending', updatedAt: NOW });
          tasks.push({ id: 'b' + n, title: '陪家人' + n + '复训', location: '场馆' + n, state: 'pending', updatedAt: NOW });
        }
        const big = rel.computeGraph({ memories: mems, tasks: tasks, items: [] }, { now: NOW });
        assert(big.relRows.length >= 10, '强关联数量应 ≥10，实际 ' + big.relRows.length);
        assert.strictEqual(big.memoryRows.length, 20);
        assert.strictEqual(big.defaultTab, 'rel');
      });
    })

    .then(function () {
      return test('REL-11 单节点一度上限 6，relRows 上限 20', function () {
        const places = [];
        for (let i = 1; i <= 12; i++) {
          const n = i < 10 ? '0' + i : String(i);
          places.push({ id: 'pl' + n, kind: 'place', name: '地点' + n });
        }
        // 朵朵与 12 个地点各共现 3 次 → 12 条强关联，度数 12 > 6
        const tasks = [];
        for (let i = 1; i <= 12; i++) {
          const n = i < 10 ? '0' + i : String(i);
          for (let r = 0; r < 3; r++) {
            tasks.push({ id: 't' + n + '_' + r, title: '带朵朵去' + '地点' + n, location: '地点' + n, state: 'pending', updatedAt: NOW });
          }
        }
        const g = rel.computeGraph({
          memories: [{ id: 'duo', kind: 'person', name: '朵朵' }].concat(places),
          tasks: tasks, items: [],
        }, { now: NOW });
        assert(rel.neighborsOf(g, 'memory:duo', 6).length === 6, 'neighborsOf 默认上限 6 生效');
        assert(rel.neighborsOf(g, 'memory:duo').length === 6, '默认 max 参数为 6');
        assert(g.relRows.length === 12, '该构型强关联 12 条应全部入列');
        assert(g.relRows.length <= 20);

        // 独立构型：25 组互不重叠的人物-地点强绑定（各共现 2 次）→ 25 条强关联，验证 20 截断
        const moreMem = [];
        const moreTasks = [];
        for (let i = 0; i < 25; i++) {
          moreMem.push({ id: 'px' + i, kind: 'person', name: '专名甲' + i });
          moreMem.push({ id: 'lx' + i, kind: 'place', name: '专址乙' + i });
          for (let r = 0; r < 2; r++) {
            moreTasks.push({ id: 'tx' + i + '_' + r, title: '专名甲' + i + '去专址乙' + i, location: '专址乙' + i, state: 'pending' });
          }
        }
        const g2 = rel.computeGraph({
          memories: moreMem, tasks: moreTasks, items: [],
        }, { now: NOW });
        assert(g2.relRows.length === 20, 'relRows 应截断为 20，实际 ' + g2.relRows.length);
      });
    })

    .then(function () {
      return test('REL-12 降级：items 为空或 homeStore 报错均不阻塞记忆与抽屉任务', function () {
        const pure = rel.computeGraph({
          memories: [{ id: 'p', kind: 'person', name: '朵朵' }],
          tasks: [{ id: 't', title: '陪朵朵阅读', location: '', state: 'pending' }],
          items: [],
        }, { now: NOW });
        assert(rel.buildDrawer(pure, 'memory:p').tasks.some(function (t) { return t.id === 't'; }), 'items 为空时人物抽屉仍能看相关任务');

        const storeStub = {
          listMemory: function () { return Promise.resolve([{ id: 'p', kind: 'person', name: '朵朵' }]); },
          createTaskStore: function () {
            return { list: function () { return Promise.resolve({ data: [{ id: 't', title: '朵朵钢琴课', state: 'done' }], error: null }); } };
          },
          listMembers: function () { return Promise.resolve([{ id: 'm1', name: '朵朵' }]); },
        };
        const homeErr = {
          createStore: function () {
            return { list: function () { return Promise.resolve({ data: null, error: { code: 'NO_SESSION' } }); } };
          },
        };
        const homeReject = {
          createStore: function () {
            return { list: function () { return Promise.reject(new Error('network')); } };
          },
        };
        return rel.loadSources({ store: storeStub, homeStore: homeErr, meId: 'me' }).then(function (s1) {
          assert(Array.isArray(s1.items) && s1.items.length === 0);
          assert(s1.memories.length === 1 && s1.tasks.length === 1, 'done 任务应保留');
          return rel.loadSources({ store: storeStub, homeStore: homeReject, meId: 'me' });
        }).then(function (s2) {
          assert(Array.isArray(s2.items) && s2.items.length === 0);
          const g = rel.computeGraph(s2, { now: NOW });
          assert(rel.buildDrawer(g, 'memory:p').tasks.some(function (t) { return t.id === 't'; }), '家记降级后抽屉任务仍正常产出');

          // createTaskStore().list 同步抛错时也只降级任务源
          const syncThrowStore = Object.assign({}, storeStub, {
            createTaskStore: function () { return { list: function () { throw new Error('boom'); } }; },
          });
          return rel.loadSources({ store: syncThrowStore, homeStore: homeErr });
        }).then(function (s3) {
          assert(s3.tasks.length === 0 && s3.memories.length === 1, '任务源同步异常只降级该源');
        });
      });
    })

    // ---------- 轻量指标 ----------
    .then(function () {
      return test('MET-01 无 wx 环境内存计数与指标公式正确', function () {
        delete global.wx;
        metrics._resetForTest();
        metrics.recordPageView();
        metrics.recordTabView('mem');
        metrics.recordTabView('rel');
        metrics.recordTabView('rel');
        metrics.recordDrawerOpen();
        metrics.recordJump(false);
        metrics.recordJump(true);
        const s = metrics.summary();
        assert.strictEqual(s.pageViews, 1);
        assert.strictEqual(s.relViews, 2);
        assert.strictEqual(s.memViews, 1);
        assert.strictEqual(s.relTabSwitchRate, 0.6667);
        assert.strictEqual(s.drawerOpenRate, 1);
        assert.strictEqual(s.avgJumps, 2);
        assert.strictEqual(s.jumpFromRel, 1);
        metrics._resetForTest();
      });
    })

    .then(function () {
      return test('MET-02 跨天自动清零与 wx 存储读写分支', function () {
        const kv = {};
        global.wx = {
          getStorageSync: function (k) { return kv[k] || ''; },
          setStorageSync: function (k, v) { kv[k] = v; },
          removeStorageSync: function (k) { delete kv[k]; },
        };
        try {
          metrics._resetForTest();
          const d1 = Date.UTC(2026, 11, 28, 4, 0, 0);
          metrics.bump('relViews', 3, d1);
          assert(kv[metrics.STORAGE_KEY] && kv[metrics.STORAGE_KEY].relViews === 3, '应写入 wx.setStorageSync');
          assert.strictEqual(metrics.summary(d1).relViews, 3);
          assert.strictEqual(metrics.summary(d1 + DAY).relViews, 0, '次日读取应清零');
          assert.strictEqual(metrics.summary(d1 + DAY).date, metrics.summary(d1 + DAY).date);
        } finally {
          delete global.wx;
          metrics._resetForTest();
        }
      });
    })

    // ---------- M2 页面桩用例 ----------
    .then(function () {
      return test('REL-13 旧测试桩（仅 listMemory / createTaskStore 抛错）onLoad 成功不崩', function () {
        return withWx({ getStorageSync: function () { return ''; }, setStorageSync: function () {} }, function () {
          const storeStub = {
            listMemory: function () {
              return Promise.resolve([
                { id: 'm1', kind: 'person', name: '朵朵', detail: '女儿' },
                { id: 'm2', kind: 'place', name: '实验小学', detail: '学校' },
              ]);
            },
            createTaskStore: function () { throw new Error('legacy stub no task store'); },
          };
          const page = loadMemoryPage(storeStub);
          page._homeStoreOverride = { createStore: function () { throw new Error('no home'); } };
          page.onLoad();
          return page.load().then(function () {
            assert.strictEqual(page.data.items.length, 2, '应正常渲染 listMemory 数据');
            assert.strictEqual(page.data.mainTab, 'mem');
            assert.strictEqual(page.data.relTotal, 0);
            page.onShow();
            const bare = { listMemory: function () { return Promise.resolve([{ id: 'm9', kind: 'prefer', name: '不吃辣' }]); } };
            const page2 = loadMemoryPage(bare);
            page2._homeStoreOverride = null;
            return page2.load().then(function () {
              assert.strictEqual(page2.data.items.length, 1);
            });
          });
        });
      });
    })

    .then(function () {
      return test('REL-14 切 tab、开视图面板、灰显 P1/P2 仅提示不跳页', function () {
        const navs = [];
        return withWx({
          getStorageSync: function () { return ''; },
          setStorageSync: function () {},
          navigateTo: function (o) { navs.push(o); },
        }, function () {
          const storeStub = {
            listMemory: function () { return Promise.resolve([{ id: 'p1', kind: 'person', name: '朵朵' }]); },
          };
          const page = loadMemoryPage(storeStub);
          page._homeStoreOverride = null;
          return page.load().then(function () {
            page.switchMainTab({ currentTarget: { dataset: { tab: 'rel' } } });
            assert.strictEqual(page.data.mainTab, 'rel');
            page.openViewSheet();
            assert.strictEqual(page.data.viewSheetOpen, true);

            page.selectSheetView({ currentTarget: { dataset: { view: 'cluster' } } });
            assert(page.data.lockedTip.indexOf('25%') >= 0, 'P1 锁定提示应含门槛');
            assert.strictEqual(page.data.mainTab, 'rel', '点击灰显 P1 不应改变当前 tab');
            assert.strictEqual(page.data.viewSheetOpen, true, '点击灰显 P1 面板保持打开以展示提示');

            page.selectSheetView({ currentTarget: { dataset: { view: 'graph' } } });
            assert(page.data.lockedTip.indexOf('30') >= 0, 'P2 锁定提示应含 30 条门槛');
            assert.strictEqual(page.data.mainTab, 'rel');

            page.selectSheetView({ currentTarget: { dataset: { view: 'mem' } } });
            assert.strictEqual(page.data.mainTab, 'mem');
            assert.strictEqual(page.data.viewSheetOpen, false);
            assert.strictEqual(navs.length, 0, '视图切换不应触发 navigateTo');
          });
        });
      });
    })

    .then(function () {
      return test('REL-15 抽屉连续跳 2 次记录 trail，backToTrail 回退与事务详情跳转', function () {
        const navs = [];
        return withWx({
          getStorageSync: function () { return ''; },
          setStorageSync: function () {},
          navigateTo: function (o) { navs.push(o); },
        }, function () {
          const storeStub = {
            listMemory: function () {
              return Promise.resolve([
                { id: 'p1', kind: 'person', name: '朵朵' },
                { id: 'p2', kind: 'prefer', name: '朵朵课程' },
                { id: 'p3', kind: 'prefer', name: '朵朵课程提醒' },
              ]);
            },
            createTaskStore: function () {
              return { list: function () { return Promise.resolve({ data: [{ id: 't77', title: '给朵朵带课程表', state: 'pending' }], error: null }); } };
            },
          };
          const page = loadMemoryPage(storeStub);
          page._homeStoreOverride = null;
          return page.load().then(function () {
            page.openNode({ currentTarget: { dataset: { key: 'memory:p1' } } });
            assert(page.data.drawer && page.data.drawer.key === 'memory:p1');
            assert.strictEqual(page.data.trail.length, 0);

            // 第 1 跳：p1 → p2
            page.openNode({ currentTarget: { dataset: { key: 'memory:p2' } } });
            assert.strictEqual(page.data.drawer.key, 'memory:p2');
            assert.deepStrictEqual(page.data.trail, ['朵朵']);

            // 第 2 跳：p2 → p3
            page.openNode({ currentTarget: { dataset: { key: 'memory:p3' } } });
            assert.strictEqual(page.data.drawer.key, 'memory:p3');
            assert.strictEqual(page.data.trail.length, 2);
            assert.strictEqual(page.data.trail[0], '朵朵');
            assert.strictEqual(page.data.trail[1], '朵朵课程');

            // 回退到第 0 个面包屑（朵朵）
            page.backToTrail({ currentTarget: { dataset: { index: 0 } } });
            assert.strictEqual(page.data.drawer.key, 'memory:p1');
            assert.strictEqual(page.data.trail.length, 0);

            // 抽屉中的任务点击跳 detail?id=
            const t = page.data.drawer.tasks[0];
            assert(t && t.id === 't77', 'p1 一度关联中应包含相关任务');
            page.openTask({ currentTarget: { dataset: { id: t.id } } });
            assert.strictEqual(navs.length, 1);
            assert.strictEqual(navs[0].url, '/pages/detail/detail?id=t77');

            page.closeDrawer();
            assert.strictEqual(page.data.drawer, null);
          });
        });
      });
    })

    .then(function () {
      return test('REL-16 WXML 无「被引用」文案，linkCount 与抽屉一致且任务进抽屉', function () {
        const fs = require('fs');
        const wxml = fs.readFileSync(path.join(__dirname, 'pages/memory/memory.wxml'), 'utf8');
        assert(wxml.indexOf('被引用') < 0, 'WXML 不应再出现「被引用」占位计数');
        assert(wxml.indexOf('item.linkCount') >= 0, 'WXML 应展示 linkCount');
        const relSection = wxml.slice(wxml.indexOf('<!-- 关系列表'), wxml.indexOf('<!-- 一跳抽屉'));
        assert(relSection.indexOf('item.weightText') < 0 && relSection.indexOf('item.kindEdgeLabel') < 0, '关系行不得再拼 weightText/kindEdgeLabel');
        assert(wxml.indexOf('item.aTagClass') >= 0 && wxml.indexOf('item.bTagClass') >= 0, '关系两端标签应使用动态颜色类');
        assert(wxml.indexOf('class="tabs"') >= 0 && wxml.indexOf('wx:if="{{mainTab === \'mem\'}}" class="tabs"') >= 0, '四档筛选仅记忆 tab 显示');

        return withWx({ getStorageSync: function () { return ''; }, setStorageSync: function () {} }, function () {
          const storeStub = {
            listMemory: function () {
              return Promise.resolve([
                { id: 'p1', kind: 'person', name: '朵朵' },
                { id: 'l1', kind: 'place', name: '实验小学' },
              ]);
            },
            createTaskStore: function () {
              return {
                list: function () {
                  return Promise.resolve({
                    data: [
                      { id: 't1', title: '接朵朵去实验小学', location: '实验小学', state: 'pending' },
                      { id: 't2', title: '送朵朵到实验小学', location: '实验小学', state: 'pending' },
                    ],
                    error: null,
                  });
                },
              };
            },
          };
          const page = loadMemoryPage(storeStub);
          page._homeStoreOverride = null;
          return page.load().then(function () {
            const row = page.data.memoryRows.filter(function (r) { return r.id === 'p1'; })[0];
            assert(row && row.linkCount === 1, '2 次共现合并为 1 条人物-地点关系，linkCount 应为 1');
            page.openNode({ currentTarget: { dataset: { key: row.key } } });
            assert.strictEqual(page.data.drawer.totalLinks, row.linkCount, '抽屉总数与列表 linkCount 一致');
            assert.strictEqual(page.data.drawer.taskTotal, 2, '来源事务收进抽屉且保留 2 条');
          });
        });
      });
    })

    .then(function () {
      return test('REL-17 截图回归：北京不再炸出 N 行、同标题来源合并计数、手提电脑不作人物建边', function () {
        const g = rel.computeGraph({
          memories: [
            { id: 'p_bj', kind: 'place', name: '北京' },
            { id: 'p_fsy', kind: 'person', name: '冯舒雅' },
            { id: 'p_pc', kind: 'person', name: '手提电脑' },
          ],
          tasks: [
            { id: 't1', title: '从北京回广州的航班', location: '北京', state: 'pending' },
            { id: 't2', title: '再去一趟北京出发', location: '北京', state: 'pending' },
            { id: 't3', title: '北京 → 广州 航班', location: '北京', state: 'pending' },
            { id: 't4', title: '北京 → 广州 航班', location: '北京', state: 'pending' },
            { id: 't5', title: '去接冯舒雅', location: '英语课课外辅导教室', state: 'pending' },
            { id: 't6', title: '开会，带上手提电脑', location: '', state: 'pending' },
          ],
          items: [],
        }, { now: NOW });

        assert(g.edges.every(function (e) {
          const a = g.nodes.get(e.aKey), b = g.nodes.get(e.bKey);
          return a.type !== 'task' && b.type !== 'task' && a.title !== '手提电脑' && b.title !== '手提电脑';
        }), 'edges 不应含事务端点或物品误抽人物「手提电脑」');

        const allRel = g.relRows.concat(g.weakRows);
        assert(allRel.every(function (r) { return r.aLabel !== '手提电脑' && r.bLabel !== '手提电脑'; }), '手提电脑不进关系行');
        const bjSummary = g.placeSummaries.filter(function (x) { return x.title === '北京'; })[0];
        assert(bjSummary && bjSummary.taskCount === 4, '北京应聚合为 1 张「关联 4 件事」卡');
        const bjDrawer = rel.buildDrawer(g, bjSummary.key);
        assert.strictEqual(bjDrawer.taskTotal, 4, '北京抽屉里能看到全部 4 件事');
        assert(bjDrawer.tasks.some(function (t) { return t.title === '北京 → 广州 航班'; }));

        // 有多次共现的关系来源计数不重复，且不含黑话/数字拼接
        const g2 = rel.computeGraph({
          memories: [{ id: 'p1', kind: 'person', name: '冯舒雅' }, { id: 'l1', kind: 'place', name: '英语课教室' }],
          tasks: [
            { id: 'a', title: '接冯舒雅去英语课教室', location: '英语课教室' },
            { id: 'b', title: '接冯舒雅去英语课教室', location: '英语课教室' },
          ],
        }, { now: NOW });
        const strong = g2.relRows[0];
        assert(strong && strong.kindText === '一起出现', 'kindText 应为人话「一起出现」');
        assert(strong.srcText.indexOf('来自 1 件事') === 0, '同标题来源按标题去重计数为 1 件事，实际：' + strong.srcText);
        assert(strong.srcText.indexOf('共现') < 0 && strong.srcText.indexOf(' · 1 · ') < 0);
      });
    })

    .then(function () {
      return test('REL-18 左右端分别点开各自抽屉，隐藏筛选不影响关系列表，长按确认删除', function () {
        const kv = {};
        const modals = [];
        const deletedIds = [];
        return withWx({
          getStorageSync: function (k) { return kv[k] || ''; },
          setStorageSync: function (k, v) { kv[k] = v; },
          removeStorageSync: function (k) { delete kv[k]; },
          showToast: function () {},
          showModal: function (o) { modals.push(o); o.success({ confirm: true }); },
        }, function () {
          const storeStub = {
            listMemory: function () {
              return Promise.resolve([
                { id: 'p1', kind: 'person', name: '冯舒雅' },
                { id: 'l1', kind: 'place', name: '北京' },
              ]);
            },
            createTaskStore: function () {
              return { list: function () { return Promise.resolve({ data: [{ id: 't1', title: '陪冯舒雅去北京', location: '北京' }], error: null }); } };
            },
            deleteMemory: function (id) {
              deletedIds.push(id);
              return Promise.resolve({ data: { id: id, deleted: true }, error: null });
            },
          };
          const page = loadMemoryPage(storeStub);
          page._placeAll = [];
          page._homeStoreOverride = null;
          return page.load().then(function () {
            // 先记忆 tab 筛选「地点」，再切关系列表：关系行不应被隐藏的地点筛选清空
            page.switchFilter({ currentTarget: { dataset: { key: 'place' } } });
            page.switchMainTab({ currentTarget: { dataset: { tab: 'rel' } } });
            assert.strictEqual(page.data.items.length, 1, '记忆列表按地点筛选生效');
            assert.strictEqual(page.data.relRows.length + page.data.weakRows.length, 1, '关系列表不受记忆筛选影响（共现 1 次进待确认线索）');
            const relRow = page.data.relRows[0] || page.data.weakRows[0];
            assert(relRow.aTagClass !== relRow.bTagClass || relRow.aKindLabel !== relRow.bKindLabel, '两端配色标签独立');

            // 点右端 bKey 开右端抽屉
            page.openNode({ currentTarget: { dataset: { key: relRow.bKey } } });
            assert.strictEqual(page.data.drawer.key, relRow.bKey);
            // 点左端 aKey 开左端抽屉
            page.openNode({ currentTarget: { dataset: { key: relRow.aKey } } });
            assert.strictEqual(page.data.drawer.key, relRow.aKey);
            page.closeDrawer();

            // 长按删除（onDeleteMemory 内部走 Promise 微任务调用 deleteMemory，需异步等待后断言）
            storeStub.listMemory = function () {
              const all = [{ id: 'p1', kind: 'person', name: '冯舒雅' }, { id: 'l1', kind: 'place', name: '北京' }];
              return Promise.resolve(all.filter(function (m) { return deletedIds.indexOf(m.id) < 0; }));
            };
            page.onDeleteMemory({ currentTarget: { dataset: { id: 'p1', name: '冯舒雅' } } });
            assert.strictEqual(modals.length, 1, '删除前必须弹确认框');
            return new Promise(function (r) { setTimeout(r, 30); }).then(function () {
              assert.strictEqual(deletedIds[0], 'p1', '确认弹窗后应调用 deleteMemory(p1)');
              assert.strictEqual(page.data.all.length, 1, '删除后记忆列表已刷新为剩余 1 条');
              return page._doDeleteMemory('l1');
            }).then(function () {
              assert.deepStrictEqual(deletedIds, ['p1', 'l1']);
              assert.strictEqual(page.data.all.length, 0, '再次删除后列表为空');
            });
          });
        });
      });
    })

    .then(function () {
      return test('REL-19 上游人物正则防「带上手提电脑/带电脑」误抽，保留正常接送人名', function () {
        const Module = require('module');
        const cloudStorePath = require.resolve('./utils/cloud-store');
        const origLoad = Module._load;
        Module._load = function (req, parent, isMain) {
          if (req === './cloud' && parent && parent.filename === cloudStorePath) return { cloud: { database: null, auth: null } };
          return origLoad.call(this, req, parent, isMain);
        };
        const prevWx = global.wx;
        global.wx = {
          getAccountInfoSync: function () { return { miniProgram: { appId: 'wx1a2b2f660be76b30' } }; },
          getStorageSync: function () { return ''; },
          setStorageSync: function () {},
          removeStorageSync: function () {},
          cloud: { init: function () {} },
        };
        let cs;
        try {
          delete require.cache[cloudStorePath];
          cs = require(cloudStorePath);
        } finally {
          Module._load = origLoad;
          delete require.cache[cloudStorePath];
          global.wx = prevWx;
        }
        const ex = cs.extractMemoryPerson;
        assert.strictEqual(ex('开会，带上手提电脑'), '');
        assert.strictEqual(ex('上班带电脑'), '');
        assert.strictEqual(ex('带上雨伞出门'), '');
        assert.strictEqual(ex('周四接冯舒雅放学'), '冯舒雅');
        assert.strictEqual(ex('接朵朵回家'), '朵朵');
        assert.strictEqual(rel.isLikelyPersonName('手提电脑'), false);
        assert.strictEqual(rel.isLikelyPersonName('冯舒雅'), true);
      });
    });
}

function withWx(mock, fn) {
  const prev = global.wx;
  global.wx = mock;
  let res;
  try { res = fn(); } catch (e) { global.wx = prev; throw e; }
  return Promise.resolve(res).then(function (v) { global.wx = prev; return v; }, function (e) { global.wx = prev; throw e; });
}

const Module = require('module');
const path = require('path');
const memPagePath = path.resolve(__dirname, 'pages/memory/memory.js');

function loadMemoryPage(storeStub, homeStoreStub) {
  let pageDef = null;
  const origLoad = Module._load;
  global.Page = function (cfg) { pageDef = cfg; };
  Module._load = function (req, parent, isMain) {
    if (req === '../../utils/store' && parent && parent.filename === memPagePath) return storeStub;
    return origLoad.call(this, req, parent, isMain);
  };
  try {
    delete require.cache[memPagePath];
    require(memPagePath);
  } finally {
    Module._load = origLoad;
    delete global.Page;
  }
  if (!pageDef) throw new Error('Page 未注册');
  const page = Object.assign({}, pageDef, {
    data: JSON.parse(JSON.stringify(pageDef.data)),
    _memAll: [],
    _relAll: [],
    _weakAll: [],
    _placeAll: [],
    _unlinkedAll: [],
    _graph: null,
    _trailKeys: [],
    _tabInited: false,
    _skipNextShow: false,
    setData(patch, cb) {
      const self = this;
      Object.keys(patch).forEach(function (k) {
        if (k.indexOf('.') >= 0) {
          const parts = k.split('.');
          let obj = self.data;
          for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
          obj[parts[parts.length - 1]] = patch[k];
        } else {
          self.data[k] = patch[k];
        }
      });
      if (cb) cb();
    },
  });
  return page;
}

run().then(function () {
  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fail) process.exitCode = 1;
}).catch(function (e) {
  console.error('测试异常：', e);
  process.exitCode = 1;
});
