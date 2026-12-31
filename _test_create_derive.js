// 断点②定向测试：create 带提醒参数 → 创建后立即派生「到期提醒」待办（与 update 同口径）
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};

let session = { user: { id: 'u1', name: '爸爸' } };
let tableData = {
  home_items: [], home_item_moves: [], home_item_old_locations: [], home_item_history: [],
  tasks: [], archive_lottery: [], archive_gift: [], archive_bills: [], archive_schedule: [],
};

function chain(table) {
  const q = {
    _where: {},
    select() { return q; },
    eq(k, v) { q._where[k] = v; return q; },
    order() { return q; },
    limit() { return q; },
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
const cloudStore = require('./utils/cloud-store');
cloudStore.setFamilyContext({ familyId: 1, name: '测试家' });
const store = home.createStore();

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

// D1 创建带提醒参数 → 立即派生 expire 待办
store.create({
  title: '驾照', location: '', category: '证件', type: 'info', value: '110101...',
  expireAt: '2027-06-30', remindBefore: 7, remindTo: 'owner', remindOff: false,
}).then(function (r1) {
  ok(!r1.error, 'D1a 带提醒参数创建成功', r1.error);
  const row = tableData.home_items.find((x) => x.title === '驾照');
  ok(row && row.remind_before === 7 && row.remind_to === 'owner' && row.remind_off === false, 'D1b 提醒参数落库', row);
  const t = tableData.tasks.filter((x) => x.kind === 'expire');
  ok(t.length === 1, 'D1c 派生恰好 1 条 expire 待办', t.length);
  ok(t[0] && t[0].source_id === String(row.id), 'D1d 待办关联 source_id', t[0] && t[0].source_id);
  ok(t[0] && new Date(Number(t[0].due_at) || 0).toISOString().slice(0, 10) === '2027-06-30', 'D1e 待办 due_at 指向到期日', t[0] && t[0].due_at);
  ok(t[0] && JSON.stringify(t[0].meta_json || t[0].meta || {}).indexOf('advanceDays') >= 0, 'D1f 提前量进 meta', t[0] && (t[0].meta_json || t[0].meta));

  // D2 创建不带提醒参数 → 不派生（默认行为不回归）
  return store.create({ title: '宽带账号', location: '', category: '账号', type: 'info', value: 'bj2026', expireAt: '2027-12-31' });
}).then(function (r2) {
  ok(!r2.error, 'D2a 无提醒参数创建成功', r2.error);
  const n = tableData.tasks.filter((x) => x.kind === 'expire').length;
  ok(n === 1, 'D2b 未新增派生待办（仍为 1 条）', n);

  // D3 物品模板即使带提醒参数也不派生（type 门禁）
  return store.create({ title: '酸奶', location: '冰箱', category: '食品', type: 'item', expireAt: '2027-01-10', remindBefore: 3, remindOff: false });
}).then(function (r3) {
  ok(!r3.error, 'D3a 物品创建成功', r3.error);
  const n = tableData.tasks.filter((x) => x.kind === 'expire').length;
  ok(n === 1, 'D3b 物品模板不派生（仍为 1 条）', n);

  // D4 信息类带提醒参数但无到期日 → 派生 no-op
  return store.create({ title: '会员卡', location: '', category: '卡券', type: 'info', value: 'VIP001', remindBefore: 3, remindOff: false });
}).then(function (r4) {
  ok(!r4.error, 'D4a 无到期日创建成功', r4.error);
  const n = tableData.tasks.filter((x) => x.kind === 'expire').length;
  ok(n === 1, 'D4b 无到期日不派生（仍为 1 条）', n);
  ok(!r4.warning, 'D4c no-op 不产生告警', r4.warning);

  // D5 提醒参数忽略大小写外的非法值：NaN → null 落库，不派生
  return store.create({ title: '合同', location: '', category: '合同', type: 'info', value: 'HT-1', expireAt: '2027-08-01', remindBefore: 'abc' });
}).then(function (r5) {
  ok(!r5.error, 'D5a 非法提前量创建成功', r5.error);
  const row = tableData.home_items.find((x) => x.title === '合同');
  ok(row && row.remind_before === null, 'D5b 非法提前量归一为 null', row && row.remind_before);
  const n = tableData.tasks.filter((x) => x.kind === 'expire').length;
  ok(n === 1, 'D5c 非法提前量不派生（仍为 1 条）', n);

  // D6 页面级防覆盖守卫（断点①配套，源码扫描防回归）
  const fs = require('fs');
  const jsSrc = fs.readFileSync('./pages/jiacang/jiacang.js', 'utf8');
  const wxmlSrc = fs.readFileSync('./pages/jiacang/jiacang.wxml', 'utf8');
  ok(/if \(!\(isInfo && f\.expireAt && self\._remindTouched\)\) \{\s*delete payload\.remindBefore;\s*delete payload\.remindOff;/.test(jsSrc), 'D6a 未触碰提醒行时剥掉提醒参数（防覆盖）');
  ok(jsSrc.indexOf("this._remindTouched = false") >= 0 && jsSrc.indexOf("this._remindTouched = true") >= 0, 'D6b 触碰标记有置位与重置');
  ok(jsSrc.indexOf("clearExpire()") >= 0 && /clearExpire\(\) \{[\s\S]*?'form\.remindBefore': null/.test(jsSrc), 'D6c 清有效期联动清提醒');
  ok(wxmlSrc.indexOf('onRemindPick') >= 0 && wxmlSrc.indexOf("formMode === 'info' && form.expireAt") >= 0, 'D6d 提醒行露出条件=信息模板+已填有效期');
  ok(wxmlSrc.indexOf("data-v=\"off\"") >= 0, 'D6e 已关闭三态可选');

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('FAIL 测试链异常 :: ' + (e && e.message || e));
  process.exit(1);
});
