// 回归：收集页文案改造（帮我整理 / 待确认草稿 / 用户语言 engine / 降级提示）
// 运行：node _test_collect_copy.js
const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const appDir = __dirname;
const wxml = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxml'), 'utf8');
const js = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.js'), 'utf8');
const wxss = fs.readFileSync(path.join(appDir, 'pages', 'collect', 'collect.wxss'), 'utf8');

// --- 静态文案断言 ---
ok(wxml.indexOf("'整理中…' : '帮我整理'") !== -1, 'CPY-01 主按钮=帮我整理/整理中');
ok(js.indexOf('已填入，点「帮我整理」即可') !== -1, 'CPY-02 填入 toast 同步');
ok(wxml.indexOf('待确认草稿') !== -1 && wxml.indexOf('AI 草稿') === -1, 'CPY-03 草稿卡标题=待确认草稿');
ok(wxml.indexOf('{{engineLabel || \'快速整理\'}}') !== -1, 'CPY-04 engine 兜底=快速整理');
ok(wxml.indexOf('wx:if="{{!demoMode}}" class="engine-tag') !== -1, 'CPY-05 演示模式隐藏 engine 标签');
ok(wxml.indexOf("'仅本地·不上传'") !== -1 && wxml.indexOf("'让 AI 再优化'") !== -1, 'CPY-06 refine 三态文案');
ok(js.indexOf("engine === 'llm' ? 'AI 优化过' : '快速整理'") !== -1, 'CPY-07 label 映射用户语言');
ok(js.indexOf("engineLabel: '优化中…'") !== -1, 'CPY-08 loading 文案与按钮错开');
ok(wxml.indexOf('draft.degradeTip') !== -1 && wxss.indexOf('.degrade-tip') !== -1, 'CPY-09 降级提示条 UI 存在');
ok(wxml.indexOf('让家序整理') === -1 && wxml.indexOf('AI 重新整理') === -1, 'CPY-10 旧文案无残留');

// --- degradeTip 计算逻辑（直接复用 collect.js 的映射片段，隔离验证） ---
function calcDegrade(engine, engineError) {
  const label = engine === 'llm' ? 'AI 优化过' : '快速整理';
  const failReason = (engine === 'rules-fallback' || engine === 'throttled')
    ? String(engineError || '').trim() : '';
  const degradeTip = failReason
    ? 'AI 整理未成功（' + failReason + '），已用本地结果。核对无误可直接创建，或点「让 AI 再优化」重试。'
    : '';
  return { label, degradeTip };
}
let r = calcDegrade('llm', '');
ok(r.label === 'AI 优化过' && r.degradeTip === '', 'CPY-11 成功态无降级提示');
r = calcDegrade('rules', '');
ok(r.label === '快速整理' && r.degradeTip === '', 'CPY-12 纯本地无降级提示');
r = calcDegrade('rules-fallback', 'AI 额度不足');
ok(r.label === '快速整理' && r.degradeTip.indexOf('AI 额度不足') !== -1, 'CPY-13 AI 失败显示原因');
r = calcDegrade('throttled', '5 秒内已整理过同一句');
ok(r.degradeTip.indexOf('5 秒内已整理过同一句') !== -1, 'CPY-14 限流显示原因');
r = calcDegrade('rules-fallback', '   ');
ok(r.degradeTip === '', 'CPY-15 空原因不提示');

console.log('\n=== CPY PASS=' + pass + ' FAIL=' + fail + ' ===');
if (fail) process.exit(1);
