// 回归：tabBar 图标配置与文件契约
// 运行：node _test_tabbar_icons.js
// 校验点：
//  TB-01 app.json tabBar.list 为 5 项，文案顺序正确
//  TB-02 每项都配置了 iconPath 与 selectedIconPath
//  TB-03 10 个图标文件真实存在且为合法 PNG
//  TB-04 每张尺寸 81×81（微信建议尺寸）
//  TB-05 每张 ≤40KB（微信硬限制）
//  TB-06 未选中与选中路径不同，避免两态同图导致选中无反馈
//  TB-07 配置色值与生成脚本色值一致
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const appDir = __dirname;
const app = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8'));
const list = app.tabBar && app.tabBar.list ? app.tabBar.list : [];
const expectedTexts = ['今日', '跟进', '记忆', '家庭', '我的'];
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

ok(list.length === 5, 'TB-01a tabBar 共 5 项', list.length);
ok(list.map(function (x) { return x.text; }).join(',') === expectedTexts.join(','),
  'TB-01b 文案顺序为 今日/跟进/记忆/家庭/我的', list.map(function (x) { return x.text; }));

const configured = list.every(function (x) {
  return typeof x.iconPath === 'string' && x.iconPath.length > 0 &&
    typeof x.selectedIconPath === 'string' && x.selectedIconPath.length > 0;
});
ok(configured, 'TB-02 每项都配置了 iconPath 与 selectedIconPath', list);

let allExist = true;
let allPng = true;
let allSize = true;
let allBytes = true;
const paths = [];

list.forEach(function (x) {
  [x.iconPath, x.selectedIconPath].forEach(function (rel) {
    paths.push(rel);
    const file = path.join(appDir, rel);
    if (!fs.existsSync(file)) { allExist = false; return; }
    const buf = fs.readFileSync(file);
    if (!buf.subarray(0, 8).equals(PNG_SIG)) { allPng = false; return; }
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w !== 81 || h !== 81) allSize = false;
    if (buf.length > 40 * 1024) allBytes = false;
  });
});

ok(paths.length === 10, 'TB-03a 共引用 10 张图标', paths.length);
ok(allExist, 'TB-03b 10 张图标文件均存在', paths.filter(function (p) { return !fs.existsSync(path.join(appDir, p)); }));
ok(allPng, 'TB-03c 均为合法 PNG 格式');
ok(allSize, 'TB-04 尺寸均为 81×81');
ok(allBytes, 'TB-05 单张均不超过 40KB');

const distinct = list.every(function (x) { return x.iconPath !== x.selectedIconPath; });
ok(distinct, 'TB-06 未选中与选中路径不同', list.map(function (x) { return [x.iconPath, x.selectedIconPath]; }));

ok(app.tabBar.color === '#98a2b3', 'TB-07a 未选中色与生成脚本一致', app.tabBar.color);
ok(app.tabBar.selectedColor === '#3157d5', 'TB-07b 选中色与生成脚本一致', app.tabBar.selectedColor);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
