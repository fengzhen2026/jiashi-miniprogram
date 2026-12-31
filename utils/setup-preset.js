// 建家表单 v2.4 纯函数模块：re-export family-name-kit 家庭名内核 + 称呼 chips / 邀请码工具。
// 保留全部既有导出名，既有专项测试零改动；无 wx / 云端依赖，供 setup.js、family.js 与单元测试共用。
const kit = require('./family-name-kit');

const MEMBER_NAME_MAX = 12;
const MAX_PRESET_ROWS = 10;
const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// 4 + 4 两行：日常高频（配偶/孩子/爸爸/妈妈）+ 祖辈成对（爷爷/奶奶/姥姥/姥爷）
const CHIPS = ['配偶', '孩子', '爸爸', '妈妈', '爷爷', '奶奶', '姥姥', '姥爷'];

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
    badgeChar: kit.firstChar(finalName || label),
    badgeColor: kit.hashColor(finalName || label),
  };
}

function setRowName(rows, id, name) {
  return (rows || []).map(function (r) {
    if (String(r.id) !== String(id)) return r;
    const n = String(name || '');
    return Object.assign({}, r, { name: n, badgeChar: kit.firstChar(n || r.type), badgeColor: kit.hashColor(n || r.type) });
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
      color: kit.hashColor(label),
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
    if (!n || n === self || kit.cpLen(n) > MEMBER_NAME_MAX || out.indexOf(n) !== -1) return;
    if (out.length < cap) out.push(n);
  });
  return out;
}

// 前置校验：chips 行或自由输入存在超过 12 码点的称呼（避免静默过滤）
function hasOverlongName(rows, freeText) {
  const rowBad = (rows || []).some(function (r) {
    return r && r.name && kit.cpLen(String(r.name).trim()) > MEMBER_NAME_MAX;
  });
  const textBad = String(freeText || '').split(/[，,、;；\s]+/).some(function (part) {
    return kit.cpLen(String(part || '').trim()) > MEMBER_NAME_MAX;
  });
  return rowBad || textBad;
}

// 合并可编辑 chips 行与自由输入，产出最终待创建占位名列表
function collectNames(rows, freeText, selfName) {
  const self = String(selfName || '').trim();
  const out = [];
  (rows || []).forEach(function (r) {
    const n = String((r && r.name) || '').trim();
    if (!n || n === self || kit.cpLen(n) > MEMBER_NAME_MAX || out.indexOf(n) !== -1) return;
    if (out.length < MAX_PRESET_ROWS) out.push(n);
  });
  parseInviteNames(freeText, self, MAX_PRESET_ROWS).forEach(function (n) {
    if (out.indexOf(n) === -1 && out.length < MAX_PRESET_ROWS) out.push(n);
  });
  return out;
}

module.exports = Object.assign({}, kit, {
  FAMILY_NAME_MAX: kit.FAMILY_NAME_MAX,
  MEMBER_NAME_MAX: MEMBER_NAME_MAX,
  MAX_PRESET_ROWS: MAX_PRESET_ROWS,
  INVITE_CHARS: INVITE_CHARS,
  TEMPLATES: kit.TEMPLATES,
  STICKERS: kit.STICKERS,
  STICKERS_MORE: kit.STICKERS_MORE,
  CHIPS: CHIPS,
  cpLen: kit.cpLen,
  hashColor: kit.hashColor,
  firstChar: kit.firstChar,
  normalizeCursor: kit.normalizeCursor,
  applyTemplate: kit.applyTemplate,
  insertSticker: kit.insertSticker,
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
});
