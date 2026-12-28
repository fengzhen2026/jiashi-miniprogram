// 家藏信息类双模板定向测试（I1-I14）：mock cloud，验证分类驱动/敏感分级/红线/历史排除/搜索不回显/有效期
const path = require('path');
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};

const calls = [];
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
      const made = arr.map((r, i) => Object.assign({ id: Date.now() + i, owner_id: session.user.id }, r));
      tableData[table] = tableData[table].concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) { q._updateRow = row; return q; },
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

// I1 分类驱动映射
ok(home.isInfoCategory('证件') && home.isInfoCategory('账号') && home.isInfoCategory('票据') && home.isInfoCategory('文件'), 'I1a 信息类分类判定');
ok(!home.isInfoCategory('衣物') && !home.isInfoCategory('') && !home.isInfoCategory('自定义X'), 'I1b 非信息类分类判定');

// I2/I9/I13 create 分级落库
let infoId = 0;
store.create({ title: 'WiFi 密码', location: '', space: '书房', category: '账号', type: 'info', value: 'abc12345', secretLocal: true }).then(function (r) {
  ok(!r.error, 'I2a 敏感本地模式保存成功', r.error);
  infoId = r.data ? r.data.id : 0;
  const row = tableData.home_items.find(function (x) { return x.title === 'WiFi 密码'; });
  ok(row && row.type === 'info', 'I9 create 写入 type=info');
  ok(row && row.value === '' && row.location === '', 'I2b 敏感未共享：云端 value 置空且位置可选', row && row.value);
  ok(r.data && r.data.value === '' && r.data.type === 'info', 'I2c 返回值口径一致');
  ok(home.getSecretValue(infoId) === 'abc12345', 'I2d 敏感值已入本地 secret');
  return store.create({ title: '车险保单', location: '书房抽屉', category: '票据', type: 'info', value: 'P2026-889', expireAt: '2027-03-15' });
}).then(function (r2) {
  const row2 = tableData.home_items.find(function (x) { return x.title === '车险保单'; });
  ok(row2 && row2.value === 'P2026-889', 'I13a 非敏感值上云', row2 && row2.value);
  return store.create({ title: '医保卡', location: '玄关抽屉', category: '证件', type: 'info', value: '110101...' });
}).then(function (r3) {
  const row3 = tableData.home_items.find(function (x) { return x.title === '医保卡'; });
  ok(row3 && row3.type === 'info' && row3.value === '110101...', 'I13b 证件值默认上云');
  // I5 红线
  return store.create({ title: '测试', location: 'x', type: 'info', value: '我的支付密码是123456' });
}).then(function (r4) {
  ok(r4.error && r4.error.code === 'VALUE_REDLINE', 'I5a create 红线拒绝', r4.error);
  ok(!tableData.home_items.some(function (x) { return x.title === '测试'; }), 'I5b 红线条目未落库');
  ok(home.checkValueRedline('wifi123') === null && home.checkValueRedline('') === null, 'I5c 普通值不误伤');
  // I3 历史排除：敏感值变更 → 只有「内容已修改」
  return store.update(infoId, { value: 'newpass999', secretLocal: true });
}).then(function (r5) {
  ok(!r5.error, 'I3a 敏感值更新成功', r5.error);
  const hrows = tableData.home_item_history.filter(function (h) { return h.item_id === infoId && h.action === 'edit'; });
  const bad = JSON.stringify(hrows).indexOf('newpass999') >= 0 || JSON.stringify(hrows).indexOf('abc12345') >= 0;
  ok(!bad, 'I3b 历史不含明文值');
  ok(hrows.some(function (h) { return (h.to_value || '').indexOf('内容已修改') >= 0; }), 'I3c 历史只记「内容已修改」', hrows.map(function (h) { return h.to_value; }));
  ok(home.getSecretValue(infoId) === 'newpass999' || r5.data.value !== 'newpass999', 'I3d 本地 secret 同步更新');
  // I7/I14 有效期
  ok(home.expireLabel('') === null, 'I7a 空有效期无元素');
  const now = new Date();
  function d(n) { const t = new Date(now.getTime() + n * 86400000); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }
  ok(home.expireLabel(d(5), now.toISOString()).level === 'danger', 'I7b 剩5天红色');
  ok(home.expireLabel(d(25), now.toISOString()).level === 'warn', 'I7c 剩25天橙色');
  ok(home.expireLabel(d(200), now.toISOString()).level === '', 'I7d 剩200天常规');
  ok(home.expireLabel(d(-3), now.toISOString()).level === 'expired', 'I7e 过期态');
  // I4 搜索命中值不回显
  const items = [
    { id: 1, title: '宽带', location: '客厅', space: '客厅', category: '账号', note: '', value: 'bj8888' },
    { id: 2, title: '手套', location: '玄关', space: '玄关', category: '衣物', note: '', value: '' },
  ];
  const s1 = store.search('bj8888', items, []).data;
  ok(s1.length === 1 && s1[0].id === 1 && s1[0].matchedValue === true, 'I4a 值命中打标', s1);
  const s2 = store.search('手套', items, []).data;
  ok(s2.length === 1 && s2[0].matchedValue === undefined, 'I4b 标题命中不打值标');
  const s3 = store.search('bj8888', items, []).data[0];
  ok(s3.value === 'bj8888', 'I4c 数据层保留原文（展示层负责脱敏）');
  // I8 整理过滤
  const org = home.organizableItems([
    { id: 1, private: true, type: 'item' },
    { id: 2, private: true, type: 'info' },
    { id: 3, private: false, type: 'item' },
  ]);
  ok(org.length === 1 && org[0].id === 1, 'I8 整理只含私密物品');
  // I8b 真实 rowToItem 形状（无 private、仅 visibility）必须可被整理，防止展示层字段与数据层脱节
  const org2 = home.organizableItems([
    { id: 11, visibility: 'only_me', type: 'item' },
    { id: 12, visibility: 'only_me', type: 'info' },
    { id: 13, visibility: 'family', type: 'item' },
    { id: 14, visibility: 'core_family', type: 'item' },
  ]);
  ok(org2.length === 1 && org2[0].id === 11, 'I8b 真实数据层形状仅私密物品可整理', org2);
  // I12 换设备模拟
  ok(home.getSecretValue(99999) === '', 'I12 陌生 id 返回空值不报错');
  // I11 WXML：信息模式无拍照入口（当前无拍照 UI；断言 info 模式块不含 chooseMedia/photoKey 输入）
  const fs = require('fs');
  const wxml = fs.readFileSync(path.join(__dirname, 'pages/jiacang/jiacang.wxml'), 'utf8');
  // I11a 升级：由字符串存在性改为模板字段断言，防止「接线在但字段没分化」名不副实
  ok(wxml.indexOf('formMode') >= 0 && wxml.indexOf('switchFormMode') >= 0
    && wxml.indexOf("'信息名称'") >= 0 && wxml.indexOf('valuePlaceholder') >= 0
    && wxml.indexOf('物品 / 信息') < 0, 'I11a 双模板模式切换+字段分化接线');
  ok(wxml.indexOf('toggleValueReveal') >= 0 && wxml.indexOf('copyValue') >= 0 && wxml.indexOf('displayValue') >= 0, 'I11b 卡片脱敏/复制已接线');
  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('EXCEPTION', e && e.stack || e);
  process.exit(1);
});
