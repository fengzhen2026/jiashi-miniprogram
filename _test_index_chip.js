// 家序 · 首页头部文案组合回归测试
// 运行：node _test_index_chip.js
// 只验「日期/节气/天气/未设城市」四态的拼接与优先级，不触网、不依赖真机。
// 通过 require.cache 之外的 wx 桩把模式固定为 demo，避免加载云 SDK。

let mem = { jiashi_mode_v1: 'demo' };
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : ''; },
  setStorageSync(k, v) { mem[k] = v; },
  removeStorageSync(k) { delete mem[k]; },
  showToast() {},
  showModal() {},
  request(o) { if (o && o.fail) o.fail({ errMsg: 'stub' }); },
  navigateTo() {},
  switchTab() {},
  reLaunch() {},
  stopPullDownRefresh() {},
};

let pageCfg = null;
global.Page = function (cfg) { pageCfg = cfg; };
require('./pages/index/index.js');

function newPage() {
  const page = {};
  Object.keys(pageCfg).forEach(function (k) { page[k] = pageCfg[k]; });
  page.data = JSON.parse(JSON.stringify(pageCfg.data));
  page.setData = function (patch) { Object.assign(this.data, patch); };
  return page;
}

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name);
}

console.log('[1] 未设置城市：日期 + 设置城市引导');
let p = newPage();
p.refreshChrome();
p.loadCity();
p.setData({ festLabel: '', termLabel: '', lunarLabel: '', weatherText: '' });
p.renderChip();
ok(/^\d+月\d+日 周[一二三四五六日]$/.test(p.data.dateLine), '日期行格式 = X月X日 周X');
ok(p.data.chipText === p.data.dateLine + ' · 设置城市', '无城市时追加「设置城市」');
ok(p.data.hasCity === false, 'hasCity = false');

console.log('[2] 节气优先于天气');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, termLabel: '大雪', weatherText: '多云 22°' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 大雪', '同日只显示节气，天气让位');
ok(p.data.chipText.indexOf('多云') === -1, '不出现三段拼接');

console.log('[3] 农历节日优先级高于节气与天气');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '腊八', termLabel: '大雪', weatherText: '多云 22°' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 腊八', '节日覆盖节气与天气');

console.log('[4] 天气优先于农历初一/十五');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '', termLabel: '', lunarLabel: '十月十五', weatherText: '多云 22°' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 多云 22°', '有天气时农历让位');
ok(p.data.chipText.indexOf('十五') === -1, '不出现农历残留');

console.log('[4b] 天气缺失时农历兜底占位');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '', termLabel: '', lunarLabel: '十月十五', weatherText: '' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 十月十五', '无天气时农历回填');

console.log('[4c] 节气仍优先于天气');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '', termLabel: '大雪', lunarLabel: '', weatherText: '多云 22°' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 大雪', '节气压过天气');

console.log('[5] 无节气无农历时显示天气');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '', termLabel: '', lunarLabel: '', weatherText: '多云 22°' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine + ' · 多云 22°', '天气正常占位');

console.log('[6] 有城市但天气失败：静默降级为只有日期');
p = newPage();
p.refreshChrome();
p.setData({ hasCity: true, festLabel: '', termLabel: '', lunarLabel: '', weatherText: '' });
p.renderChip();
ok(p.data.chipText === p.data.dateLine, '不出现「获取失败」之类文案');

console.log('[7] 换城市写入本地并清缓存');
p = newPage();
p.refreshChrome();
p.loadCity();
p.onCityChange({ detail: { value: ['北京市', '北京市', '海淀区'] } });
ok(!!mem.jiashi_city_v1 && mem.jiashi_city_v1.city === '北京市', '城市已落本地存储');
ok(p.data.hasCity === true, 'hasCity 置真');
ok(p.data.cityArr[2] === '海淀区', 'picker 回填三级名称');

console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' 通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
