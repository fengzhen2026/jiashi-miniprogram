// 建家表单 v2.4 纯函数模块：家庭名模板/贴纸光标插入、称呼 chips 行与邀请码格式化。
// 无 wx / 云端依赖，供 setup.js 与单元测试共用。
const FAMILY_NAME_MAX = 20;
const MEMBER_NAME_MAX = 12;
const MAX_PRESET_ROWS = 10;
const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// 模板整体替换；emoji 均带 VS16(U+FE0F) 双码点，保证小 chip 彩色渲染
const TEMPLATES = ['我们的家', '①号小窝', '🌸 小家', '王小明の家'];
// 默认 7 枚横滑，另有「更多 ›」面板
const STICKERS = ['🏠', '🌸', '☀️', '🐾', '①', '②', '③'];
const STICKERS_MORE = ['❤️', '🎉', '🐶', '🐱', '🌙', '⭐', '🍀', '🎀', '📚', '🚗', '🍼', '🎈'];
// 4 + 4 两行：日常高频（配偶/孩子/爸爸/妈妈）+ 祖辈成对（爷爷/奶奶/姥姥/姥爷）
const CHIPS = ['配偶', '孩子', '爸爸', '妈妈', '爷爷', '奶奶', '姥姥', '姥爷'];
const PALETTE = ['#5b7ce8', '#0f9d58', '#d97706', '#7c5cd6', '#e06c9f', '#0e9aa7', '#c2410c', '#2563eb'];

function cpLen(s) { return Array.from(String(s || '')).length; }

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

function applyTemplate(tpl) {
  const v = String(tpl || '');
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

function normalizeInviteCode(code) {
  return String(code || '').trim().replace(/[-\s]/g, '').toUpperCase();
}

function isValidInviteCode(code) {
  const c = normalizeInviteCode(code);
  return /^[A-Z0-9]{6}$/.test(c) || /^[A-Z0-9]{8}$/.test(c);
}

// 6 位码展示为 3+3，复制仍写纯码；存量 8 位码原样显示
function formatInviteCode(code) {
  const c = normalizeInviteCode(code);
  return c.length === 6 ? c.slice(0, 3) + '-' + c.slice(3, 6) : c;
}

function randomInvite() {
  let out = '';
  for (let i = 0; i < 6; i++) out += INVITE_CHARS.charAt(Math.floor(Math.random() * INVITE_CHARS.length));
  return out;
}

let rowSeq = 0;
function makeRow(type, name) {
  const label = String(type || '孩子');
  const finalName = String(name || '');
  rowSeq += 1;
  return {
    id: 'r' + rowSeq,
    type: label,
    name: finalName,
    badgeChar: firstChar(finalName || label),
    badgeColor: hashColor(finalName || label),
  };
}

function setRowName(rows, id, name) {
  return (rows || []).map(function (r) {
    if (String(r.id) !== String(id)) return r;
    const n = String(name || '');
    return Object.assign({}, r, { name: n, badgeChar: firstChar(n || r.type), badgeColor: hashColor(n || r.type) });
  });
}

function removeRow(rows, id) {
  return (rows || []).filter(function (r) { return String(r.id) !== String(id); });
}

function chipsState(rows) {
  return CHIPS.map(function (label) {
    return {
      label: label,
      char: label.charAt(0),
      on: (rows || []).some(function (r) { return r.type === label; }),
      color: hashColor(label),
    };
  });
}

// 按最终称呼去重、排除本人、软上限 10；拒绝超过 12 码点的称呼
function parseInviteNames(text, selfName, limit) {
  const self = String(selfName || '').trim();
  const cap = limit || MAX_PRESET_ROWS;
  const out = [];
  String(text || '').split(/[，,、;；\s]+/).forEach(function (part) {
    const n = String(part || '').trim();
    if (!n || n === self || cpLen(n) > MEMBER_NAME_MAX || out.indexOf(n) !== -1) return;
    if (out.length < cap) out.push(n);
  });
  return out;
}

// 前置校验：chips 行或自由输入存在超过 12 码点的称呼（避免静默过滤）
function hasOverlongName(rows, freeText) {
  const rowBad = (rows || []).some(function (r) {
    return r && r.name && cpLen(String(r.name).trim()) > MEMBER_NAME_MAX;
  });
  const textBad = String(freeText || '').split(/[，,、;；\s]+/).some(function (part) {
    return cpLen(String(part || '').trim()) > MEMBER_NAME_MAX;
  });
  return rowBad || textBad;
}

// 合并可编辑 chips 行与自由输入，产出最终待创建占位名列表
function collectNames(rows, freeText, selfName) {
  const self = String(selfName || '').trim();
  const out = [];
  (rows || []).forEach(function (r) {
    const n = String((r && r.name) || '').trim();
    if (!n || n === self || cpLen(n) > MEMBER_NAME_MAX || out.indexOf(n) !== -1) return;
    if (out.length < MAX_PRESET_ROWS) out.push(n);
  });
  parseInviteNames(freeText, self, MAX_PRESET_ROWS).forEach(function (n) {
    if (out.indexOf(n) === -1 && out.length < MAX_PRESET_ROWS) out.push(n);
  });
  return out;
}

module.exports = {
  FAMILY_NAME_MAX: FAMILY_NAME_MAX,
  MEMBER_NAME_MAX: MEMBER_NAME_MAX,
  MAX_PRESET_ROWS: MAX_PRESET_ROWS,
  TEMPLATES: TEMPLATES,
  STICKERS: STICKERS,
  STICKERS_MORE: STICKERS_MORE,
  CHIPS: CHIPS,
  cpLen: cpLen,
  hashColor: hashColor,
  firstChar: firstChar,
  normalizeCursor: normalizeCursor,
  applyTemplate: applyTemplate,
  insertSticker: insertSticker,
  normalizeInviteCode: normalizeInviteCode,
  isValidInviteCode: isValidInviteCode,
  formatInviteCode: formatInviteCode,
  randomInvite: randomInvite,
  makeRow: makeRow,
  setRowName: setRowName,
  removeRow: removeRow,
  chipsState: chipsState,
  parseInviteNames: parseInviteNames,
  collectNames: collectNames,
  hasOverlongName: hasOverlongName,
};
