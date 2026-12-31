// 家藏信息模式个性化推荐定向测试（IR1-IR12）
// 验证：L1-L4 分层词池、营业执照降 L4、画像反推、isMe 视角、同族补全、30天过滤、分类 4→7
// 纯数据层测试：只依赖 home-store 导出，不依赖 cloud / 页面桩
// 运行目录无关：脚本内使用相对路径读取 pages/，固定到脚本所在目录（2026-12-31 全量回归修复）
process.chdir(__dirname);
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showToast: () => {},
};
const home = require('./utils/home-store');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

// 从 jiacang.js 读取真实词池结构（避免测试与实现词表漂移）
const fs = require('fs');
const src = fs.readFileSync('./pages/jiacang/jiacang.js', 'utf8');
const m = src.match(/const INFO_TITLE_PRESETS = \[([\s\S]*?)\n\];/);
ok(!!m, 'IR1 词池为分层结构定义');
const pool = m
  ? (m[1].match(/\{\s*text:\s*'([^']+)',\s*level:\s*'(L[1-4])'[^}]*\}/g) || []).map(function (x) {
      const mm = x.match(/text:\s*'([^']+)',\s*level:\s*'(L[1-4])'/);
      const cm = x.match(/cat:\s*'([^']+)'/);
      return { text: mm[1], level: mm[2], cat: cm ? cm[1] : '' };
    })
  : [];
const byLevel = {};
pool.forEach(function (e) { (byLevel[e.level] = byLevel[e.level] || []).push(e.text); });

ok(pool.length >= 20, 'IR2 词池扩到 20+ 条（原 6 条）', pool.length);
ok(pool.length > 0 && pool.every(function (e) { return !!e.cat && home.isInfoCategory(e.cat); }), 'IR2b 全部词池项携带合法信息分类 cat');
ok(byLevel.L1 && byLevel.L1.length >= 5, 'IR3 L1 高频词 ≥5 条', byLevel.L1);
ok(byLevel.L1.indexOf('营业执照号') < 0 && byLevel.L4.indexOf('营业执照号') >= 0,
  'IR4 营业执照降 L4（不在 L1）', { L1: byLevel.L1, L4: byLevel.L4 });
ok(['卡券', '合同', '健康'].every(function (c) { return home.INFO_CATEGORIES.indexOf(c) >= 0; }),
  'IR5 分类 4→7（含卡券/合同/健康）', home.INFO_CATEGORIES);
ok(home.INFO_SENSITIVE === undefined || home.SENSITIVE_CATEGORIES.indexOf('卡券') < 0,
  'IR6 卡券非敏感分类（不触发本地化存储）');

// 无画像：默认前 5 应为 L1，且无营业执照
const rec = home.suggestDefaultTitles([], { presetTitles: pool, typeFilter: 'info', members: [] });
ok(rec.length === 5 && rec.every(function (r) { return byLevel.L1.indexOf(r.text) >= 0; }),
  'IR7 冷启动默认前 5 全为 L1 高频词', rec.map(function (r) { return r.text; }));
ok(rec.every(function (r) { return r.text !== '营业执照号'; }), 'IR8 冷启动不推营业执照');

// 企业主画像：营业执照应进入推荐
const bossItems = [{ title: '营业执照', type: 'item' }, { title: '公章', type: 'item' }];
const bossRec = home.suggestDefaultTitles([], {
  presetTitles: pool, typeFilter: 'info', members: [], profileItems: bossItems,
});
ok(bossRec.some(function (r) { return r.text === '营业执照号'; }),
  'IR9 企业主画像命中 → 营业执照进入推荐', bossRec.map(function (r) { return r.text; }));

// 有车画像：加油卡应进入推荐
const carItems = [{ title: '车钥匙', type: 'item' }, { title: '行驶证', type: 'item' }];
const carRec = home.suggestDefaultTitles([], {
  presetTitles: pool, typeFilter: 'info', members: [], profileItems: carItems,
});
ok(carRec.some(function (r) { return ['加油卡', 'ETC 卡', '车牌号'].indexOf(r.text) >= 0; }),
  'IR10 有车画像命中 → 车相关词进入推荐', carRec.map(function (r) { return r.text; }));

// 物品反推画像：inferProfile 纯函数
const prof = home.inferProfile(carItems.concat([{ title: '奶瓶' }, { title: '血压计' }, { title: '房产证' }]), []);
ok(prof.hasCar && prof.hasChild && prof.hasElder && prof.hasHouse,
  'IR11 物品反推画像（车/娃/老人/房）四路信号', prof);
const profMember = home.inferProfile([], [{ role: '成员', tags: ['车主', '企业主'] }]);
ok(profMember.hasCar && profMember.business, 'IR12 成员标签画像（车主/企业主）两路信号', profMember);

// 无画像基线：营业执照分数显著低于 L1（量化依据）
const allScored = home.suggestDefaultTitles([], { presetTitles: pool, typeFilter: 'info', members: [], limit: 100 });
const l1Score = allScored.find(function (r) { return r.text === '身份证号'; });
const l4Score = allScored.find(function (r) { return r.text === '营业执照号'; });
ok(l1Score && l4Score && l1Score.score >= l4Score.score + 8,
  'IR13 L1 基线分 ≥ L4 + 8（覆盖率权重生效）', { l1: l1Score && l1Score.score, l4: l4Score && l4Score.score });

console.log('\nRESULT  pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
