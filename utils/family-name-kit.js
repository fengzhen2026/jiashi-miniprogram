// 家序 · 家庭起名与徽章共享内核（唯一真理源）
// 供建家页、家庭页改名弹层、全端徽章渲染与单元测试共用；无 wx / 云端依赖。
// 口径与 scripts/migrate_family_icon.sql 严格一致：
//   家庭名 1–20 码点、BTRIM + 合并连续空白；徽章 19 枚独立硬编码白名单（含 VS16）。
const FAMILY_NAME_MAX = 20;

// 模板整体替换；emoji 均带 VS16(U+FE0F) 双码点，保证小 chip 彩色渲染
const TEMPLATES = ['我们的家', '①号小窝', '🌸 小家', '王小明の家'];
// 默认 7 枚横滑 + 更多 12 枚
const STICKERS = ['🏠', '🌸', '☀️', '🐾', '①', '②', '③'];
const STICKERS_MORE = ['❤️', '🎉', '🐶', '🐱', '🌙', '⭐', '🍀', '🎀', '📚', '🚗', '🍼', '🎈'];
// 独立硬编码白名单（19 枚完整字符串，含 VS16），严禁由被校验对象自身派生
const ICON_ALLOWED = [
  '🏠', '🌸', '☀️', '🐾', '①', '②', '③',
  '❤️', '🎉', '🐶', '🐱', '🌙', '⭐', '🍀', '🎀', '📚', '🚗', '🍼', '🎈',
];
const PALETTE = ['#5b7ce8', '#0f9d58', '#d97706', '#7c5cd6', '#e06c9f', '#0e9aa7', '#c2410c', '#2563eb'];

function cpLen(s) { return Array.from(String(s || '')).length; }

// 与云端 REGEXP_REPLACE(BTRIM(COALESCE(name, '')), '\s+', ' ', 'g') 同口径
function normalizeName(s) {
  return String(s == null ? '' : s).trim().replace(/\s+/g, ' ');
}

function hashColor(s) {
  const str = String(s || '');
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 997;
  return PALETTE[h % PALETTE.length];
}

function firstChar(s) { return Array.from(String(s || '').trim())[0] || '？'; }

// wx input 的 cursor/selectionStart 为 UTF-16 码元偏移；若落在代理对中间，向前对齐到码点边界
function normalizeCursor(value, cursor) {
  const s = String(value || '');
  const raw = Number(cursor);
  let p = Math.max(0, Math.min(s.length, isFinite(raw) ? Math.floor(raw) : s.length));
  if (p > 0 && p < s.length) {
    const hi = s.charCodeAt(p - 1);
    const lo = s.charCodeAt(p);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) p -= 1;
  }
  return p;
}

function validateFamilyName(name) {
  const n = normalizeName(name);
  if (!n) return { ok: false, name: n, error: '家庭名需为 1–20 个字' };
  if (cpLen(n) > FAMILY_NAME_MAX) return { ok: false, name: n, error: '家庭名需为 1–20 个字' };
  return { ok: true, name: n, error: '' };
}

function applyTemplate(tpl) {
  const v = String(tpl || '');
  if (cpLen(v) > FAMILY_NAME_MAX) {
    return { ok: false, familyName: v, cursor: 0, error: '家庭名需为 1–20 个字' };
  }
  return { ok: true, familyName: v, cursor: v.length, error: '' };
}

function insertSticker(name, sticker, cursor) {
  const s = String(name || '');
  const add = String(sticker || '');
  const pos = normalizeCursor(s, cursor);
  const next = s.slice(0, pos) + add + s.slice(pos);
  if (cpLen(next) > FAMILY_NAME_MAX) {
    return { ok: false, familyName: s, cursor: pos, error: '家庭名称最多 20 个字符，请先删减后再加装饰' };
  }
  return { ok: true, familyName: next, cursor: pos + add.length, error: '' };
}

// 模板联动徽章：仅在模板自带枚举徽章时预选，其余模板不改当前徽章
const TEMPLATE_ICONS = { '🌸 小家': '🌸', '①号小窝': '①' };
function iconForTemplate(tpl) { return TEMPLATE_ICONS[String(tpl || '')] || ''; }

// 徽章兜底：非法/空值一律回 ''，由调用方用 hashColor(完整家庭名) + firstChar 渲染首字色块
function iconOrDefault(icon) {
  const v = String(icon == null ? '' : icon);
  return ICON_ALLOWED.indexOf(v) !== -1 ? v : '';
}

function familyBadge(icon, name) {
  const valid = iconOrDefault(icon);
  const n = String(name || '');
  return { icon: valid, char: firstChar(n), color: hashColor(n) };
}

function _entryId(item) {
  if (item == null) return undefined;
  if (typeof item === 'string') return undefined;
  return item.id != null ? item.id : item.familyId;
}

function _entryName(item) {
  if (item == null) return '';
  if (typeof item === 'string') return item;
  return item.name != null ? item.name : (item.familyName != null ? item.familyName : '');
}

// 本人家庭内完全同名硬拦（归一化口径），改名时以 excludeFamilyId 排除自身
function findDuplicateFamilyName(list, name, excludeFamilyId) {
  const target = normalizeName(name);
  if (!target) return null;
  const ex = excludeFamilyId == null ? null : String(excludeFamilyId);
  const items = Array.isArray(list) ? list : [];
  for (let i = 0; i < items.length; i++) {
    const id = _entryId(items[i]);
    if (ex !== null && id != null && String(id) === ex) continue;
    if (normalizeName(_entryName(items[i])) === target) return items[i];
  }
  return null;
}

// 一键后缀「 · 2」，自动生成至不重复的最小序号；超 20 码点时显式收紧基数，不静默截断用户输入
function suggestUniqueName(list, name, excludeFamilyId) {
  const base = normalizeName(name);
  if (!base) return '';
  if (!findDuplicateFamilyName(list, base, excludeFamilyId)) return base;
  for (let n = 2; n < 10000; n++) {
    const suffix = ' · ' + n;
    const root = cpLen(base) + cpLen(suffix) <= FAMILY_NAME_MAX
      ? base
      : Array.from(base).slice(0, Math.max(0, FAMILY_NAME_MAX - cpLen(suffix))).join('').trim();
    const cand = root + suffix;
    if (!findDuplicateFamilyName(list, cand, excludeFamilyId)) return cand;
  }
  return base;
}

module.exports = {
  FAMILY_NAME_MAX: FAMILY_NAME_MAX,
  TEMPLATES: TEMPLATES,
  STICKERS: STICKERS,
  STICKERS_MORE: STICKERS_MORE,
  ICON_ALLOWED: ICON_ALLOWED,
  TEMPLATE_ICONS: TEMPLATE_ICONS,
  PALETTE: PALETTE,
  cpLen: cpLen,
  normalizeName: normalizeName,
  hashColor: hashColor,
  firstChar: firstChar,
  normalizeCursor: normalizeCursor,
  validateFamilyName: validateFamilyName,
  applyTemplate: applyTemplate,
  insertSticker: insertSticker,
  iconForTemplate: iconForTemplate,
  iconOrDefault: iconOrDefault,
  familyBadge: familyBadge,
  findDuplicateFamilyName: findDuplicateFamilyName,
  suggestUniqueName: suggestUniqueName,
};
