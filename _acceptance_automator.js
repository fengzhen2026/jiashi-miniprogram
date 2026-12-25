// 官方级验收：微信开发者工具真实渲染 → 首页胶囊 / 列表前缀 / 长文案截断
// 前置：cli auto --project <本目录> --auto-port 9434 已启动，首页已打开且页面栈非空
// 约束：本工具版本下 automator 的 pageStack()/reLaunch()/new Function 有兼容 bug，
//       全部改用 evaluate(直接箭头函数)，且脚本不触发任何导航或 loadAll
const path = require('path');
const fs = require('fs');
const automator = require(path.join(__dirname, '..', 'node_modules', 'miniprogram-automator'));

const WS = process.env.AC_WS || 'ws://127.0.0.1:9434';
const OUT = path.join(__dirname, '_auto_shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name + (detail ? '  → ' + detail : '')); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  → ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let mp;
  try {
    mp = await automator.connect({ wsEndpoint: WS });
    console.log('[连接] 成功');
    const info = await mp.systemInfo();
    console.log('[环境] platform=' + info.platform + ' window=' + info.windowWidth + 'x' + info.windowHeight +
      ' fontSizeSetting=' + info.fontSizeSetting);

    // 确保首页存在。注意：disconnect() 会清空页面栈，故每个新会话都需重建。
    let state = await mp.evaluate(function () {
      var ps = getCurrentPages(); var p = ps[ps.length - 1];
      return { len: ps.length, route: p && p.route };
    });
    if (state.route !== 'pages/index/index') {
      console.log('[导航] 当前页=' + (state.route || '(空)') + '，重建首页...');
      await mp.evaluate(function () {
        wx.setStorageSync('jiashi_onboarding_v1', true);
        wx.reLaunch({ url: '/pages/index/index' });
      });
      await sleep(4000);
    }
    state = await mp.evaluate(function () {
      var ps = getCurrentPages(); var p = ps[ps.length - 1];
      return { len: ps.length, route: p && p.route, recent: p && p.data && (p.data.recent || []).length };
    });
    console.log('[页面] route=' + state.route + ' recent=' + state.recent);
    if (state.route !== 'pages/index/index') throw new Error('首页未就绪');

    // ---- A. 胶囊真实渲染 ----
    console.log('\n=== A. 日期胶囊（真实渲染）===');
    const a = await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      const d = p.data;
      return {
        chip: d.chipText, dateLine: d.dateLine, fest: d.festLabel, term: d.termLabel,
        lunar: d.lunarLabel, weather: d.weatherText, hasCity: d.hasCity, demo: d.demoMode,
        heroTitle: d.heroTitle,
      };
    });
    console.log('  胶囊:', JSON.stringify(a.chip));
    console.log('  日期:', JSON.stringify(a.dateLine), '| 节日:', JSON.stringify(a.fest), '| 节气:', JSON.stringify(a.term),
      '| 农历:', JSON.stringify(a.lunar), '| 天气:', JSON.stringify(a.weather));
    console.log('  称谓:', JSON.stringify(a.heroTitle), '| hasCity:', a.hasCity, '| demo:', a.demo);
    ok(!!a.dateLine && /月\d+日/.test(a.dateLine) && /周[一二三四五六日]/.test(a.dateLine),
      '日期行含"X月X日 周X"', a.dateLine);
    ok(!!a.chip && a.chip.indexOf(a.dateLine) === 0, '胶囊以日期开头', a.chip);
    ok(!/好，我$/.test(a.heroTitle || ''), '无"问候语，我"语法错误', a.heroTitle);
    await mp.screenshot({ path: path.join(OUT, 'a1-home-default.png') });

    // ---- B. 胶囊状态分支 ----
    console.log('\n=== B. 胶囊状态分支（setData 模拟）===');
    await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      p.setData({ festLabel: '', lunarLabel: '', termLabel: '大雪', weatherText: '多云 -2°', hasCity: true });
      p.renderChip();
    });
    await sleep(300);
    let b = await mp.evaluate(() => {
      const d = getCurrentPages().slice(-1)[0].data;
      return { chip: d.chipText, date: d.dateLine };
    });
    ok(b.chip === b.date + ' · 大雪', '节气优先于天气', b.chip);

    await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      p.setData({ termLabel: '' }); p.renderChip();
    });
    await sleep(300);
    b = await mp.evaluate(() => {
      const d = getCurrentPages().slice(-1)[0].data;
      return { chip: d.chipText, date: d.dateLine };
    });
    ok(b.chip === b.date + ' · 多云 -2°', '无节气时显示天气', b.chip);

    await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      p.setData({ hasCity: false, weatherText: '' }); p.renderChip();
    });
    await sleep(300);
    b = await mp.evaluate(() => {
      const d = getCurrentPages().slice(-1)[0].data;
      return { chip: d.chipText, date: d.dateLine };
    });
    ok(b.chip === b.date + ' · 设置城市', '无城市时显示设置入口', b.chip);
    await mp.screenshot({ path: path.join(OUT, 'a2-chip-states.png') });

    // ---- C. 列表相对日期前缀 ----
    console.log('\n=== C. 列表相对日期前缀（真实数据）===');
    const c = await mp.evaluate(() => {
      const d = getCurrentPages().slice(-1)[0].data;
      return (d.recent || []).map(t => ({ title: t.title, rel: t.relLabel, due: t.dueText, overdue: t.overdue }));
    });
    console.log('  最近事务:', c.length, '条');
    c.forEach(t => console.log('   -', (t.rel || '(无)').padEnd(10), '|', t.due, '|', t.title, t.overdue ? '[红]' : ''));
    ok(c.length > 0, '首页有最近事务');
    ok(c.some(t => /今天|明天|后天|天后|逾期|超时|昨天|前天|天前/.test(t.rel || '')), '至少一项带相对日期前缀');
    const over = c.filter(t => t.overdue);
    ok(over.length === 0 || over.every(t => /逾期|超时|长期未处理/.test(t.rel || '')), '红色项均带逾期/超时前缀',
      over.map(t => t.rel + ':' + t.title).slice(0, 3).join(', '));
    await mp.screenshot({ path: path.join(OUT, 'a3-list-prefix.png') });

    // ---- D. 长文案截断 ----
    console.log('\n=== D. 极端长文案（人工核对截断）===');
    await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      p.setData({ chipText: '12月10日 周四 · 农历冬月十一 · 多云 -2°', heroTitle: '下午好，王奶奶' });
    });
    await sleep(500);
    await mp.screenshot({ path: path.join(OUT, 'a4-long-chip.png') });
    ok(true, '极端长文案截图已保存（需人工查看单行省略）');

    console.log('\n=== 汇总 ===');
    console.log('PASS ' + pass + ' / FAIL ' + fail + ' | 截图目录: ' + OUT);
    console.log(fail ? 'ACCEPTANCE FAIL' : 'ACCEPTANCE PASS');
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    console.error('ACCEPTANCE ERROR:', e && e.stack || e);
    process.exitCode = 2;
  } finally {
    // 不调用 disconnect()：本工具版本下它会清空页面栈并导致后续会话异常。
    // 直接退出进程，WebSocket 会由工具端自然回收。
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
