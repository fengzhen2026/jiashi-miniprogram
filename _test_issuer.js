// 家藏 · 平台（issuer）定向测试：读写映射 / 截断 / 搜索 / 历史 / 同名更新白名单 / 预置与最近使用
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};
const calls = [];
const sim = { noIssuerCol: false };
let session = { user: { id: 'u1', name: '爸爸' } };
let tableData = { home_items: [], home_item_moves: [], home_item_old_locations: [], home_item_history: [] };
function chain(table) {
  const q = {
    _where: {},
    select() { calls.push(table + '.select'); return q; },
    eq(k, v) { q._where[k] = v; return q; },
    order() { return q; },
    insert(rows) {
      const arr = Array.isArray(rows) ? rows : [rows];
      if (sim.noIssuerCol && arr.some((r) => r && r.issuer !== undefined)) {
        const res = Promise.resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'issuer' column of 'home_items' in the schema cache" } });
        res.select = () => res;
        return res;
      }
      const made = arr.map((r, i) => Object.assign({ id: Date.now() + i, owner_id: session.user.id }, r));
      tableData[table] = tableData[table].concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) {
      q._updateRow = row;
      q._err = (sim.noIssuerCol && row && row.issuer !== undefined)
        ? { code: 'PGRST204', message: "Could not find the 'issuer' column of 'home_items' in the schema cache" }
        : null;
      return q;
    },
    delete() { q._deleteMode = true; return q; },
    then(onOk, onFail) { return q._final().then(onOk, onFail); },
    _final() {
      if (q._deleteMode) {
        let removed = [];
        tableData[table] = tableData[table].filter((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (hit) removed.push(r); return !hit;
        });
        return Promise.resolve({ data: removed, error: null });
      }
      if (q._err) return Promise.resolve({ data: null, error: q._err });
      if (q._updateRow !== undefined) {
        let affected = [];
        tableData[table] = tableData[table].map((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (!hit) return r;
          const nr = Object.assign({}, r, q._updateRow); affected.push(nr); return nr;
        });
        return Promise.resolve({ data: affected, error: null });
      }
      let rows = tableData[table].slice();
      Object.keys(q._where).forEach((k) => {
        rows = rows.filter((r) => String(r[k]) === String(q._where[k]));
      });
      return Promise.resolve({ data: rows, error: null });
    },
  };
  return q;
}
const cloudPath = require.resolve('./utils/cloud');
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true,
  exports: {
    cloud: {
      auth: { getSession: () => Promise.resolve({ data: session, error: null }) },
      database: { from: (t) => chain(t) },
    },
  },
};
const home = require('./utils/home-store');
const store = home.createStore();
let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

// P1 预置：按标题关键词给平台
ok(home.issuerPresets('加油卡', '卡券')[0] === '中石化', 'P1a 加油卡 → 中石化');
ok(home.issuerPresets('充电卡', '卡券').indexOf('特来电') >= 0, 'P1b 充电卡 → 特来电');
ok(home.issuerPresets('视频会员', '卡券').indexOf('腾讯视频') >= 0, 'P1c 视频会员 → 腾讯视频');
ok(home.issuerPresets('车险保单', '票据').indexOf('人保') >= 0, 'P1d 车险 → 人保');
ok(home.issuerPresets('身份证号', '证件').length === 0, 'P1e 证件不硬塞平台 chips');
ok(home.issuerPresets('租房合同', '合同').indexOf('自如') >= 0, 'P1f 合同 → 自如');

// P2 最近使用置顶（最多 6 个，去重）
home.touchIssuer('中石化');
home.touchIssuer('特来电');
home.touchIssuer('中石化');
const rec = home.readRecentIssuers();
ok(rec[0] === '中石化' && rec[1] === '特来电' && rec.length === 2, 'P2a 最近使用去重置顶', rec);
const opts = home.issuerOptions('加油卡', '卡券');
ok(opts[0] === '中石化' && opts.indexOf('特来电') >= 0 && opts.indexOf('壳牌') >= 0, 'P2b options = 最近 + 预置', opts);

let itemId = 0;
store.create({ title: '中石化加油卡', location: '', space: '玄关', category: '卡券', type: 'info', value: '1000', issuer: '中石化' }).then(function (r) {
  ok(!r.error && r.data && r.data.issuer === '中石化', 'P3a create 返回 issuer', r && r.data);
  itemId = r.data.id;
  const row = tableData.home_items.find(function (x) { return x.id === itemId; });
  ok(row && row.issuer === '中石化', 'P3b 落库 issuer 列', row);
  // 物品类不写平台
  return store.create({ title: '冬季手套', location: '玄关抽屉', space: '玄关', category: '衣物', type: 'item', issuer: '中石化' });
}).then(function (r2) {
  const item = tableData.home_items.find(function (x) { return x.title === '冬季手套'; });
  // itemToRow 不区分类型都会写 issuer 列（仅保存时页面已对 item 置空）；这里校验超长截断
  return store.create({ title: '长平台卡', location: '', space: '玄关', category: '卡券', type: 'info', issuer: '一个非常非常非常非常非常非常非常非常非常长的平台名称' });
}).then(function (r3) {
  const row3 = tableData.home_items.find(function (x) { return x.title === '长平台卡'; });
  ok(row3 && row3.issuer.length === 20, 'P3c issuer 截断 20 字', row3 && row3.issuer && row3.issuer.length);
  // 搜索覆盖 issuer
  const all = tableData.home_items.map(function (row) { return home._rowToItem(row, 'u1'); });
  const hit = store.search('石化', all).data;
  ok(hit.length === 1 && hit[0].title === '中石化加油卡', 'P4 搜索命中平台', hit.map(function (x) { return x.title; }));
  const hit2 = store.search('特来电', all).data;
  ok(hit2.length === 0, 'P4b 未命中不返回');
  // 更新 + 历史标签
  return store.update(itemId, { issuer: '中石油' });
}).then(function (r5) {
  ok(!r5.error && r5.data.issuer === '中石油', 'P5a update issuer', r5 && r5.data);
  const hrows = tableData.home_item_history.filter(function (h) { return h.item_id === itemId && h.action === 'edit'; });
  ok(hrows.some(function (h) { return (h.to_value || '').indexOf('平台：中石化 → 中石油') >= 0; }), 'P5b 历史记平台变更', hrows.map(function (h) { return h.to_value; }));
  // 同名更新白名单含 issuer
  return store.updateLocked(itemId, { issuer: '壳牌', visibility: 'family' });
}).then(function (r6) {
  ok(!r6.error && r6.data.issuer === '壳牌', 'P6a updateLocked 透传 issuer', r6 && r6.data);
  ok(r6.data.visibility === 'only_me', 'P6b updateLocked 仍锁 visibility');
  // 清空
  return store.update(itemId, { issuer: '' });
}).then(function (r7) {
  ok(!r7.error && r7.data.issuer === '', 'P7 清空平台→空串（前端显「未填平台」）', r7 && r7.data);
}).then(function () {
  // P8 同名判定加平台维度
  const items = [
    { id: 1, title: '加油卡', type: 'info', issuer: '中石化', canEdit: true },
    { id: 2, title: '加油卡', type: 'info', issuer: '中石油', canEdit: true }
  ];
  ok(home.findSameTitle('加油卡', items, 'info', '中石化').id === 1, 'P8a 同平台才算同名');
  ok(home.findSameTitle('加油卡', items, 'info', '壳牌') === null, 'P8b 不同平台不算同名（中石化/中石油各自独立）');
  ok(home.findSameTitle('加油卡', items, 'info').id === 1, 'P8c 未传 issuer 保持旧行为');
  ok(home.findSameTitle('加油卡', items, 'info', '').id === 1, 'P8d 空 issuer 不按平台收窄');
  ok(home.findSameTitle('加油卡', items, 'item', '中石化') !== null, 'P8e 物品类不吃 issuer 维度');
  // P9 软必填判定
  ok(home.issuerRequired('卡券', '随便什么') === true, 'P9a 卡券必提示');
  ok(home.issuerRequired('合同', '租房') === true, 'P9b 合同必提示');
  ok(home.issuerRequired('证件', '身份证') === false, 'P9c 证件不提示');
  ok(home.issuerRequired('', '腾讯视频会员') === true, 'P9d 会员类标题提示');
  ok(home.issuerRequired('账号', '宽带账号') === false, 'P9e 账号不提示');
  // P10 空标题 chips 回退（不依赖标题关键词也能看到平台选项）
  ok(home.issuerPresets('', '').length > 0, 'P10a 空标题给默认预置 chips');
  ok(home.issuerPresets('', '证件').length === 0, 'P10b 证件仍不给预置');
  // P11 云库未迁移时 create 降级重试
  sim.noIssuerCol = true;
  return store.create({ title: '降级测试卡', location: '', space: '玄关', category: '卡券', type: 'info', value: '1', issuer: '中石化' });
}).then(function (r8) {
  sim.noIssuerCol = false;
  ok(!r8.error && r8.data && r8.data.title === '降级测试卡', 'P11a 未迁移列时 create 降级保存成功', r8 && r8.error);
  ok(r8.data && r8.data.issuer === '', 'P11b 降级后 issuer 读回为空串');
  const row8 = tableData.home_items.find(function (x) { return x.title === '降级测试卡'; });
  ok(row8 && row8.issuer === undefined, 'P11c 降级行不写 issuer 列');
  const items8 = tableData.home_items.map(function (row) { return home._rowToItem(row, 'u1'); });
  const it8 = items8.find(function (x) { return x.title === '降级测试卡'; });
  ok(!!it8 && home.issuerRequired(it8.category, it8.title) === true, 'P11d 未填平台的新卡可被标「未填平台」');
  // P12 云库未迁移时 update 降级重试
  sim.noIssuerCol = true;
  return store.update(it8.id, { issuer: '中石油' });
}).then(function (r9) {
  sim.noIssuerCol = false;
  ok(!r9.error && r9.data && r9.data.title === '降级测试卡', 'P12 未迁移列时 update 降级成功', r9 && r9.error);
}).then(function () {
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('ERROR', e && e.stack || e);
  process.exit(1);
});
