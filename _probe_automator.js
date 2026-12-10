// automator 连通性探针：拉起开发者工具 → 打开首页 → 读取胶囊文案 → 截图
const path = require('path');
const fs = require('fs');
const automator = require(path.join(__dirname, '..', 'node_modules', 'miniprogram-automator'));

const CLI = 'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat';
const PROJECT = __dirname;
const OUT = path.join(__dirname, '_auto_shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);

(async () => {
  let miniProgram;
  try {
    console.log('[1] 启动开发者工具...');
    miniProgram = await automator.launch({
      cliPath: CLI,
      projectPath: PROJECT,
      port: 9430,
      trustProject: true,
      timeout: 120000,
    });
    console.log('[2] 工具已连接');

    console.log('[3] 获取当前页面...');
    const pages = await miniProgram.pageStack();
    console.log('    页面栈:', pages.map(p => p.path).join(' > ') || '(空)');

    let page = pages.find(p => p.path.indexOf('pages/index/index') >= 0);
    if (!page) {
      await miniProgram.reLaunch('/pages/index/index');
      await new Promise(r => setTimeout(r, 2500));
      page = (await miniProgram.pageStack()).find(p => p.path.indexOf('pages/index/index') >= 0);
    }
    if (!page) throw new Error('首页未找到');
    console.log('[4] 首页已打开');

    console.log('[5] 读取系统信息...');
    const info = await miniProgram.systemInfo();
    console.log('    平台:', info.platform, '| 窗口:', info.windowWidth + 'x' + info.windowHeight, '| 字体档:', info.fontSizeSetting || info.fontSize);

    console.log('[6] 读取首页数据...');
    const data = await page.data();
    console.log('    chipText:', JSON.stringify(data.chipText));
    console.log('    dateLine:', JSON.stringify(data.dateLine), '| termLabel:', JSON.stringify(data.termLabel), '| weatherText:', JSON.stringify(data.weatherText));

    console.log('[7] 截图...');
    const shot = path.join(OUT, 'probe-home.png');
    await miniProgram.screenshot({ path: shot });
    console.log('    已保存:', shot, fs.existsSync(shot) ? (fs.statSync(shot).size + ' bytes') : '(文件未生成)');

    console.log('PROBE OK');
  } catch (e) {
    console.error('PROBE FAIL:', e && e.stack || e);
    process.exitCode = 1;
  } finally {
    // launch 启动的工具由脚本接管，关闭以免残留进程
    if (miniProgram && miniProgram.close) {
      try { await miniProgram.close(); } catch (_) {}
    }
  }
})();
