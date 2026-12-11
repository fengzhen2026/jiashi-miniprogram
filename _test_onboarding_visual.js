// 回归：欢迎屏插画与首屏压缩契约
// 运行：node _test_onboarding_visual.js
// 校验点：
//  OV-01 插画文件存在、合法 PNG、640×440、体积 < 100KB、含透明通道
//  OV-02 hero 区引用插画且为绝对定位背景层（不占文档流）
//  OV-03 信任说明合并为 1 条，身份说明已删除
//  OV-04 能力卡改为 scroll-view 横向滑动，卡片数仍为 4（wx:for 保留）
//  OV-05 DOM 顺序：hero → trust → ability → choices → skip（说服链路不变）
//  OV-06 入场动效仅用 transform/opacity 关键帧，并有降级
//  OV-07 生成脚本存在且输出路径与 wxml 引用一致
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra !== undefined ? '  ->  ' + JSON.stringify(extra) : '')); }
}

const appDir = __dirname;
const wxml = fs.readFileSync(path.join(appDir, 'pages/onboarding/onboarding.wxml'), 'utf8');
const wxss = fs.readFileSync(path.join(appDir, 'pages/onboarding/onboarding.wxss'), 'utf8');
const js = fs.readFileSync(path.join(appDir, 'pages/onboarding/onboarding.js'), 'utf8');
const script = fs.readFileSync(path.join(appDir, 'scripts/gen_onboarding_hero.py'), 'utf8');
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const imgRel = '/images/onboarding/hero.png';
const imgPath = path.join(appDir, imgRel);
ok(fs.existsSync(imgPath), 'OV-01a 插画文件存在', imgRel);
if (fs.existsSync(imgPath)) {
  const buf = fs.readFileSync(imgPath);
  ok(buf.subarray(0, 8).equals(PNG_SIG), 'OV-01b 合法 PNG 格式');
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  ok(w === 640 && h === 440, 'OV-01c 尺寸 640×440', [w, h]);
  ok(buf.length < 100 * 1024, 'OV-01d 体积 < 100KB', buf.length);
  ok(buf[25] === 6, 'OV-01e RGBA 透明通道（色彩类型 6）', buf[25]);
}

ok(wxml.indexOf('class="hero-art"') !== -1, 'OV-02a hero 含插画元素');
ok(wxml.indexOf('src="' + imgRel + '"') !== -1, 'OV-02b 插画引用路径正确', imgRel);
const imgTag = (wxml.match(/<image[^>]*hero-art[^>]*>/) || [''])[0];
ok(imgTag.indexOf('aria-hidden="true"') !== -1, 'OV-02c 插画标记 aria-hidden 不干扰读屏');
ok(/\.hero-art\s*\{[^}]*position:\s*absolute/.test(wxss), 'OV-02d 插画绝对定位不占文档流');
ok(/\.hero\s*\{[^}]*overflow:\s*hidden/.test(wxss), 'OV-02e hero 裁切溢出插画');
ok(/\.hero-art[\s\S]*?pointer-events:\s*none/.test(wxss), 'OV-02f 插画不拦截点击');

const trustCount = (wxml.match(/class="trust"/g) || []).length;
ok(trustCount === 1, 'OV-03a 信任说明合并为 1 条', trustCount);
ok(wxml.indexOf('identity-note') === -1, 'OV-03b 独立身份说明段已移除');
ok(wxml.indexOf('示例名字仅为演示') !== -1, 'OV-03b2 身份告知语义保留在信任说明中');
ok(wxss.indexOf('.trust-sub') === -1, 'OV-03c 旧信任副条样式已清理');
ok(wxss.indexOf('.identity-note') === -1, 'OV-03d 旧身份说明样式已清理');

ok(/<scroll-view[^>]*class="ability-scroll"[^>]*scroll-x/.test(wxml), 'OV-04a 能力卡容器为横向滚动 scroll-view');
ok((wxml.match(/wx:for="\{\{abilities\}\}"/g) || []).length === 1, 'OV-04b 能力卡仍由 4 项数据渲染');
ok(js.indexOf('ABILITY_ITEMS') !== -1 && (js.match(/no: '0[1-4]'/g) || []).length === 4, 'OV-04c 保留 4 个能力示例');
ok(/enable-flex/.test(wxml), 'OV-04d 启用 flex 横滑布局');
ok(/display:\s*inline-block/.test(wxss), 'OV-04e 卡片行内块排列');

const pos = function (s) { return wxml.indexOf(s); };
const heroP = pos('class="hero"');
const trustP = pos('class="trust"');
const headP = pos('class="ability-heading"');
const scrollP = pos('class="ability-scroll"');
const choicesP = pos('class="choices"');
const skipP = pos('class="skip"');
ok(heroP < trustP && trustP < headP && headP < scrollP && scrollP < choicesP && choicesP < skipP,
  'OV-05 DOM 顺序 hero→trust→ability→choices→skip 未变',
  [heroP, trustP, headP, scrollP, choicesP, skipP]);

ok(/@keyframes heroRise[\s\S]*?transform:[\s\S]*?opacity/.test(wxss), 'OV-06a hero 上浮动效声明存在');
ok(/@keyframes fadeIn/.test(wxss), 'OV-06b 淡入动效声明存在');
const kfBlocks = wxss.match(/@keyframes[\s\S]*?\n\}/g) || [];
ok(kfBlocks.every(function (b) { return !/(height|width|margin|padding|top|left)\s*:/.test(b); }),
  'OV-06c 关键帧只动 transform/opacity，不触发布局属性');
ok(/prefers-reduced-motion/.test(wxss), 'OV-06d 提供减少动效降级');

ok(fs.existsSync(path.join(appDir, 'scripts/gen_onboarding_hero.py')), 'OV-07a 生成脚本存在');
ok(script.indexOf('"images" / "onboarding"') !== -1 && script.indexOf('"hero.png"') !== -1,
  'OV-07b 脚本输出路径与 wxml 引用一致');
ok(wxml.indexOf('wx:for="{{abilities}}"') !== -1, 'OV-07c 能力卡数据绑定保持');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
