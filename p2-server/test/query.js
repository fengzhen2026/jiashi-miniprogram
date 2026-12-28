'use strict';

const { createStore } = require('../src/store');
const { createIdentity } = require('../src/identity');
const { createQueryEngine, classifyIntent, formatReply, truncateBytes } = require('../src/query');
const { sanitizeTitle, sanitizeLocation } = require('../src/sanitize');

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL ' + name); } }
function eq(a, b, name) { ok(a === b, name + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const NOW = new Date(2026, 11, 25, 13, 30).getTime();
const store = createStore({ filePath: require('os').tmpdir() + '/p2-test-query.json' });
store.reset();
const identity = createIdentity(store, { now: function () { return NOW; } });
const qe = createQueryEngine(store, { identity: identity, now: function () { return NOW; } });

const A = identity.bind({ unionId: 'uA', mpOpenid: 'oA', miniOpenid: 'mA', familyId: 'F1', memberId: 'M1', displayName: '爸爸', role: 'owner' }).binding;
const B = identity.bind({ unionId: 'uB', mpOpenid: 'oB', miniOpenid: 'mB', familyId: 'F1', memberId: 'M2', displayName: '妈妈', role: 'member' }).binding;
const C = identity.bind({ unionId: 'uC', mpOpenid: 'oC', miniOpenid: 'mC', familyId: 'F2', memberId: 'M3', displayName: '外人', role: 'owner' }).binding;

eq(identity.resolveByMpOpenid('oA').union_id, 'uA', 'ID-01 openid 映射');
eq(identity.resolveByUnionId('uB').member_id, 'M2', 'ID-02 unionId 映射');

const mirror = store.table('chat_memory_mirror');
const base = { family_id: 'F1', owner_id: 'M1', visibility: 'family', deleted: 0, updated_at: NOW };
mirror.insert(Object.assign({}, base, { record_id: 'r1', source: 'home_items', title: '护照', category: '证件', location: '玄关抽屉', expire_at: '2027-01-24', note: '联系 13800138000' }));
mirror.insert(Object.assign({}, base, { record_id: 'r2', source: 'home_items', title: '车险保单', category: '保单', location: '书房柜子', expire_at: '2027-03-12' }));
mirror.insert(Object.assign({}, base, { record_id: 'r3', source: 'home_items', title: '户口本', category: '证件', location: '3号楼502室', expire_at: '2027-02-01', visibility: 'only_me', owner_id: 'M1' }));
mirror.insert(Object.assign({}, base, { record_id: 'r4', source: 'tasks', title: '接孩子放学', due_at: NOW + 3600000, status: 'active' }));
for (let i = 0; i < 9; i++) {
  mirror.insert(Object.assign({}, base, { record_id: 'x' + i, source: 'home_items', title: '全家福照片' + i, category: '照片', location: '客厅书架', updated_at: NOW - i * 1000 }));
}
mirror.insert({ record_id: 'f2', source: 'home_items', family_id: 'F2', owner_id: 'M3', title: '外人护照', category: '证件', location: '卧室', visibility: 'family', deleted: 0, updated_at: NOW });

// 权限先行
ok(identity.canSee(A, identity.filterVisible([{ family_id: 'F1', visibility: 'only_me', owner_id: 'M1', deleted: 0 }], A)[0]), 'VIS-01 本人私有可见');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'only_me', owner_id: 'M1', deleted: 0 }], B).length, 0, 'VIS-02 他人私有不可见');
eq(identity.filterVisible([{ family_id: 'F2', visibility: 'family', deleted: 0 }], A).length, 0, 'VIS-03 跨家庭不可见');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'core_family', deleted: 0 }], A).length, 1, 'VIS-04 创建者可见「家人可见」条目');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'core_family', deleted: 0 }], B).length, 1, 'VIS-04b 普通成员可见「家人可见」条目');
const K = identity.bind({ unionId: 'uK', mpOpenid: 'oK', miniOpenid: 'mK', familyId: 'F1', memberId: 'M4', displayName: '孩子', role: 'child' }).binding;
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'core_family', deleted: 0 }], K).length, 1, 'VIS-05 孩子角色同样可见「家人可见」条目（角色不参与过滤）');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'only_me', owner_id: 'M4', deleted: 0 }], K).length, 1, 'VIS-05b 本人可见自己创建的仅自己条目');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'core_famliy', deleted: 0 }], B).length, 0, 'VIS-06 未识别脏值 fail-closed 不当全员可见');
eq(identity.filterVisible([{ family_id: 'F1', visibility: 'only_me', owner_id: 'M1', deleted: 0 }], A).length, 1, 'VIS-07 仅自己条目按归属判定');

// 脱敏策略 B
eq(sanitizeTitle('联系 13800138000'), '联系 [已隐藏]', 'SAN-01 手机号');
eq(sanitizeTitle('去海淀实验小学接孩子'), '去[已隐藏]接孩子', 'SAN-02 机构名过滤保留动作');
eq(sanitizeTitle('护照到期办理'), '护照到期办理', 'SAN-03 普通词保留');
ok(sanitizeLocation('3号楼502室').indexOf('502') === -1, 'SAN-04 门牌裁剪');
eq(sanitizeLocation('玄关抽屉'), '玄关抽屉', 'SAN-05 粒度保留');

// 6 类意图
eq(classifyIntent('护照放哪了', NOW).intent, 'name', 'INT-01 按名称');
eq(classifyIntent('玄关抽屉里有什么', NOW).intent, 'location', 'INT-02 按位置');
eq(classifyIntent('最近有什么要过期的', NOW).intent, 'expire', 'INT-03 按到期');
eq(classifyIntent('家藏里有哪些证件', NOW).intent, 'category', 'INT-04 按类别');
eq(classifyIntent('今天有什么提醒', NOW).intent, 'tasks', 'INT-05 待办');
eq(classifyIntent('家里一共记了多少东西', NOW).intent, 'stats', 'INT-06 统计');

// 查询回答
const q1 = qe.answer('护照放哪了', A);
ok(q1.reply.indexOf('护照') !== -1 && q1.reply.indexOf('玄关抽屉') !== -1, 'Q-01 按名称命中');
ok(q1.reply.indexOf('13800138000') === -1, 'Q-02 出站脱敏');
ok(q1.reply.indexOf('外人护照') === -1, 'Q-03 跨家庭隔离');

const q2 = qe.answer('玄关抽屉里有什么', A);
ok(q2.reply.indexOf('护照') !== -1, 'Q-04 按位置命中');

const q3 = qe.answer('最近有什么要过期的', A);
ok(q3.reply.indexOf('护照') !== -1 && q3.reply.indexOf('车险保单') !== -1, 'Q-05 按到期命中');

const q4 = qe.answer('家藏里有哪些证件', A);
ok(q4.reply.indexOf('护照') !== -1, 'Q-06 按类别命中');

const q5 = qe.answer('今天有什么提醒', A);
ok(q5.reply.indexOf('接孩子放学') !== -1, 'Q-07 待办命中');

const q6 = qe.answer('家里一共记了多少东西', A);
ok(q6.reply.indexOf('共记了') !== -1, 'Q-08 统计命中');

// 分页：≤6 项 + 更多
const q7 = qe.answer('我的家记', A);
ok(q7.shown <= 6, 'Q-09 单页不超过 6 项');
ok(q7.reply.indexOf('更多') !== -1, 'Q-10 超出提示更多');
const q8 = qe.answer('更多', A);
ok(q8.reply.indexOf('· ') !== -1, 'Q-11 更多续取下一页');

// 多轮上下文与指代消解
const q9 = qe.answer('它', A);
ok(q9.reply.indexOf('· ') !== -1 || q9.reply.indexOf('共记了') !== -1, 'Q-12 指代借用最近意图');
const q10 = qe.answer('它', C);
eq(q10.code, 'NEEDS_CLARIFY', 'Q-13 无上下文时澄清不猜测');

// 2048 字节上限
const tooLong = truncateBytes('很长的内容'.repeat(1000), 2048);
ok(Buffer.byteLength(tooLong, 'utf8') <= 2048, 'Q-14 2048 字节上限');
const fmt = formatReply([], classifyIntent('不存在物品', NOW), {});
ok(fmt.indexOf('没找到') !== -1, 'Q-15 空结果话术');

// 邀请令牌
const inv = identity.createInvite('F1', { role: 'member' });
const bound = identity.consumeInvite(inv.token, 'oGrand', 'uGrand', 'M9', '爷爷');
eq(bound.binding.family_id, 'F1', 'ID-03 邀请令牌绑定');
eq(identity.consumeInvite(inv.token, 'oGrand2', 'uGrand2', 'M10', '重复').error, 'token used', 'ID-04 令牌一次性');

console.log('QUERY RESULT: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
