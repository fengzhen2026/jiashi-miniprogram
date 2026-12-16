// 家藏录入推荐定向测试：词库联想 / 旧位置排除 / 可见性锁定 / 词表持久化 / 前缀归并
const path = require('path');
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};

const calls = [];
const user = { id: 'u1', name: '爸爸' };
const tableData = {
  home_items: [
    { id: 1, owner_id: 'u1', title: '手套', location: '玄关柜第二层', space: '玄关', category: '衣物', note: '', visibility: 'only_me', family_id: null, verified_at: null, created_at: '', updated_at: '' },
    { id: 2, owner_id: 'u1', title: '围巾', location: '衣柜上层', space: '卧室', category: '衣物', note: '', visibility: 'core_family', family_id: 42, verified_at: null, created_at: '', updated_at: '' },
    { id: 3, owner_id: 'u2', title: '证件照', location: '书房抽屉', space: '书房', category: '证件', note: '', visibility: 'core_family', family_id: 42, verified_at: null, created_at: '', updated_at: '' },
  ],
  home_item_history: [],
};
let failTable = null;

function chain(table) {
  const q = {
    _where: {}, _order: null,
    select() { calls.push(table + '.select'); return q; },
    eq(k, v) { calls.push(table + '.eq:' + k); q._where[k] = v; return q; },
    order() { calls.push(table + '.order'); return q; },
    insert(rows) {
      calls.push(table + '.insert');
      const arr = Array.isArray(rows) ? rows : [rows];
      const made = arr.map((r, i) => Object.assign({ id: Date.now() + i, owner_id: user.id }, r));
      tableData[table] = tableData[table].concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) { calls.push(table + '.update'); q._updateRow = row; return q; },
    delete() { calls.push(table + '.delete'); q._deleteMode = true; return q; },
    then(onOk, onFail) { return q._final().then(onOk, onFail); },
    _final() {
      if (q._deleteMode) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'fail' } });
        const removed = [];
        tableData[table] = tableData[table].filter((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (hit) removed.push(r); return !hit;
        });
        return Promise.resolve({ data: removed, error: null });
      }
      if (q._updateRow !== undefined) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'fail' } });
        const affected = [];
        tableData[table] = tableData[table].map((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (!hit) return r;
          const nr = Object.assign({}, r, q._updateRow); affected.push(nr); return nr;
        });
        return Promise.resolve({ data: affected, error: null });
      }
      let rows = tableData[table].slice();
      Object.keys(q._where).forEach((k) => { rows = rows.filter((r) => String(r[k]) === String(q._where[k])); });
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
      auth: { getSession: () => Promise.resolve({ data: { user }, error: null }) },
      database: { from: (t) => chain(t) },
    },
  },
};

const home = require('./utils/home-store');
const store = home.createStore();
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' | ' + JSON.stringify(extra) : '')); }
}

(async function () {
  const items = (await store.list()).data;
  // 1 词库联想
  let sug = home.suggestTitles('手', items, 5);
  ok('词库联想命中手套', sug.some((x) => x.text === '手套'), sug.map((x) => x.text));
  ok('联想上限5条', sug.length <= 5, sug.length);
  // 2 历史带出
  const hit = home.suggestTitles('手套', items, 5).find((x) => x.source === 'history');
  ok('历史联想带 item 引用', !!(hit && hit.item && hit.item.location === '玄关柜第二层'), hit);
  // 3 旧位置排除：联想只读当前 location 数组
  ok('联想不读旧位置索引', home.suggestLocations('阳台', items, 5).length === 0, '阳台为旧位置');
  ok('当前位置可联想', home.suggestLocations('玄关', items, 5).some((x) => x.text === '玄关柜第二层'));
  // 4 同名检测
  const same = home.findSameTitle('手套', items);
  ok('同名命中自己可编辑', !!same && same.canEdit === true && same.id === 1, same);
  const other = home.findSameTitle('证件照', items);
  ok('他人同名不可编辑', !!other && other.canEdit === false, other);
  ok('非同名返回null', home.findSameTitle('不存在的东西', items) === null);
  // 5 可见性锁定更新
  const before = tableData.home_items.find((x) => x.id === 2);
  ok('更新前为core_family', before.visibility === 'core_family', before.visibility);
  const locked = await store.updateLocked(2, { title: '围巾', location: '衣柜第二层', visibility: 'only_me' });
  ok('锁定更新成功', !locked.error, locked.error);
  const after = tableData.home_items.find((x) => x.id === 2);
  ok('可见性未被降级', after.visibility === 'core_family', after.visibility);
  ok('family_id 未被改写', after.family_id === 42, after.family_id);
  ok('位置已更新', after.location === '衣柜第二层', after.location);
  // 6 自定义词表
  const r1 = home.addCustomVocab('space', '杂物间');
  ok('自定义空间写入', r1.data.includes('杂物间') && r1.error === null, r1);
  const r2 = home.addCustomVocab('space', '杂物间');
  ok('重复添加幂等', r2.exists === true, r2);
  ok('词表不含条目内容', !JSON.stringify(mem['jiashi_jiacang_custom_vocab_v1']).includes('手套'), mem['jiashi_jiacang_custom_vocab_v1']);
  ok('录入与整理共用词表', home.allSpaces().includes('杂物间') && home.allSpaces().includes('玄关'));
  // 7 前缀归并
  home.addCustomVocab('space', '客厅柜子');
  const active = '客厅';
  const hitPrefix = home.allSpaces().filter((x) => x === active || x.indexOf(active) === 0);
  ok('前缀归并命中客厅柜子', hitPrefix.includes('客厅柜子'), hitPrefix);
  // 8 推断
  ok('分类推断手套→衣物', home.guessCategory('冬季手套') === '衣物', home.guessCategory('冬季手套'));
  ok('分类推断证件照→证件', home.guessCategory('证件照') === '证件', home.guessCategory('证件照'));
  ok('空间推断含玄关', home.guessSpace('玄关柜第二层') === '玄关', home.guessSpace('玄关柜第二层'));
  ok('无法推断返回空', home.guessSpace('某个地方') === '', home.guessSpace('某个地方'));

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('EXCEPTION', e); process.exit(1); });
