// 家藏数据层定向测试：mock cloud，验证字段映射/搜索/写入顺序/回滚/RLS边界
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
let failTable = null;

function chain(table) {
  const q = {
    _where: {}, _order: null,
    select() { calls.push(table + '.select'); return q; },
    eq(k, v) { calls.push(table + '.eq:' + k); q._where[k] = v; return q; },
    order() { calls.push(table + '.order'); return q; },
    insert(rows) {
      calls.push(table + '.insert');
      if (failTable === table) return Promise.resolve({ data: null, error: { message: 'insert fail' } });
      const arr = Array.isArray(rows) ? rows : [rows];
      // 模拟数据库 default auth.uid()：未显式给 owner_id 时由服务端填充
      const made = arr.map((r, i) => Object.assign({ id: Date.now() + i, owner_id: session.user.id }, r));
      tableData[table] = tableData[table].concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) {
      calls.push(table + '.update');
      q._updateRow = row;
      return q;
    },
    delete() {
      calls.push(table + '.delete');
      q._deleteMode = true;
      return q;
    },
    then(onOk, onFail) { return q._final().then(onOk, onFail); },
    _final() {
      if (q._deleteMode) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'delete fail' } });
        let removed = [];
        tableData[table] = tableData[table].filter((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (hit) removed.push(r); return !hit;
        });
        return Promise.resolve({ data: removed, error: null });
      }
      if (q._updateRow !== undefined) {
        if (failTable === table) return Promise.resolve({ data: null, error: { message: 'update fail' } });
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
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' | ' + JSON.stringify(extra) : '')); }
}

(async function () {
  // 字段映射默认值
  const mapped = home._itemToRow({ title: ' 手套 ', location: ' 玄关柜 ', visibility: 'xx' }, { session, family: null });
  ok('默认私密 only_me', mapped.row.visibility === 'only_me', mapped);
  ok('私密不写 family_id', mapped.row.family_id === undefined, mapped);
  ok('标题位置去空格', mapped.row.title === '手套' && mapped.row.location === '玄关柜', mapped.row);

  // 无家庭可建私密
  mem['jiashi_family_ctx_v1'] = null;
  let r = await store.create({ title: '手套', location: '玄关柜第二层', space: '玄关', visibility: 'only_me' });
  ok('无家庭可建私密', !r.error && r.data && r.data.id, r);
  ok('私密不调 NO_FAMILY', !(r.error && r.error.code === 'NO_FAMILY'), r.error);

  // 无家庭共享被拦截
  r = await store.create({ title: '证件照', location: '书房', visibility: 'core_family' });
  ok('无家庭共享被拦截', r.error && r.error.code === 'NO_FAMILY', r.error);

  // 有家庭可建共享并带 family_id
  mem['jiashi_family_ctx_v1'] = { familyId: 42, familyName: '我们的家' };
  r = await store.create({ title: '围巾', location: '衣柜上层', space: '卧室', visibility: 'core_family' });
  ok('有家庭可建共享', !r.error && r.data, r);
  const sharedRow = tableData.home_items.find((x) => x.title === '围巾');
  ok('共享写入 family_id=42', sharedRow && sharedRow.family_id === 42, sharedRow);

  // 搜索命中当前位置
  let s = store.search('玄关', store.list ? (await store.list()).data : [], []);
  ok('搜索命中当前位置', s.data.some((x) => x.title === '手套'), s.data);

  // 搜索命中旧位置并打标
  const items = (await store.list()).data;
  const old = [{ itemId: items[0].id, oldLocation: '阳台旧箱' }];
  s = store.search('阳台', items, old);
  ok('搜索命中旧位置', s.data.some((x) => x.matchedOld), s.data);

  // 空关键词返回全部
  s = store.search('', items, old);
  ok('空关键词返回全部', s.data.length === items.length, s.data.length);

  // 批量整理写入顺序：moves.insert 在 home_items.update 之前
  calls.length = 0;
  const target = tableData.home_items.find((x) => x.title === '手套');
  r = await store.moveBatch([{
    id: target.id, title: '手套', visibility: 'only_me',
    fromLocation: '玄关柜第二层', fromSpace: '玄关',
    toLocation: '书房抽屉', toSpace: '书房',
  }]);
  ok('批量整理成功', !r.error && r.data && r.data.applied === 1, r);
  const iMove = calls.indexOf('home_item_moves.insert');
  const iUpdate = calls.indexOf('home_items.update');
  const iIndex = calls.indexOf('home_item_old_locations.insert');
  ok('写入顺序 日志→记录→旧索引', iMove >= 0 && iUpdate > iMove && iIndex > iUpdate, calls);

  // 更新失败触发回滚
  const target2 = tableData.home_items.find((x) => x.title === '围巾');
  const beforeLoc = target2.location;
  failTable = 'home_items';
  calls.length = 0;
  r = await store.moveBatch([{
    id: target2.id, title: '围巾', visibility: 'core_family',
    fromLocation: beforeLoc, fromSpace: '卧室', toLocation: '客厅', toSpace: '客厅',
  }]);
  ok('更新失败被回滚', r.error && r.error.code === 'BATCH_ROLLED_BACK', r.error);
  ok('回滚删日志与旧索引', calls.includes('home_item_moves.delete') && calls.includes('home_item_old_locations.delete'), calls);
  failTable = null;

  // 整批撤销：恢复 from 位置
  const mv = tableData.home_item_moves[0];
  if (mv) {
    const before = tableData.home_items.find((x) => x.id === mv.item_id).location;
    r = await store.undoBatch(mv.batch_id);
    ok('整批撤销成功', !r.error && r.data.reverted >= 1, r);
    const after = tableData.home_items.find((x) => x.id === mv.item_id).location;
    ok('撤销恢复 from 位置', after === mv.from_location, { before, after, from: mv.from_location });
  } else {
    ok('整批撤销成功', false, '无日志可测');
  }

  // canEdit：只把创建者自己的记录标记为可编辑
  tableData.home_items.push({
    id: 9999, owner_id: 'u2', title: '他人共享', location: '客厅', space: '客厅',
    category: '', note: '', photo_key: '', visibility: 'core_family', family_id: 42,
    verified_at: null, view_count: 0,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  const lr = await store.list();
  const other = (lr.data || []).find(x => x.id === 9999);
  const mine = (lr.data || []).find(x => x.id !== 9999);
  ok('他人共享记录 canEdit=false', !!other && other.canEdit === false, other);
  ok('自己的记录 canEdit=true', !!mine && mine.canEdit === true, mine);

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('EXCEPTION', e); process.exit(1); });
