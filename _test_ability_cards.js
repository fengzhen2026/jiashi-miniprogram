// 家序 · P1 能力卡 / 成员录入 / 状态图例 验收
// 运行：node _test_ability_cards.js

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
ok(abilities.length === 8, 'AC-01 首启展示 8 张能力卡', '实际 ' + abilities.length);
ok(abilities.every(function (a) { return a.no && a.title && a.desc && a.sample && a.result && a.domainLabel; }),
  'AC-02 每张卡有编号/域标签/标题/说明/示例/解析结果');
ok(abilities.every(function (a) { return a.result.indexOf('已拆成结构化草稿') === -1; }),
  'AC-03 八句示例均被引擎识别出字段');

const ai = require('./utils/ai');
const ctx = {
  members: [{ name: '妈妈', aliases: [] }, { name: '爸爸', aliases: [] }, { name: '朵朵', aliases: [] }],
  me: { name: '妈妈' },
};
const parsed = abilities.map(function (a) { return ai.parseText(a.sample, ctx); });
ok(parsed[0].isTrip, 'AC-04 卡片1 覆盖行程识别');
ok(parsed[1].viewType === 'wait_other', 'AC-05 卡片2 覆盖交接「等对方」', parsed[1].viewType);
ok(parsed[2].viewType === 'follow_up', 'AC-06 卡片3 覆盖「需跟进」', parsed[2].viewType);
ok(parsed[3].repeat === '每学期' && parsed[3].location === '实验小学', 'AC-07 卡片4 覆盖周期+地点');

// 新增 4 张：语义能力解析 + result 展示位不留空
ok(parsed[4].dueText.indexOf('07:30') !== -1 && parsed[4].assignee === '妈妈',
  'AC-07a 卡片5 覆盖中文数字时刻+带娃负责人兜底', parsed[4].dueText + '/' + parsed[4].assignee);
ok(parsed[5].dueText.indexOf('下月10号') !== -1, 'AC-07b 卡片6 覆盖长日期（下月X号）', parsed[5].dueText);
ok(parsed[6].visibility === 'only_me' && abilities[6].result.indexOf('仅自己可见') !== -1,
  'AC-07c 卡片7 覆盖隐私分级且 result 展示该能力', abilities[6].result);
ok(parsed[7].altTimes.length === 1 && abilities[7].result.indexOf('识别到 2 个时间') !== -1,
  'AC-07d 卡片8 覆盖多时间候选且 result 展示该能力', abilities[7].result);
ok(abilities.every(function (a) { return ['记录', '流转', '记忆'].indexOf(a.domainLabel) !== -1; }),
  'AC-07e 八张卡均带合法能力域标签');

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
ok(setupJs.indexOf("PENDING_INVITE_KEY = 'jiashi_pending_members_v1'") !== -1 &&
  setupJs.indexOf('parseInviteNames') !== -1,
  'AC-11 待邀请名单本地保存，不伪造云端成员');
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
