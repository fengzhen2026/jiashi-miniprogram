// 家序 · 目的地天气双轨一致性测试
// 运行：node _test_facade_trip.js
// 目的：同一行程在演示模式（local-store）与正式模式（cloud-store 字段映射）都能读到 trip。
// 只测纯字段链路，不发任何网络请求。

let mem = {};
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
};

const local = require('./utils/local-store');
const cloud = require('./utils/cloud-store');

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  ' + extra : '')); }
}
function eq(a, b, name) { ok(a === b, name, 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }

const TRIP = { from: '北京', to: '广州', kind: '航班', toId: '101280101', toAdm1: '广东省' };
const PAYLOAD = {
  title: '北京 → 广州 航班',
  location: '北京出发',
  dueAt: Date.UTC(2026, 11, 18, 1, 0),
  dueText: '12月18日（周五）',
  trip: TRIP,
  tripDate: Date.UTC(2026, 11, 16, 16, 0), // 12月17日 00:00 +08
  tripWeatherOff: false,
};

// ---- 云端字段映射（P0：v1 漏掉的链路）----
const row = cloud._taskToRow(PAYLOAD, { meName: '妈妈' });
eq(row.trip_date, PAYLOAD.tripDate, 'FT-01 taskToRow 写入 trip_date');
ok(row.trip && typeof row.trip === 'object', 'FT-02 taskToRow 写入 trip jsonb');
eq(row.trip.to, '广州', 'FT-03 目的地随 jsonb 落库');
eq(row.trip.weatherOff, false, 'FT-04 天气开关随 jsonb 落库');

const back = cloud._rowToTask(row);
eq(back.trip.to, '广州', 'FT-05 rowToTask 还原目的地');
eq(back.tripDate, PAYLOAD.tripDate, 'FT-06 rowToTask 还原 tripDate');
eq(back.tripWeatherOff, false, 'FT-07 rowToTask 派生天气开关');
eq(back.dueAt, PAYLOAD.dueAt, 'FT-08 dueAt 语义未被 tripDate 污染');

const offRow = cloud._taskToRow(Object.assign({}, PAYLOAD, { tripWeatherOff: true }), {});
eq(cloud._rowToTask(offRow).tripWeatherOff, true, 'FT-09 关闭天气可持久化');

const noTrip = cloud._rowToTask({ id: 1, title: '普通事务', due_at: 0 });
eq(noTrip.trip, null, 'FT-10 旧数据 trip 为 null');
eq(noTrip.tripDate, 0, 'FT-11 旧数据 tripDate 为 0');
eq(noTrip.tripWeatherOff, false, 'FT-12 旧数据天气开关为 false');

// ---- patch 合并：页面只传顶层开关时，也要写回 jsonb.trip.weatherOff ----
const patchRow = { trip: { to: '广州', toId: '101280101', weatherOff: true } };
cloud._applyTripPatch(patchRow, { tripWeatherOff: false });
eq(patchRow.trip.to, '广州', 'FT-12a 顶层开关不丢已有 trip 字段');
eq(patchRow.trip.weatherOff, false, 'FT-12b 重新开启天气写回 jsonb');
cloud._applyTripPatch(patchRow, { trip: { to: '上海' }, tripWeatherOff: true });
eq(patchRow.trip.to, '上海', 'FT-12c 整对象覆盖生效');
eq(patchRow.trip.weatherOff, true, 'FT-12d 整对象覆盖时开关不丢');

async function main() {
  // ---- 演示模式落库 ----
  local.setMode('demo');
  const created = await local.createTaskStore().create(PAYLOAD);
  ok(created && created.data && !created.error, 'FT-13 演示模式创建成功');
  eq(created.data.tripDate, PAYLOAD.tripDate, 'FT-14 演示模式写入 tripDate');
  eq(created.data.trip.to, '广州', 'FT-15 演示模式写入目的地');
  eq(created.data.trip.weatherOff, false, 'FT-16 演示模式写入天气开关');

  const list = await local.createTaskStore().list();
  const got = (list.data || []).filter(function (t) { return t.id === created.data.id; })[0];
  eq(got.trip.to, '广州', 'FT-17 演示模式读回目的地');
  eq(got.tripDate, PAYLOAD.tripDate, 'FT-18 演示模式读回 tripDate');
  eq(got.tripWeatherOff, false, 'FT-19 演示模式读回天气开关');

  // ---- 编辑纠错：完整 trip 对象覆盖 ----
  const patched = await local.createTaskStore().update(created.data.id, {
    trip: Object.assign({}, TRIP, { to: '上海', toId: '101020100', weatherOff: true }),
    tripDate: PAYLOAD.tripDate + 86400000,
  });
  eq(patched.data.trip.to, '上海', 'FT-20 编辑可重选目的地');
  eq(patched.data.trip.weatherOff, true, 'FT-21 编辑可关闭天气');
  const after = await local.createTaskStore().list();
  eq(after.data[0].tripWeatherOff, true, 'FT-22 关闭后列表派生为 true');

  // ---- 重新开启：只传顶层开关也要回写 trip.weatherOff ----
  const reopened = await local.createTaskStore().update(created.data.id, { tripWeatherOff: false });
  eq(reopened.data.trip.weatherOff, false, 'FT-23 重新开启写回 trip.weatherOff');
  const reopenedList = await local.createTaskStore().list();
  eq(reopenedList.data[0].tripWeatherOff, false, 'FT-24 重新开启后列表派生为 false');
  eq(reopenedList.data[0].trip.to, '上海', 'FT-25 重新开启不丢已纠错目的地');

  console.log('\n=== FACADE-TRIP PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail ? 1 : 0);
}
main();
