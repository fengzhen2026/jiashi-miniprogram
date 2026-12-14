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
eq(w.composeWeatherText('雷阵雨 25°'), '⛈️ 雷阵雨 25° · ☔ 带伞', '公共源雷阵雨带伞+符号');
eq(w.composeWeatherText('晴'), '☀️ 晴', '无温度的文案');
eq(w.composeWeatherText(''), '', '空文案');
eq(w.composeWeatherText(null), '', 'null 文案');

console.log('[4] 行动提示：优先级 强对流 > 雨 > 雪 > 雾霾');
eq(w.tipOf('小雨'), '带伞', '小雨带伞');
eq(w.tipOf('中到大雨 22°'), '带伞', '中到大雨带伞');
eq(w.tipOf('雷阵雨'), '带伞', '雷阵雨带伞');
eq(w.tipOf('雨夹雪'), '带伞', '雨夹雪按降水处理');
eq(w.tipOf('小雪'), '防滑', '小雪防滑');
eq(w.tipOf('暴雪 -5°'), '防滑', '暴雪防滑');
eq(w.tipOf('霾'), '戴口罩', '霾戴口罩');
eq(w.tipOf('中度雾霾'), '戴口罩', '雾霾戴口罩');
eq(w.tipOf('扬沙'), '戴口罩', '沙尘戴口罩');
eq(w.tipOf('台风'), '少出门', '台风少出门');
eq(w.tipOf('冰雹'), '少出门', '冰雹少出门');
eq(w.tipOf('晴'), '', '晴天不给多余提示');
eq(w.tipOf('多云 0°'), '', '多云不给提示');
eq(w.tipOf(''), '', '空文案无提示');
eq(w.tipOf(null), '', 'null 无提示');
eq(w.tipOf('未知天气', '999'), '', '未知 code 无提示');
eq(w.composeWeatherText('霾 8°'), '🌫️ 霾 8° · 😷 戴口罩', '雾霾完整合成');
eq(w.composeWeatherText('小雪 0°'), '❄️ 小雪 0° · ⚠️ 防滑', '雪完整合成');
eq(w.composeWeatherText('晴 25°'), '☀️ 晴 25°', '晴天不追加分隔符');

console.log('[5] 提示拆分：正文与提示分离，供单独上色');
eq(w.splitWeather('🌧️ 中雨 12° · 带伞').main, '🌧️ 中雨 12°', '拆分正文');
eq(w.splitWeather('🌧️ 中雨 12° · 带伞').tip, '带伞', '拆分提示');
eq(w.splitWeather('🌫️ 霾 8° · 戴口罩').tip, '戴口罩', '三字提示');
eq(w.splitWeather('☀️ 晴 25°').tip, '', '无提示时 tip 为空');
eq(w.splitWeather('☀️ 晴 25°').main, '☀️ 晴 25°', '无提示时正文原样');
eq(w.splitWeather('').main, '', '空文案 main 为空');
eq(w.splitWeather(null).tip, '', 'null 不报错');
// 组合闭环：合成后再拆，正文与提示都能取回
eq(w.splitWeather(w.composeWeatherText('小雪 0°')).tip, '⚠️ 防滑', '合成→拆分闭环');
eq(w.TIP_ICON['带伞'], '☔', '带伞配伞符号');
eq(w.TIP_ICON['戴口罩'], '😷', '口罩配口罩符号');
eq(Object.keys(w.TIP_ICON).length, 4, '四类提示各有一个符号');
eq(w.composeWeatherText('晴 25°').indexOf('·'), -1, '无提示不出现分隔符');

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
if (fail) process.exit(1);
