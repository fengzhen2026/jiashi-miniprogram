/**
 * 全页面按钮对齐 + Design Token 合规审计
 * 覆盖：
 *   A 文字按钮垂直居中一致性
 *   B 并排按钮组间距
 *   C 已迁移文件的 Token 合规（禁止裸色值 / 裸字号）
 * 用法：node _audit_button_alignment.js
 * 退出码：0=全部通过；1=存在 WARN/MISS
 *
 * 说明：B/C 会先把 var(--x) 解析成实际 rpx 值再判定，
 * 因此 token 化改造后判定口径与改造前一致，不会因用了变量而漏判。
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

/* ---------- Token 表：从 app.wxss 的 page{} 读取，供 var() 解析 ---------- */
const TOKENS = {};
(function loadTokens() {
  const body = (byFile['app.wxss'] && byFile['app.wxss']['page'] || {}).body || '';
  const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(body))) TOKENS[m[1]] = m[2].trim();
})();

function resolve(v) {
  let out = String(v || '');
  for (let i = 0; i < 3 && /var\(/.test(out); i++) {
    out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g, (s, name) => (TOKENS[name] !== undefined ? TOKENS[name] : s));
  }
  return out.trim();
}

function prop(body, k) {
  const m = body.match(new RegExp('(?:^|[;\\n])\\s*' + k + '\\s*:\\s*([^;\\n]+)'));
  return m ? m[1].trim() : null;
}
function num(v) {
  const m = resolve(v).match(/^([\d.]+)rpx$/);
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
  ['pages/followup/followup.wxss', '.tab'],
  ['pages/memory/memory.wxss', '.tab'],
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
  ['pages/detail/detail.wxss', '.due-edit-wrap'],
  ['pages/collect/collect.wxss', '.dock-inner'], ['pages/collect/collect.wxss', '.draft-head'],
  ['pages/collect/collect.wxss', '.due-editor'], ['pages/collect/collect.wxss', '.examples'],
  ['app.wxss', '.exit-actions'], ['pages/onboarding/onboarding.wxss', '.migration-actions'],
  ['pages/setup/setup.wxss', '.tabs'], ['pages/index/index.wxss', '.legend-row'],
];
function gapChk(r) {
  const b = r.body;
  const g = num(prop(b, 'gap')) || num(prop(b, 'column-gap'));
  if (g !== null) return g >= 12 ? ['PASS', `gap ${g}rpx`] : ['WARN', `gap 仅 ${g}rpx`];
  return ['INFO', '无显式 gap(子项用 margin 控制)'];
}

/* ---------- C. Token 合规：已迁移文件不得出现裸色值 / 裸字号 ---------- */
// 已 token 化、纳入强校验的文件（新迁移一页就加一行）
const TOKENIZED = [
  'app.wxss',
  'pages/collect/collect.wxss',
  'pages/tasks/tasks.wxss',
  'pages/followup/followup.wxss',
  'pages/mine/mine.wxss',
  'pages/report/report.wxss',
  'pages/family/family.wxss',
  'pages/setup/setup.wxss',
  'pages/memory/memory.wxss',
  'pages/detail/detail.wxss',
  'pages/onboarding/onboarding.wxss',
];
// 允许保留的字面色值：仅限「语义色阶的中间值」，且全项目只此一处用。
// 新增前先问：这个色会不会在第二处复用？会 → 提成 token，不要加进这里。
const LITERAL_OK = new Set([
  '#ffffff', '#fff',
  '#6941c6',   // .purple 历史兼容，WXML 无引用
  '#fff4e5',   // 推测标记底色
  '#f5dd9f',   // 警示提示条描边
  '#9a5b00',   // 否定提示前景
  '#7a5200',   // 相似事务前景
  '#f5c451',   // 相似事务图标 SVG 填充
  '#4a7c68',   // 成功提示条辅助文字（唯一一处）
]);
// 字号豁免：非正文文本，不适用 7 档文字字阶（图标字号 / 头像首字）
const FS_EXEMPT = {
  'app.wxss': ['.state-icon', '.assignee-avatar'],
  'pages/mine/mine.wxss': ['.profile-avatar'],     // 头像首字
  'pages/report/report.wxss': ['.summary-num'],     // 统计大数
  'pages/family/family.wxss': ['.member-arrow', '.invite-code'], // 箭头符号 / 邀请码
  'pages/onboarding/onboarding.wxss': ['.choice-arrow', '.cta-arrow'], // 箭头符号
};
function tokenAudit(file) {
  const map = byFile[file];
  const exempt = FS_EXEMPT[file] || [];
  const badColor = [];
  const badFs = [];
  Object.keys(map).forEach(sel => {
    if (sel === 'page') return; // token 定义块本身不计
    const body = map[sel].body;
    (body.match(/#[0-9A-Fa-f]{3,8}\b/g) || []).forEach(c => {
      if (!LITERAL_OK.has(c.toLowerCase())) badColor.push(`${sel}:${c}`);
    });
    (body.match(/font-size\s*:\s*[^;\n]+/g) || []).forEach(s => {
      if (/var\(/.test(s)) return;
      if (exempt.indexOf(sel) !== -1) return;
      badFs.push(`${sel}:${s.replace(/\s+/g, '')}`);
    });
  });
  const uniq = a => [...new Set(a)];
  return { badColor: uniq(badColor), badFs: uniq(badFs) };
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
rows.push(['C Token 合规', '文件', '检查项', '判定', '说明']);
TOKENIZED.forEach(f => {
  const { badColor, badFs } = tokenAudit(f);
  if (!badColor.length) rows.push(['', f.replace('pages/', ''), '裸色值', 'PASS', '全部走 var(--*)']);
  else { issues++; rows.push(['', f.replace('pages/', ''), '裸色值', 'WARN', badColor.join(' ')]); }
  if (!badFs.length) rows.push(['', f.replace('pages/', ''), '裸字号', 'PASS', '全部走 var(--fs-*)']);
  else { issues++; rows.push(['', f.replace('pages/', ''), '裸字号', 'WARN', badFs.join(' ')]); }
  // var(--x) 拼错不会报错、只会静默失效，必须静态拦下
  const txt = fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const undef = [...new Set([...txt.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]))]
    .filter(x => TOKENS[x] === undefined);
  if (!undef.length) rows.push(['', f.replace('pages/', ''), 'token 引用', 'PASS', '无未定义变量']);
  else { issues++; rows.push(['', f.replace('pages/', ''), 'token 引用', 'WARN', '未定义: ' + undef.join(' ')]); }
});

const w = [12, 22, 20, 8, 34];
rows.forEach(r => {
  if (r[0]) { console.log('\n===== ' + r[0] + ' ====='); console.log(r.slice(1).map((c, i) => String(c).padEnd(w[i + 1])).join(' | ')); return; }
  console.log(r.slice(1).map((c, i) => String(c).padEnd(w[i + 1])).join(' | '));
});
console.log('\n===== 汇总 =====');
console.log(`Token 表读取：${Object.keys(TOKENS).length} 个变量`);
console.log(issues === 0 ? 'PASS：垂直居中一致、并排间距达标、已迁移文件无裸值' : `需关注 ${issues} 项`);
process.exit(issues === 0 ? 0 : 1);
