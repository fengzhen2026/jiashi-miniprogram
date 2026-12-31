// 家庭盘点 P1 定向测试：课程表 child_id / 账单 belong_to(+belong_name) / 摇号 belong_to / 缺列降级 / 投影层强匹配
// 运行：node _test_p1_belong.js
'use strict';
const mem = { jiashi_family_ctx_v1: { familyId: 9, meId: 'me1', meName: '我' } };
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  getStorageInfoSync: () => ({ keys: Object.keys(mem) }),
  getSystemInfoSync: () => ({ platform: 'ios', SDKVersion: '3.18.2' }),
  getDeviceInfo: () => ({ platform: 'ios', model: 'iPhone 15' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b', envVersion: 'develop' } }),
  getNetworkType: (o) => { if (o && o.success) o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {},
  canIUse: () => true,
  showToast: () => {}, showModal: () => {}, showLoading: () => {}, hideLoading: () => {},
};

let passN = 0, failN = 0;
function ok(cond, msg, extra) {
  if (cond) { passN++; console.log('PASS ' + msg); }
  else { failN++; console.log('FAIL ' + msg + (extra !== undefined ? ' | got: ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, msg, extra) { ok(a === b, msg + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）', extra === undefined ? a : extra); }

const schedule = require('./utils/schedule-store');
const bill = require('./utils/bill-store');
const lottery = require('./utils/lottery-store');
const pi = require('./utils/person-index');

const SESSION = { user: { id: 'me1', name: '我' } };

function makeBackend(rows, failTimes) {
  // failTimes: {col: 剩余失败次数}——命中列名时先报「列不存在」，归零后成功
  const fails = Object.assign({}, failTimes);
  const failMsg = function (col) {
    return { message: 'ERROR: column "' + col.replace('_', '_') + '" of relation "archive" does not exist' };
  };
  return {
    insert(row) {
      for (const c of Object.keys(fails)) {
        if (Object.prototype.hasOwnProperty.call(row, c) && fails[c] > 0) { fails[c]--; return Promise.resolve({ data: null, error: failMsg(c) }); }
      }
      const rec = Object.assign({ id: rows.length + 1 }, row);
      rows.push(rec);
      return Promise.resolve({ data: [rec], error: null });
    },
    update(id, row) {
      for (const c of Object.keys(fails)) {
        if (Object.prototype.hasOwnProperty.call(row, c) && fails[c] > 0) { fails[c]--; return Promise.resolve({ data: null, error: failMsg(c) }); }
      }
      const hit = rows.filter(r => String(r.id) === String(id))[0];
      if (!hit) return Promise.resolve({ data: [], error: null });
      Object.assign(hit, row);
      return Promise.resolve({ data: [hit], error: null });
    },
    remove(id) { return Promise.resolve({ data: [], error: null }); },
    list() { return Promise.resolve({ data: rows.slice(), error: null }); },
  };
}

function familyCtx() { return { familyId: 9, meId: 'me1', meName: '我' }; }

(async function run() {
  // ---------- ① 课程表 child_id ----------
  schedule._useSession(SESSION);
  schedule._setFamilyContextForTest ? schedule._setFamilyContextForTest(familyCtx()) : null;

  const schRows = [];
  schedule._useBackend(makeBackend(schRows, {}));
  const c1 = await schedule.createCourse({ childId: 'm2', childName: '女儿', subject: '数学', weekday: 1, period: 1, startTime: '08:00', visibility: 'only_me' });
  ok(!c1.error, '①a 课表创建成功（childId=m2）', c1.error);
  eq(c1.data && c1.data.childId, 'm2', '①b 返回行 childId=m2');
  eq(schRows[0] && schRows[0].child_id, 'm2', '①c 云行 child_id=m2');
  eq(schRows[0] && schRows[0].child_name, '女儿', '①d 云行 child_name 保留展示文本');

  const c2 = await schedule.updateCourse(c1.data.id, { childId: 'm1' });
  ok(!c2.error && c2.data.childId === 'm1', '①e 更新 childId→m1');

  const schRows2 = [];
  schedule._useBackend(makeBackend(schRows2, { child_id: 1 }));
  const c3 = await schedule.createCourse({ childId: 'm2', childName: '女儿', subject: '语文', weekday: 2, period: 1, startTime: '09:00', visibility: 'only_me' });
  ok(!c3.error, '①f 缺列降级：首报 column child_id 不存在 → 去列重试成功', c3.error);
  ok(!('child_id' in schRows2[0]), '①g 重试行不含 child_id（不阻断保存）');
  eq(c3.data && c3.data.childId, '', '①h 降级后返回行 childId 空串');

  // ---------- ② 账单 belong_to / belong_name ----------
  bill._useSession(SESSION);
  const billRows = [];
  bill._useBackend(makeBackend(billRows, {}));
  const b1 = await bill.createBill({ title: '视频会员', nextDate: '2027-01-15', period: 'monthly', billType: 'subscription', visibility: 'only_me', belongTo: 'm2', belongName: '女儿' });
  ok(!b1.error, '②a 账单创建成功（belongTo=m2）', b1.error);
  eq(b1.data && b1.data.belongTo, 'm2', '②b 返回行 belongTo=m2');
  eq(b1.data && b1.data.belongName, '女儿', '②c 返回行 belongName=女儿');
  eq(billRows[0] && billRows[0].belong_to, 'm2', '②d 云行 belong_to=m2');
  eq(billRows[0] && billRows[0].belong_name, '女儿', '②e 云行 belong_name=女儿');

  const b2 = await bill.updateBill(b1.data.id, { belongTo: 'm1' });
  ok(!b2.error && b2.data.belongTo === 'm1' && b2.data.belongName === '', '②f 更新只传 belongTo → belong_name 归空（pair 语义）');

  const billRows2 = [];
  bill._useBackend(makeBackend(billRows2, { belong_name: 1 }));
  const b3 = await bill.createBill({ title: '电费', nextDate: '2027-02-01', billType: 'utility', visibility: 'family', belongTo: 'm3', belongName: '爸爸' });
  ok(!b3.error, '②g 缺列降级：belong_name 列缺失 → 去列重试成功', b3.error);
  ok(!('belong_name' in billRows2[0]) && billRows2[0].belong_to === 'm3', '②h 重试行无 belong_name 但保留 belong_to');

  // ---------- ③ 摇号 belong_to（纯函数） ----------
  const l1 = lottery._lotteryToRow({ title: '小客车摇号', drawDate: '2027-06-26', visibility: 'only_me', belongTo: 'm2' }, { session: SESSION, family: null });
  ok(!l1.error && l1.row.belong_to === 'm2', '③a 摇号行映射写 belong_to=m2', l1.error);
  const l2 = lottery._rowToLottery({ id: 5, title: 'x', owner_id: 'me1', belong_to: 'm2' }, 'me1');
  eq(l2.belongTo, 'm2', '③b 摇号行映射读 belongTo=m2');

  // ---------- ④ 投影层强匹配（childId 存在即用，不再名字弱匹配） ----------
  const members = [
    { id: 'm1', name: '爸爸', role: '家长' },
    { id: 'm2', name: '女儿', role: '孩子' },
  ];
  const idx = pi.buildInventoryIndex({
    meId: 'me1', members: members,
    homeItems: [], gifts: [], lotteries: [],
    schedules: [{ id: 's1', childId: 'm2', childName: '改名后的女儿', subject: '美术', visibility: 'family', deletedAt: 0, ownerId: 'me1' }],
    bills: [{ id: 'b9', belongTo: 'm1', title: '车险', visibility: 'family', deletedAt: 0, ownerId: 'me1' }],
    tasks: [],
  });
  const dau = idx.members.filter(g => g.id === 'm2')[0];
  const archives = (dau && dau.archives) || [];
  const s1e = archives.filter(e => e.id === 's1')[0];
  ok(s1e && !s1e.matchedByName, '④a childId 存在 → 强匹配归女儿组（childName 已改名仍命中）');
  const dad = idx.members.filter(g => g.id === 'm1')[0];
  ok(dad && dad.archives.some(e => e.id === 'b9'), '④b 账单 belongTo=m1 强匹配归爸爸组');

  console.log('\n== P1 定向测试：PASS ' + passN + ' / FAIL ' + failN + ' ==');
  process.exit(failN ? 1 : 0);
})().catch(function (e) { console.error('FATAL', e); process.exit(1); });
