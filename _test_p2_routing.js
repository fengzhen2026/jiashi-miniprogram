/**
 * _test_p2_routing.js — P1/P2 源头通道路由定向测试（B1 修正）
 */
const sub = require('./utils/subscribe');
const remind = require('./utils/remind');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const now = Date.now();
const due = now + 30 * 24 * 3600 * 1000;
const certTask = { id: 't_cert', title: '护照到期办理', dueAt: due, remind: remind.initRemind('护照到期办理') };
const pickupTask = { id: 't_pickup', title: '下午4点半接孩子放学', dueAt: now + 3600000, remind: remind.initRemind('下午4点半接孩子放学') };

// 默认关闭：P1 行为完全不变
eq(sub.P2_CHANNEL_ENABLED, false, 'RT-01 默认关闭 P2 路由');
ok(sub.buildPlans(certTask, remind, { now: now }).length > 0, 'RT-02 关闭时证件任务仍生成 P1 计划');
ok(sub.buildPlans(pickupTask, remind, { now: now }).length > 0, 'RT-03 接送任务生成 P1 计划');

// 开启后：低频证件归 P2，高频接送归 P1
sub.P2_CHANNEL_ENABLED = true;
const certGroups = sub.routeChannels(certTask, remind, { now: now });
ok(certGroups.P2.length > 0, 'RT-04 证件低频节点路由至 P2');
var p2Idx = certGroups.P2[0].levelIndex;
var routedPlans = sub.buildPlans(certTask, remind, { now: now, enableP2Routing: true });
ok(routedPlans.every(function (p) { return p.levelIndex !== p2Idx; }), 'RT-05 P2 级别不生成 P1 计划（物理隔离）');
const pickupGroups = sub.routeChannels(pickupTask, remind, { now: now });
eq(pickupGroups.P2.length, 0, 'RT-06 接送不进 P2');
ok(sub.buildPlans(pickupTask, remind, { now: now, enableP2Routing: true }).length > 0, 'RT-07 接送仍走 P1');
sub.P2_CHANNEL_ENABLED = false;

// ---- 镜像映射与写操作包装 ----
const sync = require('./utils/chat-sync');
const tm = sync.mapTaskToMirror({ id: 'tx1', title: '接孩子放学', state: 'active', dueAt: now + 3600000, assigneeId: 'M1', visibility: 'family' }, 'F1');
eq(tm.source, 'tasks', 'SY-01 任务镜像来源');
eq(tm.family_id, 'F1', 'SY-02 家庭归属');
const hm = sync.mapHomeItemToMirror({ id: 'h1', title: '护照', type: 'info', expireAt: '2027-01-24', location: '玄关抽屉', visibility: 'core_family' }, 'F1');
eq(hm.expire_at, '2027-01-24', 'SY-03 家藏到期日映射');
eq(hm.source, 'home_items', 'SY-04 家藏镜像来源');
eq(sync.buildSyncPayload({ tasks: [tm], homeItems: [hm], familyId: 'F1' }).length, 2, 'SY-05 全量同步载荷');
const fakeStore = {
  create: function (p) { return Promise.resolve({ data: { id: 'new1', title: p.title }, error: null }); },
  update: function (id, p) { return Promise.resolve({ data: { id: id, title: p.title }, error: null }); },
  remove: function (id) { return Promise.resolve({ data: { removed: 1 }, error: null }); }
};
sync.wrapStore(fakeStore, 'task');
ok(fakeStore.__p2Wrapped === true, 'SY-06 写操作已包装');
eq(sync.SYNC_ENABLED, false, 'SY-07 认证前镜像同步默认关闭');

console.log('P2 ROUTING RESULT: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
