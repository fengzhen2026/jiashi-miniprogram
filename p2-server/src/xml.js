'use strict';

/**
 * 极简 XML 字段解析与 CDATA 清理（微信消息回调格式固定、无嵌套属性）。
 */
function unescapeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseXml(xml) {
  const out = {};
  const re = /<([A-Za-z0-9_:-]+)>([^<]*|<!\[CDATA\[[\s\S]*?\]\]>)<\/\1>/g;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) {
    out[m[1]] = unescapeXml(m[2]);
  }
  return out;
}

module.exports = { parseXml: parseXml, unescapeXml: unescapeXml };
