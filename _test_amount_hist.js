// 金额修改记录（仅本机）定向测试：记录时机 / 无效不记 / 上限10 / 演示不记 / 清理 / gift-store 端到端
// 运行：node _test_amount_hist.js
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showToast: () => {}, showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
};

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}

const ahist = require('./utils/amount-history');
const gift = require('./utils/gift-store');

function makeBackend() {
  const rows = [];
  let seq = 1;
  return {
    _rows: rows,
    insert(row) {
      const r = Object.assign({}, row, { id: seq++, owner_id: 'me1', created_at: new Date().toISOString() });
      rows.push(r);
      return Promise.resolve({ data: [r], error: null });
    },
    update(id, row) {
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      rows[i] = Object.assign({}, rows[i], row);
      return Promise.resolve({ data: [rows[i]], error: null });
    },
    remove(id) {
      const i = rows.findIndex(function (x) { return String(x.id) === String(id); });
      if (i < 0) return Promise.resolve({ data: [], error: null });
      const out = rows.splice(i, 1);
      return Promise.resolve({ data: out, error: null });
    },
    list() { return Promise.resolve({ data: rows.slice(), error: null }); },
  };
}

(async function () {
  // ---------- M1 模块纯函数：记录时机 ----------
  delete mem[ahist.KEY];
  ok('M1a 无记录返回空列表', ahist.list('g', 1).length === 0);
  ok('M1b 记录 200→300 写入', ahist.record('g', 1, 200, 300) === true);
  const l1 = ahist.list('g', 1);
  ok('M1c 一条 from=200 to=300 at>0', l1.length === 1 && l1[0].f === 200 && l1[0].t === 300 && l1[0].at > 0, l1);
  ok('M1d 旧值0不记（换设备后首录）', ahist.record('g', 2, 0, 300) === false && ahist.list('g', 2).length === 0);
  ok('M1e 旧新相同不记', ahist.record('g', 1, 300, 300) === false && ahist.list('g', 1).length === 1);
  ok('M1f 新值0（清空金额）不记', ahist.record('g', 1, 300, 0) === false && ahist.list('g', 1).length === 1);
  ahist.record('g', 1, 300, 450);
  const l2 = ahist.list('g', 1);
  ok('M1g 新条目在前', l2.length === 2 && l2[0].t === 450 && l2[1].t === 300, l2);

  // ---------- M2 上限 10 条 ----------
  for (let i = 0; i < 15; i++) ahist.record('g', 9, 100 + i, 101 + i);
  const l9 = ahist.list('g', 9);
  ok('M2 超过10条只留最近10', l9.length === 10 && l9[0].f === 114 && l9[9].f === 105, l9.map(x => x.f));

  // ---------- M3 演示模式不记 ----------
  mem['jiashi_mode_v1'] = 'demo';
  ok('M3 演示模式不记录', ahist.record('g', 77, 100, 200) === false && ahist.list('g', 77).length === 0);
  delete mem['jiashi_mode_v1'];

  // ---------- M4 清理 ----------
  ok('M4a clear 清掉', ahist.clear('g', 1) === true && ahist.list('g', 1).length === 0);
  ok('M4b clear 幂等（无记录返回 false）', ahist.clear('g', 1) === false);

  // ---------- G1 gift-store 端到端：创建不记 / 编辑记 / 同值不记 / 累计 ----------
  gift._useSession({ user: { id: 'me1', name: '我' } });
  const be = makeBackend();
  gift._useBackend(be);
  const cr = await gift.createGift({ giver: '姥姥', amount: '500', giftDate: '2026-01-01', belongTo: 'k1', belongName: '朵朵' });
  ok('G1 创建成功', !cr.error, cr.error);
  const id1 = cr.data.id;
  ok('G1b 创建不产生修改记录', ahist.list('g', id1).length === 0);
  const u1 = await gift.updateGift(id1, { amount: '800' });
  ok('G2 编辑金额成功', !u1.error, u1.error);
  const h1 = ahist.list('g', id1);
  ok('G2b 记录 500→800', h1.length === 1 && h1[0].f === 500 && h1[0].t === 800, h1);
  await gift.updateGift(id1, { amount: '800' });
  ok('G3 同值编辑不记', ahist.list('g', id1).length === 1);
  await gift.updateGift(id1, { amount: '900' });
  ok('G4 二次变更累计两条', ahist.list('g', id1).length === 2);

  // ---------- G5 软删保留 / 彻底删除清理 ----------
  const rm = await gift.removeGift(id1);
  ok('G5 软删成功且保留修改记录', !rm.error && rm.data.soft === true && ahist.list('g', id1).length === 2, { rm: rm.error, n: ahist.list('g', id1).length });
  const pg = await gift.purgeGift(id1);
  ok('G6 彻底删除清修改记录', !pg.error && ahist.list('g', id1).length === 0, { pg: pg.error });
  gift._useBackend(null);
  gift._useSession(undefined);

  console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('EXCEPTION', e); process.exit(1); });
