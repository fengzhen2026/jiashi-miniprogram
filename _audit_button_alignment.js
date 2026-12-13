/**
 * 全页面按钮对齐静态审计
 * 覆盖：文字按钮垂直居中一致性 + 并排按钮组间距
 * 用法：node _audit_button_alignment.js
 * 退出码：0=无 WARN/MISS；1=存在需关注项
 */
const fs = require('fs');
const path = require('path');
const root = __dirname;

const files = ['app.wxss', ...fs.readdirSync(path.join(root, 'pages'))
  .filter(d => fs.existsSync(path.join(root, 'pages', d, d + '.wxss')))
  .map(d => 'pages/' + d + '/' + d + '.wxss')];

// 每个文件独立解析，避免同名选择器跨文件覆盖
function rules(file) {
  const txt = fs.readFileSync(path.join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  const map = {};
  while ((m = re.exec(txt))) {
    m[1].split(',').forEach(s => {
      const k = s.trim();
      if (k && !map[k]) map[k] = { sel: k, body: m[2], file };
    });
  }
  return map;
}
const byFile = {};
files.forEach(f => (byFile[f] = rules(f)));

function prop(body, k) {
  const m = body.match(new RegExp('(?:^|[;\\n])\\s*' + k + '\\s*:\\s*([^;\\n]+)'));
  return m ? m[1].trim() : null;
}
function num(v) {
  const m = String(v || '').match(/^([\d.]+)rpx$/);
  return m ? parseFloat(m[1]) : null;
}
function get(file, sel) { return byFile[file] && byFile[file][sel]; }

// 文字型按钮：审计垂直居中（头像按钮等标 INFO）
const BTN = [
  ['app.wxss', '.primary-button'], ['app.wxss', '.ghost-button'], ['app.wxss', '.exit-btn'],
  ['pages/detail/detail.wxss', '.act'], ['pages/detail/detail.wxss', '.rc-btn'],
  ['pages/detail/detail.wxss', '.rc-clear'], ['pages/detail/detail.wxss', '.reopen-btn'],
  ['pages/collect/collect.wxss', '.ai-refine-btn'], ['pages/collect/collect.wxss', '.parse-btn'],
  ['pages/collect/collect.wxss', '.dock-btn'], ['pages/collect/collect.wxss', '.dup-btn'],
  ['pages/collect/collect.wxss', '.example'], ['pages/collect/collect.wxss', '.loc-chip'],
  ['pages/collect/collect.wxss', '.due-pill'], ['pages/collect/collect.wxss', '.due-clear'],
  ['pages/collect/collect.wxss', '.today-chip'],
  ['pages/onboarding/onboarding.wxss', '.migration-btn'],
  ['pages/family/family.wxss', '.invite-btn'], ['pages/report/report.wxss', '.share-btn'],
  ['pages/index/index.wxss', '.starter-chip'], ['pages/setup/setup.wxss', '.tab'],
];
function vAlign(r) {
  const b = r.body, disp = prop(b, 'display') || '', ai = prop(b, 'align-items') || '';
  const h = num(prop(b, 'height')), mh = num(prop(b, 'min-height'));
  const lhRaw = prop(b, 'line-height'), lh = num(lhRaw), pad = prop(b, 'padding');
  if (/flex/.test(disp) && /center/.test(ai)) return ['PASS', 'flex 居中'];
  if (h !== null && lh !== null) {
    const d = Math.abs(h - lh);
    return d <= 2 ? ['PASS', `等高居中 ${h}/${lh}`] : ['WARN', `高/行高差 ${d}rpx`];
  }
  if (mh !== null && lhRaw && /^\d+(\.\d+)?$/.test(lhRaw)) return ['WARN', `min-height+倍数行高(${lhRaw})，依赖 flex`];
  if (pad && h === null && mh === null) return ['PASS', 'padding 自然高'];
  if (h !== null && lh === null) return ['INFO', '固定高无行高(头像/图标类)'];
  return ['INFO', '继承微信 button 默认居中'];
}

// 并排按钮组容器间距
const GROUPS = [
  ['pages/detail/detail.wxss', '.action-grid'], ['pages/detail/detail.wxss', '.rc-actions'],
  ['pages/detail/detail.wxss', '.rc-chips'],
  ['pages/collect/collect.wxss', '.dock-inner'], ['pages/collect/collect.wxss', '.draft-head'],
  ['pages/collect/collect.wxss', '.due-editor'],
  ['app.wxss', '.exit-actions'], ['pages/onboarding/onboarding.wxss', '.migration-actions'],
  ['pages/setup/setup.wxss', '.tabs'], ['pages/index/index.wxss', '.legend-row'],
];
function gapChk(r) {
  const b = r.body;
  const g = num(prop(b, 'gap')) || num(prop(b, 'column-gap'));
  if (g !== null) return g >= 12 ? ['PASS', `gap ${g}rpx`] : ['WARN', `gap 仅 ${g}rpx`];
  return ['INFO', '无显式 gap(子项用 margin 控制)'];
}

let issues = 0;
const rows = [];
rows.push(['A 垂直居中', '文件', '选择器', '判定', '说明']);
BTN.forEach(([f, s]) => {
  const r = get(f, s);
  let st, msg;
  if (!r) { st = 'MISS'; msg = '未找到'; issues++; }
  else [st, msg] = vAlign(r);
  if (st === 'WARN') issues++;
  rows.push(['', f.replace('pages/', ''), s, st, msg]);
});
rows.push(['B 组间距', '文件', '选择器', '判定', '说明']);
GROUPS.forEach(([f, s]) => {
  const r = get(f, s);
  let st, msg;
  if (!r) { st = 'MISS'; msg = '未找到'; issues++; }
  else [st, msg] = gapChk(r);
  if (st === 'WARN') issues++;
  rows.push(['', f.replace('pages/', ''), s, st, msg]);
});

const w = [12, 26, 20, 8, 30];
rows.forEach(r => {
  if (r[0]) { console.log('\n===== ' + r[0] + ' ====='); console.log(r.slice(1).map((c, i) => String(c).padEnd(w[i + 1])).join(' | ')); return; }
  console.log(r.slice(1).map((c, i) => String(c).padEnd(w[i + 1])).join(' | '));
});
console.log('\n===== 汇总 =====');
console.log(issues === 0 ? 'PASS：未发现垂直居中偏差，并排按钮组间距均达标' : `需关注 ${issues} 项`);
process.exit(issues === 0 ? 0 : 1);
