// 密码本地保管「信任感」P0 定向测试（T1-T8）
// 验证：去向说明文案落地、列表徽标（仅本机/已共享）、保存回执 toast 说清去向
const fs = require('fs');
const path = require('path');
const mem = {};
let lastToast = '';
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
  showModal: () => {},
  showToast: (o) => { lastToast = (o && o.title) || ''; },
};

let pageDef = null;
global.Page = (def) => { pageDef = def; };
require('./pages/jiacang/jiacang.js');
const home = require('./utils/home-store');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

function newPage() {
  const p = Object.create(pageDef);
  p.data = JSON.parse(JSON.stringify(pageDef.data));
  p.setData = function (patch) {
    Object.keys(patch).forEach((k) => {
      const v = patch[k];
      if (k.indexOf('.') < 0) { p.data[k] = v; return; }
      const seg = k.split('.'); let cur = p.data;
      for (let i = 0; i < seg.length - 1; i++) { cur = cur[seg[i]] = cur[seg[i]] || {}; }
      cur[seg[seg.length - 1]] = v;
    });
  };
  p.load = function () {};
  p._refreshSimilar = function () {};
  return p;
}

// ---------- T1-T3 录入页去向说明（wxml 常驻文案 + 状态切换） ----------
const wxml = fs.readFileSync(path.join(__dirname, 'pages/jiacang/jiacang.wxml'), 'utf8');
ok(wxml.indexOf('默认仅保存在这台手机，云端不保留内容值') >= 0 && wxml.indexOf('已开启共享：内容值将保存到云端') >= 0,
  'T1 录入页敏感记录有「默认仅本机 / 已开启共享」双态去向说明');
ok(/secret-state\s+\{\{\s*secretShared \? 'secret-state-shared'/.test(wxml.replace(/\s+/g, ' ')),
  'T2 去向说明随勾选状态切换显著样式');
const p0 = newPage();
p0.applyCategory('账号');
ok(p0.data.isSensitiveCat === true && p0.data.secretShared === false,
  'T3 选「账号」分类即进入本机保护态且默认不共享', { s: p0.data.isSensitiveCat, sh: p0.data.secretShared });

// ---------- T4-T6 列表值去向徽标 ----------
home.setSecretValue(101, 'wifi-pass-888');
home.setSecretValue(102, 'lock-9988');
const p = newPage();
const origStore = home.createStore;
home.createStore = () => ({ search: (kw, list) => ({ data: list }) });
p.data.all = [
  { id: 101, title: '家里 WiFi', type: 'info', value: '', category: '账号', location: '', space: '客厅', visibility: 'only_me' },
  { id: 102, title: '门锁口令', type: 'info', value: 'lock-9988', category: '账号', location: '', space: '玄关', visibility: 'core_family' },
  { id: 103, title: '车险保单', type: 'info', value: 'P-2026-778', category: '票据', location: '', space: '书房', visibility: 'core_family' },
];
p.applyView();
const v = p.data.items;
ok(v[0].secretLocalOnly === true && v[0].secretSharedCloud === false && v[0].valueMissing === false && v[0].displayValue === '••••••',
  'T4 云端无值+本机有密文 → 标「仅本机」且默认仍脱敏', v[0] && { l: v[0].secretLocalOnly, s: v[0].secretSharedCloud, d: v[0].displayValue });
ok(v[1].secretSharedCloud === true && v[1].secretLocalOnly === false,
  'T5 敏感记录云端有值 → 标「已共享」');
ok(v[2].secretSharedCloud === false && v[2].secretLocalOnly === false && v[2].valueMissing === false,
  'T6 非敏感信息上云不误标「已共享」', { s: v[2].secretSharedCloud, l: v[2].secretLocalOnly });
ok(wxml.indexOf('secretLocalOnly') >= 0 && wxml.indexOf('secretSharedCloud') >= 0,
  'T6b 列表已接线两枚去向徽标');
home.createStore = origStore;

// ---------- T7-T8 保存回执 toast 说清去向 ----------
const p2 = newPage();
lastToast = '';
p2._afterSave({ data: null, error: null }, { type: 'info', title: '宽带账号', category: '账号', value: '13800000000', secretLocal: true, visibility: 'core_family' });
ok(lastToast === '已记下，仅存本机', 'T7 敏感值存本机的回执文案', lastToast);
lastToast = '';
p2._afterSave({ data: null, error: null }, { type: 'info', title: '宽带账号', category: '账号', value: '13800000000', secretLocal: false, visibility: 'core_family' });
ok(lastToast === '已记下，已共享给家人', 'T8 显式共享的回执文案', lastToast);
lastToast = '';
p2._afterSave({ data: null, error: null }, { type: 'item', title: '剪刀', category: '工具', value: '', visibility: 'only_me' });
ok(lastToast === '已记下（仅自己可见）', 'T8b 普通物品回执文案不被改写', lastToast);

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
