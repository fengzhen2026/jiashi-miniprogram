// 家序 · 天气图标回归测试
// 运行：node _test_weather_icon.js
// 覆盖：和风 icon code 映射、文字兜底、文案合成、旧缓存兼容（纯文案仍出图标）。

let pass = 0;
let fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + ' → 期望 "' + expected + '"，实际 "' + actual + '"');
}

const w = require('./utils/weather');

console.log('[1] 和风 icon code → emoji');
eq(w.iconOf('100'), '☀️', '100 晴');
eq(w.iconOf(100), '☀️', '数字型 100 晴');
eq(w.iconOf('101'), '⛅', '101 多云');
eq(w.iconOf('103'), '⛅', '103 晴间多云');
eq(w.iconOf('104'), '☁️', '104 阴');
eq(w.iconOf('150'), '🌙', '150 夜间晴');
eq(w.iconOf('153'), '🌤️', '153 夜间晴间多云');
eq(w.iconOf('300'), '🌧️', '300 小雨');
eq(w.iconOf('303'), '⛈️', '303 暴雨');
eq(w.iconOf('311'), '⛈️', '311 雷雨');
eq(w.iconOf('400'), '❄️', '400 小雪');
eq(w.iconOf('404'), '🌨️', '404 雨夹雪');
eq(w.iconOf('501'), '🌫️', '501 雾');
eq(w.iconOf('600'), '🌀', '600 台风');
eq(w.iconOf('999'), '', '未知 code 不硬给图标');
eq(w.iconOf(''), '', '空 code');
eq(w.iconOf(undefined), '', 'undefined code');

console.log('[2] 文字兜底（公共源 / 旧缓存无 code）');
eq(w.iconFromText('晴'), '☀️', '晴');
eq(w.iconFromText('多云'), '⛅', '多云');
eq(w.iconFromText('阴'), '☁️', '阴');
eq(w.iconFromText('雷阵雨'), '⛈️', '雷优先于雨');
eq(w.iconFromText('小雨'), '🌧️', '雨');
eq(w.iconFromText('小雪'), '❄️', '雪');
eq(w.iconFromText('霾'), '🌫️', '霾');
eq(w.iconFromText('台风'), '🌀', '台风');
eq(w.iconFromText('未知天气'), '', '无法识别不硬给图标');

console.log('[3] 文案合成：图标前置、纯文案不变');
eq(w.composeWeatherText('多云 0°', '101'), '⛅ 多云 0°', '和风 code 优先');
eq(w.composeWeatherText('多云 0°'), '⛅ 多云 0°', '无 code 时文字兜底');
eq(w.composeWeatherText('多云 0°', '999'), '⛅ 多云 0°', 'code 不识别时仍用文字兜底');
eq(w.composeWeatherText('晴 22°', '100'), '☀️ 晴 22°', '晴白天');
eq(w.composeWeatherText('晴 22°', '150'), '🌙 晴 22°', '晴夜间用月亮');
eq(w.composeWeatherText('雷阵雨 25°'), '⛈️ 雷阵雨 25°', '公共源雷阵雨');
eq(w.composeWeatherText('晴'), '☀️ 晴', '无温度的文案');
eq(w.composeWeatherText(''), '', '空文案');
eq(w.composeWeatherText(null), '', 'null 文案');

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
if (fail) process.exit(1);
