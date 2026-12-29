// 家序 · P1 能力卡 / 成员录入 / 状态图例 验收
// 运行：node _test_ability_cards.js

// 固定时钟：卡片5 示例「周六」由 ai.parseText 用 new Date() 相对解析，
// 断言写死「12月19日」；真实日期漂移（如 12-20）会导致 AC-07a 误报失败。
// 锁定到 2026-12-17（测试基准），带参 new Date(y,m,d) 行为保持不变。
const _RealDate = Date;
const _FIXED = new _RealDate(2026, 11, 17, 12, 0, 0).getTime();
function _MockDate() {
  return arguments.length ? new (Function.prototype.bind.apply(_RealDate, [null].concat([].slice.call(arguments))))() : new _RealDate(_FIXED);
}
_MockDate.prototype = _RealDate.prototype;
_MockDate.now = function () { return _FIXED; };
_MockDate.parse = _RealDate.parse;
_MockDate.UTC = _RealDate.UTC;
global.Date = _MockDate;

const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail ? ' → ' + detail : '')); }
}

global.wx = {
  getStorageSync() { return ''; },
  setStorageSync() {},
  reLaunch() {},
  showToast() {},
};
let onboardingDef = null;
global.Page = function (o) { onboardingDef = o; };
require('./pages/onboarding/onboarding.js');

const abilities = (onboardingDef && onboardingDef.data && onboardingDef.data.abilities) || [];
ok(abilities.length === 9, 'AC-01 首启展示 9 张能力卡', '实际 ' + abilities.length);
ok(abilities.every(function (a) { return a.no && a.title && a.desc && a.sample && a.result && a.domainLabel; }),
  'AC-02 每张卡有编号/域标签/标题/说明/示例/解析结果');
ok(abilities.every(function (a) { return a.result.indexOf('已拆成结构化草稿') === -1; }),
  'AC-03 九句示例均被引擎识别出字段');
ok(abilities.every(function (a, i) { return a.no === String(i + 1).padStart(2, '0'); }),
  'AC-03a 卡片编号按优先级顺序连续');

const ai = require('./utils/ai');
const ctx = {
  members: [{ name: '妈妈', aliases: [] }, { name: '爸爸', aliases: [] }, { name: '朵朵', aliases: [] }],
  me: { name: '妈妈' },
};
const parsed = abilities.map(function (a) { return ai.parseText(a.sample, ctx); });
// 卡片1：接娃+交接+周期，conf 1.0，result 首屏信息密度最高
ok(parsed[0].viewType === 'wait_other' && parsed[0].assignee === '爸爸' &&
  parsed[0].repeat === '每周四' && parsed[0].location === '实验小学',
'AC-04 卡片1 覆盖交接+负责人+周期+地点', JSON.stringify({ v: parsed[0].viewType, a: parsed[0].assignee, r: parsed[0].repeat, l: parsed[0].location }));
// 卡片2：带娃就医，第一人称负责人兜底
ok(parsed[1].assignee === '妈妈' && parsed[1].location === '医院',
  'AC-05 卡片2 覆盖带娃就医+负责人兜底', parsed[1].assignee + '/' + parsed[1].location);
// 卡片3：隐私分级且 result 露出该能力
ok(parsed[2].visibility === 'only_me' && abilities[2].result.indexOf('仅自己可见') !== -1,
  'AC-06 卡片3 覆盖隐私分级且 result 展示该能力', abilities[2].result);
// 卡片4：行程+中文时刻
ok(parsed[3].isTrip && parsed[3].dueText.indexOf('07:30') !== -1 &&
  abilities[3].result.indexOf('识别为行程') !== -1,
'AC-07 卡片4 覆盖行程识别+中文时刻且 result 展示', abilities[3].result);

// 卡片5~9：生活高频场景，每张 result 至少露出 2 个字段
ok(parsed[4].location === '菜鸟驿站' && parsed[4].dueText.indexOf('12月19日') !== -1,
  'AC-07a 卡片5 取件覆盖地点+相对日期', abilities[4].result);
ok(parsed[5].viewType === 'follow_up' && parsed[5].assignee === '爸爸' &&
  abilities[5].result.indexOf('需跟进') !== -1,
'AC-07b 卡片6 跟进覆盖需跟进+负责人且 result 展示', abilities[5].result);
ok(parsed[6].location === '盒马' && abilities[6].result.indexOf('盒马') !== -1,
  'AC-07c 卡片7 采购覆盖地点且 result 展示', abilities[6].result);
ok(parsed[7].repeat === '每周六' && parsed[7].dueText.indexOf('10:00') !== -1,
  'AC-07d 卡片8 周期覆盖重复规则+时刻', abilities[7].result);
ok(parsed[8].viewType === 'wait_other' && parsed[8].assignee === '爸爸' && parsed[8].location === '学校',
  'AC-07e 卡片9 缴费交办覆盖等对方+负责人+地点', abilities[8].result);
ok(abilities.every(function (a) { return ['记录', '流转', '记忆'].indexOf(a.domainLabel) !== -1; }),
  'AC-07f 九张卡均带合法能力域标签');
// 每张 result 至少展示 2 个能力位，杜绝「只有日期」的弱卡
ok(abilities.every(function (a) { return a.result.split(' · ').length >= 2; }),
  'AC-07g 每张卡 result 至少展示 2 个能力位', abilities.map(function (a) { return a.result; }).join(' | '));

const obWxml = fs.readFileSync(path.join(__dirname, 'pages/onboarding/onboarding.wxml'), 'utf8');
ok((obWxml.indexOf('ability-list') !== -1 || obWxml.indexOf('ability-scroll') !== -1) &&
  obWxml.indexOf('{{item.result}}') !== -1,
  'AC-08 能力卡内嵌试算结果，不跳页');
ok(obWxml.indexOf('示例名字仅为演示') !== -1 || obWxml.indexOf('示例中的家人名字只是演示身份') !== -1,
  'AC-09 明确示例身份不泄漏到正式模式');
ok(obWxml.indexOf('{{abilities.length}}') !== -1 && obWxml.indexOf('ability-cta') !== -1 &&
  obWxml.indexOf('bindtap="startLive"') !== -1,
  'AC-09a 副标题动态计数，末卡 CTA 复用进入主流程');
ok(obWxml.indexOf('ability-domain domain-{{item.domain}}') !== -1, 'AC-09b 卡片渲染能力域角标');

const obWxss = fs.readFileSync(path.join(__dirname, 'pages/onboarding/onboarding.wxss'), 'utf8');
ok(obWxss.indexOf('.ability-card:last-child') !== -1 && obWxss.indexOf('padding-right') !== -1,
  'AC-09c 横滑末尾留白，最后一张不贴边');
ok(obWxss.indexOf('.domain-log') !== -1 && obWxss.indexOf('.domain-flow') !== -1 &&
  obWxss.indexOf('.domain-memory') !== -1, 'AC-09d 三种能力域角标均有样式');

const setupWxml = fs.readFileSync(path.join(__dirname, 'pages/setup/setup.wxml'), 'utf8');
const setupJs = fs.readFileSync(path.join(__dirname, 'pages/setup/setup.js'), 'utf8');
ok(setupWxml.indexOf('家里还有谁') !== -1 && setupWxml.indexOf('onFamilyMembers') !== -1,
  'AC-10 建家庭表单含一句话成员录入');
const familyKeysJs = fs.readFileSync(path.join(__dirname, 'utils/family-keys.js'), 'utf8');
ok(familyKeysJs.indexOf("PENDING_INVITE_KEY = 'jiashi_pending_members_v1'") !== -1 &&
  setupJs.indexOf('parseInviteNames') !== -1 && setupJs.indexOf('savePendingInvites') !== -1,
  'AC-11 待邀请名单本地按家庭分键保存，不伪造云端成员');
ok(setupWxml.indexOf('待邀请：{{pendingInviteText}}') !== -1,
  'AC-12 创建后提示待邀请名单与邀请码');

const indexWxml = fs.readFileSync(path.join(__dirname, 'pages/index/index.wxml'), 'utf8');
const indexWxss = fs.readFileSync(path.join(__dirname, 'pages/index/index.wxss'), 'utf8');
['待我处理', '等对方', '需跟进', '已完成'].forEach(function (label, i) {
  ok(indexWxml.indexOf(label) !== -1, 'AC-1' + (3 + i) + ' 首页图例含「' + label + '」');
});
ok(indexWxml.indexOf('带「示例」角标的是内置演示内容') !== -1,
  'AC-17 首页解释示例角标');
ok(indexWxss.indexOf('.legend-dot') !== -1,
  'AC-18 图例有对应样式');

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
