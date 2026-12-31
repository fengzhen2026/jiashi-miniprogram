// 家序 · 家庭起名与徽章共享内核专项测试（纯内存，不触网）
// 覆盖：19 枚独立白名单与 VS16、光标/代理对、20 码点、重名硬拦与排除自身、
//       一键后缀最小序号、色块兜底、setup-preset re-export 契约、云端白名单一致性。
// 运行：node _test_family_name_kit.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.error('FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

const K = require('./utils/family-name-kit');
const P = require('./utils/setup-preset');

ok('FNK-01 4 个一键模板与既有 v2.4 口径一致',
  JSON.stringify(K.TEMPLATES) === JSON.stringify(['我们的家', '①号小窝', '🌸 小家', '王小明の家']), K.TEMPLATES);
ok('FNK-02 7 常用 + 12 更多贴纸，合计 19 枚',
  K.STICKERS.length === 7 && K.STICKERS_MORE.length === 12 && K.ICON_ALLOWED.length === 19);
ok('FNK-03 ICON_ALLOWED 独立硬编码且与贴纸盘逐项一致',
  JSON.stringify(K.ICON_ALLOWED) === JSON.stringify(K.STICKERS.concat(K.STICKERS_MORE)), K.ICON_ALLOWED);
ok('FNK-04 需要 VS16 的默认 emoji 保存完整双码点（不丢 FE0F）',
  ['☀️', '❤️'].every((e) => e.indexOf('\uFE0F') !== -1 && e.length === 2) &&
  K.ICON_ALLOWED.indexOf('☀️') !== -1 && K.ICON_ALLOWED.indexOf('❤️') !== -1 &&
  K.ICON_ALLOWED.indexOf('☀') === -1 && K.ICON_ALLOWED.indexOf('❤') === -1);
ok('FNK-05 非法/超长徽章被白名单拒绝（含 12.0 emoji 与混写）',
  !K.ICON_ALLOWED.includes('🩺') && !K.ICON_ALLOWED.includes('🚪') &&
  !K.ICON_ALLOWED.includes('🏠x') && !K.iconOrDefault('🩺') && !K.iconOrDefault('🏠x'));

ok('FNK-06 normalizeName 合并连续空白（对齐云端 REGEXP_REPLACE 与 cloud-store.normalizeTitle）',
  K.normalizeName('  我们的   家  ') === '我们的 家' &&
  K.normalizeName('我们的\t 家') === '我们的 家' &&
  K.normalizeName('  ') === '');
ok('FNK-07 validateFamilyName 按码点 1–20，emoji 算 1',
  K.validateFamilyName('🌸'.repeat(20)).ok === true &&
  K.validateFamilyName('🌸'.repeat(21)).ok === false &&
  K.validateFamilyName('   ').ok === false, K.validateFamilyName('🌸'.repeat(21)));
ok('FNK-08 normalizeCursor 代理对中间向前对齐完整码点边界，VS16 双码点完整保留',
  K.normalizeCursor('🌸家', 1) === 0 && K.normalizeCursor('a🌸家', 2) === 1 &&
  K.normalizeCursor('a🌸家', 3) === 3 && K.normalizeCursor('☀️家', 2) === 2);

const tpl = K.applyTemplate('🌸 小家');
ok('FNK-09 applyTemplate 整串替换且光标落 UTF-16 末尾',
  tpl.ok && tpl.familyName === '🌸 小家' && tpl.cursor === '🌸 小家'.length, tpl);
const ins = K.insertSticker('我的家', '☀️', 2);
ok('FNK-10 insertSticker 光标处插入 VS16 双码点并返回 UTF-16 光标',
  ins.ok && ins.familyName === '我的☀️家' && ins.cursor === 2 + '☀️'.length, ins);
const over = K.insertSticker('👶'.repeat(20), '🏠', 0);
ok('FNK-11 超 20 码点拒绝且保留原值，不静默截断',
  !over.ok && over.familyName === '👶'.repeat(20) && /20/.test(over.error), over);
ok('FNK-12 恰 20 码点允许插入', K.insertSticker('👶'.repeat(19), '🏠', 19).ok === true);

ok('FNK-13 模板联动徽章：🌸 小家→🌸、①号小窝→①、其余不预设',
  K.iconForTemplate('🌸 小家') === '🌸' && K.iconForTemplate('①号小窝') === '①' &&
  K.iconForTemplate('我们的家') === '' && K.iconForTemplate('王小明の家') === '');
ok('FNK-14 iconOrDefault 合法原样返回，非法/空回退空串',
  K.iconOrDefault('🌸') === '🌸' && K.iconOrDefault('') === '' &&
  K.iconOrDefault(null) === '' && K.iconOrDefault('🩺') === '');
const badge = K.familyBadge('🩺', '我们的家');
ok('FNK-15 familyBadge 徽章非法时回退完整家庭名首字色块',
  badge.icon === '' && badge.char === '我' && badge.color === K.hashColor('我们的家'), badge);
ok('FNK-16 hashColor 取完整家庭名，同首字不同名不同色',
  K.hashColor('发票') !== K.hashColor('发夹') && K.hashColor('我们的家') === K.hashColor('我们的家'));

const list = [
  { id: 1, name: '我们的家' },
  { id: 2, name: '爸妈的小家' },
  { id: 3, name: '我们的家 · 2' },
];
ok('FNK-17 findDuplicateFamilyName 完全同名硬拦',
  K.findDuplicateFamilyName(list, '我们的家') !== null &&
  K.findDuplicateFamilyName(list, '爸妈的小家') !== null);
ok('FNK-18 findDuplicateFamilyName 归一化后同名同样硬拦（防多空格绕过）',
  K.findDuplicateFamilyName([{ id: 9, name: '我们的 家' }], '  我们的   家  ') !== null &&
  K.findDuplicateFamilyName(list, '  我们的   家  ') === null);
ok('FNK-19 findDuplicateFamilyName 排除自身（改名不改内容可放行）',
  K.findDuplicateFamilyName(list, '我们的家', 1) === null &&
  K.findDuplicateFamilyName(list, '我们的家 · 2', 1) !== null);
ok('FNK-20 相似名/同前缀不误拦',
  K.findDuplicateFamilyName(list, '我们的家呀') === null &&
  K.findDuplicateFamilyName(list, '我们的') === null);
ok('FNK-21 suggestUniqueName 自动生成不重复的最小序号',
  K.suggestUniqueName(list, '我们的家') === '我们的家 · 3', K.suggestUniqueName(list, '我们的家'));
ok('FNK-22 suggestUniqueName 无同名时原样返回（并归一化）',
  K.suggestUniqueName(list, '  小  窝  ') === '小 窝');
const longBase = '家'.repeat(19) + ' · 2';
const longList = [{ id: 1, name: longBase }];
const sug = K.suggestUniqueName(longList, longBase);
ok('FNK-23 suggestUniqueName 在 20 码点内收紧基数，不产生超长名',
  K.cpLen(sug) <= K.FAMILY_NAME_MAX && K.findDuplicateFamilyName(longList, sug) === null, sug);

const legacyExports = [
  'FAMILY_NAME_MAX', 'MEMBER_NAME_MAX', 'MAX_PRESET_ROWS', 'INVITE_CHARS',
  'TEMPLATES', 'STICKERS', 'STICKERS_MORE', 'CHIPS',
  'cpLen', 'hashColor', 'firstChar', 'normalizeCursor', 'applyTemplate', 'insertSticker',
  'normalizeInviteCode', 'isValidInviteCode', 'formatInviteCode', 'randomInvite',
  'makeRow', 'setRowName', 'removeRow', 'chipsState', 'parseInviteNames', 'collectNames', 'hasOverlongName',
];
ok('FNK-24 setup-preset re-export 保留全部 25 个既有导出名',
  legacyExports.every((k) => typeof P[k] !== 'undefined'), legacyExports.filter((k) => typeof P[k] === 'undefined'));
ok('FNK-25 setup-preset 与 kit 共享同一内核引用（同源不漂移）',
  P.TEMPLATES === K.TEMPLATES && P.STICKERS === K.STICKERS &&
  P.STICKERS_MORE === K.STICKERS_MORE && P.insertSticker === K.insertSticker &&
  P.hashColor === K.hashColor && P.normalizeCursor === K.normalizeCursor);
const row = P.makeRow('孩子', '朵朵');
ok('FNK-26 setup-preset 业务行为保持：色块/称呼/邀请码格式',
  row.badgeChar === '朵' && row.badgeColor === K.hashColor('朵朵') &&
  P.formatInviteCode('ABC234') === 'ABC-234' &&
  JSON.stringify(P.collectNames([row], '爸爸,妈妈', '我')) === JSON.stringify(['朵朵', '爸爸', '妈妈']));

const sql = fs.readFileSync(path.join(__dirname, 'scripts', 'migrate_family_icon.sql'), 'utf8');
ok('FNK-27 云端 SQL 白名单与前端 19 枚逐项一致（含 VS16）',
  K.ICON_ALLOWED.every((icon) => sql.includes("'" + icon + "'")));

console.log('\n=== FNK 合计 ' + pass + ' PASS / ' + fail + ' FAIL ===');
if (fail) process.exit(1);
