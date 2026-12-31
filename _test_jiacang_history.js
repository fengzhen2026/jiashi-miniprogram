// 家藏变更历史定向测试：留痕写入顺序/合并/降级/级联/合并展示/元信息回退
const path = require('path');
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};

const calls = [];
const user = { id: 'u1', name: '爸爸' };
let failTable = null;
const now = '2026-12-10T10:00:00.000Z';
const tableData = {
  home_items: [
    { id: 1, owner_id: 'u1', owner_name: '爸爸', title: '学历证书', location: '玄关第二层', space: '玄关', category: '证件', note: '不要忘了', visibility: 'core_family', family_id: 42, verified_at: null, view_count: 0, created_at: now, updated_at: now, updated_by: 'u1', updated_by_name: '爸爸' },
    { id: 2, owner_id: 'u2', owner_name: '妈妈', title: '围巾', location: '衣柜', space: '卧室', category: '衣物', note: '', visibility: 'core_family', family_id: 42, created_at: now, updated_at: now },
  ],
  home_item_history: [],
  home_item_moves: [
    { id: 50, owner_id: 'u1', family_id: 42, item_id: 1, batch_id: 'b1', from_location: '阳台', to_location: '玄关第二层', from_space: '阳台', to_space: '玄关', visibility: 'core_family', created_at: '2026-12-12T10:00:00.000Z' },
  ],
  home_item_old_locations: [
    { id: 60, owner_id: 'u1', family_id: 42, item_id: 1, old_location: '阳台', old_space: '阳台', visibility: 'core_family', created_at: now, batch_id: 'b1' },
  ],
};

function chain(table) {
  const q = {
    _where: {}, _updateRow: undefined, _deleteMode: false,
    select() { calls.push(table + '.select'); return q; },
    eq(k, v) { calls.push(table + '.eq:' + k); q._where[k] = v; return q; },
    order() { calls.push(table + '.order'); return q; },
    insert(rows) {
      calls.push(table + '.insert');
      if (failTable === table) {
        const bad = Promise.resolve({ data: null, error: { message: 'fail' } });
        bad.select = () => bad;
        return bad;
      }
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
mem['jiashi_family_ctx_v1'] = { familyId: 42, familyName: '我们的家' };
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' | ' + JSON.stringify(extra) : '')); }
}

(async function () {
  // 1 diffSummary 纯函数
  const oldRow = tableData.home_items[0];
  let sum = home._diffSummary(oldRow, oldRow, { title: '学历证书', location: '玄关第二层' });
  ok('无变化返回 null', sum === null, sum);
  sum = home._diffSummary(oldRow, oldRow, { title: '学历证书2', location: '书房' });
  ok('多字段合并一条', sum && sum.indexOf('名称') >= 0 && sum.indexOf('位置') >= 0 && sum.indexOf('；') >= 0, sum);
  sum = home._diffSummary(oldRow, oldRow, { visibility: 'only_me' });
  ok('可见性变化有摘要', sum && sum.indexOf('可见性') >= 0 && sum.indexOf('仅自己可见') >= 0, sum);

  // 1b 内容留痕分级：共享值记「旧 → 新」；敏感值（本机私密）只记「内容已修改」
  const sharedRow = { id: 77, owner_id: 'u1', value: '票据号 A123', visibility: 'core_family', family_id: 42 };
  let sv = home._diffSummary(sharedRow, sharedRow, { value: '票据号 B456' });
  ok('共享值记旧值新值', sv && sv.indexOf('内容：票据号 A123 → 票据号 B456') >= 0, sv);
  sv = home._diffSummary(sharedRow, sharedRow, { value: '机密内容', secretLocal: true });
  ok('共享转私密不记新值明文', sv === '内容已修改', sv);
  home.setSecretValue(77, '本地密码123');
  const secretRow = { id: 77, owner_id: 'u1', value: '', visibility: 'only_me', family_id: null };
  sv = home._diffSummary(secretRow, secretRow, { value: '新密码456' });
  ok('本机敏感值只记已修改', sv === '内容已修改', sv);
  sv = home._diffSummary(secretRow, secretRow, { value: '转成共享的明文', secretLocal: false });
  ok('私密转共享也不记旧密文', sv === '内容已修改', sv);
  home.setSecretValue(77, '');

  // 1c 到期日 / 照片留痕（遗漏点补充）
  const expRow = { id: 78, owner_id: 'u1', expire_at: '2026-01-01', visibility: 'core_family', family_id: 42 };
  let se = home._diffSummary(expRow, expRow, { expireAt: '2026-02-01' });
  ok('到期日留痕 旧→新', se && se.indexOf('到期日：2026-01-01 → 2026-02-01') >= 0, se);
  se = home._diffSummary(expRow, expRow, { expireAt: '' });
  ok('到期日清空记「→ 空」', se && se.indexOf('到期日：2026-01-01 → 空') >= 0, se);
  const phRow = { id: 79, owner_id: 'u1', photo_key: 'ph1', visibility: 'core_family', family_id: 42 };
  let sp = home._diffSummary(phRow, phRow, { photoKey: 'ph2' });
  ok('照片更换记事件', sp && sp.indexOf('照片已更换') >= 0, sp);
  sp = home._diffSummary(phRow, phRow, { photoKey: '' });
  ok('照片移除记事件', sp && sp.indexOf('照片已移除') >= 0, sp);
  sp = home._diffSummary({ id: 80, owner_id: 'u1', visibility: 'only_me' }, {}, { photoKey: 'ph9' });
  ok('照片添加记事件', sp && sp.indexOf('照片已添加') >= 0, sp);

  // 2 普通编辑顺序：读旧 → update → history.insert
  calls.length = 0;
  let r = await store.update(1, { location: '书房抽屉' });
  ok('普通编辑成功', !r.error, r.error);
  const iSel = calls.indexOf('home_items.select');
  const iUpd = calls.indexOf('home_items.update');
  const iIns = calls.indexOf('home_item_history.insert');
  ok('顺序 读旧→更新→日志', iSel >= 0 && iUpd > iSel && iIns > iUpd, calls);
  ok('写入修改人', tableData.home_items[0].updated_by === 'u1' && tableData.home_items[0].updated_by_name === '爸爸', tableData.home_items[0]);

  // 3 无变化不写日志
  calls.length = 0;
  await store.update(1, { location: '书房抽屉' });
  ok('无变化不写日志', calls.indexOf('home_item_history.insert') < 0, calls);

  // 4 日志失败不回滚数据、返回 warning
  failTable = 'home_item_history';
  calls.length = 0;
  r = await store.update(1, { note: '新备注' });
  failTable = null;
  ok('日志失败数据仍保留', !r.error && tableData.home_items[0].note === '新备注', r.error);
  ok('日志失败返回 warning', r.warning && r.warning.indexOf('历史') >= 0, r.warning);

  // 5 可见性降级：同步全部历史日志
  tableData.home_item_history.push(
    { id: 101, item_id: 1, owner_id: 'u1', visibility: 'core_family', family_id: 42, action: 'edit', to_value: '旧记录', actor_name: '爸爸', created_at: now },
    { id: 102, item_id: 1, owner_id: 'u1', visibility: 'core_family', family_id: 42, action: 'edit', to_value: '另一条', actor_name: '妈妈', created_at: now }
  );
  calls.length = 0;
  r = await store.update(1, { visibility: 'only_me' });
  ok('可见性降级成功', !r.error, r.error);
  const demoted = tableData.home_item_history.filter((x) => x.item_id === 1);
  ok('全部历史同步降级', demoted.length > 0 && demoted.every((x) => x.visibility === 'only_me' && x.family_id === null), demoted.map(x => ({v:x.visibility,f:x.family_id})));

  // 6 私密改共享：不提升旧日志
  tableData.home_item_history.push({ id: 103, item_id: 1, owner_id: 'u1', visibility: 'only_me', family_id: null, action: 'edit', to_value: '私密时期的记录', actor_name: '爸爸', created_at: now });
  calls.length = 0;
  r = await store.update(1, { visibility: 'core_family' });
  ok('私密改共享成功', !r.error, r.error);
  const notRaised = tableData.home_item_history.find((x) => x.id === 103);
  ok('旧日志不提升可见性', notRaised && notRaised.visibility === 'only_me', notRaised);
  ok('未触发降级同步', calls.indexOf('home_item_history.update') < 0, calls);

  // 7 删除级联清理三表
  const hBefore = tableData.home_item_history.filter(x => x.item_id === 1).length;
  const mBefore = tableData.home_item_moves.filter(x => x.item_id === 1).length;
  const oBefore = tableData.home_item_old_locations.filter(x => x.item_id === 1).length;
  ok('删除前有历史可清', hBefore > 0 && mBefore > 0 && oBefore > 0, {hBefore,mBefore,oBefore});
  home.setSecretValue(1, 'wifi-secret-1');
  home.setSecretValue(2, 'wifi-secret-2');
  calls.length = 0;
  r = await store.remove(1);
  ok('软删成功', !r.error && r.data && r.data.soft === true, r.error);
  // 回收站二期：软删期间保留本机密文与三表历史（恢复后完整）；彻底删除才清
  ok('软删保留本机密文', home.getSecretValue(1) === 'wifi-secret-1' && home.getSecretValue(2) === 'wifi-secret-2', { s1: home.getSecretValue(1), s2: home.getSecretValue(2) });
  ok('软删保留 history', tableData.home_item_history.filter(x => x.item_id === 1).length === hBefore);
  ok('软删保留 moves', tableData.home_item_moves.filter(x => x.item_id === 1).length === mBefore);
  ok('软删保留 old_locations', tableData.home_item_old_locations.filter(x => x.item_id === 1).length === oBefore);
  const row1soft = tableData.home_items.find(x => x.id === 1);
  ok('软删写 deleted_at 且行仍在', row1soft && Number(row1soft.deleted_at) > 0);
  // 彻底删除：物理删行 + 清该条本机密文 + 级联清 history / moves / old_locations
  r = await store.purge(1);
  ok('彻底删除成功', !r.error && r.data && r.data.purged === 1, r.error);
  ok('彻底删除清本机密文（不误伤其他条）', home.getSecretValue(1) === '' && home.getSecretValue(2) === 'wifi-secret-2', { s1: home.getSecretValue(1), s2: home.getSecretValue(2) });
  ok('级联删 history', tableData.home_item_history.filter(x => x.item_id === 1).length === 0);
  ok('级联删 moves', tableData.home_item_moves.filter(x => x.item_id === 1).length === 0);
  ok('级联删 old_locations', tableData.home_item_old_locations.filter(x => x.item_id === 1).length === 0);

  // 8 历史合并展示：两表合并、倒序、最多20
  for (let i = 0; i < 25; i++) {
    tableData.home_item_history.push({ id: 200 + i, item_id: 2, owner_id: 'u1', visibility: 'only_me', family_id: null, action: 'edit', to_value: '记录' + i, actor_name: '妈妈', created_at: new Date(Date.now() + i * 1000).toISOString() });
  }
  const hr = await store.listHistory(2);
  ok('历史查询成功', !hr.error && Array.isArray(hr.data), hr.error);
  ok('历史最多20条', hr.data && hr.data.length === 20, hr.data && hr.data.length);
  ok('历史含修改与整理两类', hr.data.some(x => x.kind === 'edit'), hr.data.map(x=>x.kind));
  const ordered = hr.data.every((x, i, a) => i === 0 || new Date(a[i-1].createdAt) >= new Date(x.createdAt));
  ok('历史按时间倒序', ordered, hr.data.slice(0,3).map(x=>x.createdAt));

  // 9 历史只读：无回填/编辑/删除接口
  ok('历史无编辑接口', typeof store.editHistory === 'undefined' && typeof store.removeHistory === 'undefined' && typeof store.restoreVersion === 'undefined');

  // 10 元信息回退：updated_by_name 为空时用 owner_name
  const mapped = home._rowToItem({ id: 9, title: 'x', owner_name: '妈妈', updated_by_name: '', updated_at: now }, 'u1');
  ok('更新人回退创建人', mapped.updatedByName === '妈妈', mapped.updatedByName);

  // 11 单条编辑改位置补写旧位置索引（batch_id 留空、可见性不提升）
  tableData.home_items.push({ id: 1, owner_id: 'u1', owner_name: '爸爸', title: '学历证书', location: '玄关第二层', space: '玄关', category: '证件', note: '不要忘了', visibility: 'core_family', family_id: 42, verified_at: null, view_count: 0, created_at: now, updated_at: now, updated_by: 'u1', updated_by_name: '爸爸' });
  tableData.home_item_old_locations.length = 0;
  calls.length = 0;
  const r11 = await store.update(1, { location: '客厅书架', space: '客厅', visibility: 'only_me' });
  const oldRows11 = tableData.home_item_old_locations.filter(x => x.item_id === 1);
  ok('单条改位置写旧位置索引', !r11.error && oldRows11.length === 1 && oldRows11[0].old_location === '玄关第二层' && oldRows11[0].old_space === '玄关', oldRows11);
  ok('旧位置索引 batch_id 留空', oldRows11.length === 1 && !oldRows11[0].batch_id, oldRows11);
  ok('旧位置索引不提升可见性', oldRows11.length === 1 && oldRows11[0].visibility === 'only_me', oldRows11);

  calls.length = 0;
  const r12 = await store.update(1, { note: '只改备注' });
  ok('未改位置不写旧位置索引', !r12.error && calls.indexOf('home_item_old_locations.insert') < 0, calls);

  // 12 updateLocked 可改归属，但绝不覆盖可见性（防同名更新静默降权）
  let row1 = tableData.home_items.find(x => x.id === 1);
  row1.visibility = 'core_family';
  const r13 = await store.updateLocked(1, { belongTo: 'u2', visibility: 'only_me', belongFromName: '爸爸', belongToName: '朵朵' });
  row1 = tableData.home_items.find(x => x.id === 1);
  ok('同名更新路径可改归属', !r13.error && row1.belong_to === 'u2', row1);
  ok('同名更新路径不改可见性（防静默降权）', row1.visibility === 'core_family', row1);

  // 13 历史保留上限：超过 50 条只留最近 50，清理的是最旧条目
  tableData.home_item_history.length = 0;
  for (let i = 0; i < 55; i++) {
    tableData.home_item_history.push({ id: 1000 + i, item_id: 3, owner_id: 'u1', visibility: 'only_me', family_id: null, action: 'edit', to_value: 'r' + i, actor_name: '爸爸', created_at: now });
  }
  tableData.home_items.push({ id: 3, owner_id: 'u1', owner_name: '爸爸', title: '压测条目', visibility: 'only_me', created_at: now, updated_at: now });
  const rT = await store.update(3, { note: '触发上限清理' });
  const h3 = tableData.home_item_history.filter(x => x.item_id === 3);
  ok('历史保留上限50（55+1 → 50）', !rT.error && h3.length === 50, h3.length);
  ok('清理的是最旧条目', h3.every(x => Number(x.id) >= 1006), h3.map(x => x.id).sort((a, b) => a - b).slice(0, 3));

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('EXCEPTION', e); process.exit(1); });
