'use strict';

/**
 * 出站脱敏策略 B：显示具体标题，过滤机构名、手机号、身份证号、门牌号。
 * 与小程序 utils/subscribe.js 的 sanitizeTitle 口径保持一致。
 */

const ORG_SUFFIX = '(?:小学|中学|幼儿园|大学|医院|诊所|银行|营业厅|派出所|街道办|有限公司|保险公司|税务局|政务中心)';

function sanitizeTitle(title) {
  let s = String(title || '');
  s = s.replace(/1[3-9]\d{9}/g, '[已隐藏]');
  s = s.replace(/\d{17}[\dXx]/g, '[已隐藏]');
  // 机构名：仅过滤「修饰词 + 机构后缀」整体，用捕获组保留前面的动作词
  s = s.replace(new RegExp('([去到给和跟带接送买办取看陪])?([\\u4e00-\\u9fa5]{2,9})' + ORG_SUFFIX, 'g'), '$1[已隐藏]');
  // 门牌：楼栋 / 单元 / 室 / 号，保留「玄关抽屉」等位置粒度
  s = s.replace(/\d+\s*号楼?\s*\d*\s*单元?\s*\d*\s*室?/g, '[门牌已隐藏]');
  s = s.replace(/\d+\s*号(?:楼|院|栋)/g, '[门牌已隐藏]');
  return s.trim();
}

function sanitizeLocation(location) {
  let s = String(location || '');
  // 位置字段只显示到「玄关抽屉 / 书房柜子」粒度，具体门牌裁掉
  s = s.replace(/(?:[一二三四五六七八九十\d]+号楼?)?\d+\s*单元\s*\d+\s*室?/g, '');
  s = s.replace(/\d+\s*号(?:楼|院|栋)?\s*\d*\s*室?/g, '');
  s = s.replace(/[（(][^）)]*\d+[^）)]*[）)]/g, '');
  s = s.replace(/\s+/g, ' ').replace(/[，,、\s]+$/, '').trim();
  return s || '未标注位置';
}

function sanitizeNote(note) {
  let s = String(note || '');
  s = s.replace(/1[3-9]\d{9}/g, '[已隐藏]');
  s = s.replace(/\d{17}[\dXx]/g, '[已隐藏]');
  return s.trim();
}

module.exports = {
  sanitizeTitle: sanitizeTitle,
  sanitizeLocation: sanitizeLocation,
  sanitizeNote: sanitizeNote
};
