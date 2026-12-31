'use strict';

/**
 * 消息解析与分类：复用小程序 utils/ai.js 的 parseText 与 utils/remind.js，
 * 保证「在聊天里发一句话」与「在小程序里输入」走同一套解析口径。
 */
const ai = require('../../utils/ai');
const remind = require('../../utils/remind');
const { toTimestamp, ymd } = require('./query');

const DUP_WINDOW = 7 * 24 * 3600 * 1000;
const DRAFT_TTL = 7 * 24 * 3600 * 1000;

const EXPIRE_HINT = /到期|过期|续保|有效期|证件|护照|保单|医保卡|身份证|户口本|合格证|保修/;
const LOCATION_HINT = /放|在.*(抽屉|柜子|书架|房间|包|盒子|玄关|书房|客厅|厨房|卧室)|位置/;
const TASK_HINT = /接|送|提醒|开会|缴费|体检|买|办|交|取|拿|打电话|复诊|上课|下班|回家|待办|完成|改期/;
// 信息类家藏信号（对应 home-store INFO_CATEGORIES）：命中则 homeViewType='info'，否则 item。
const INFO_HINT = /密码|口令|账号|卡号|卡券|合同|会员|证件号/;

function normalizeTitle(title) {
  return String(title || '').replace(/[\s，,。.、；;：:！!？?（）()【】\[\]"']/g, '').toLowerCase();
}

function classifyRecord(rawText, parsed, opts) {
  const text = String(rawText || '').trim();
  const o = opts || {};
  const clean = text.replace(/^(待办|家记|物品|信息)\s*[:：]\s*/, '');
  let target = '';
  if (/^待办\s*[:：]/.test(text)) target = 'tasks';
  else if (/^(家记|物品|信息)\s*[:：]/.test(text)) target = 'home_items';

  if (!target) {
    const hasHomeSignal = EXPIRE_HINT.test(clean) || (/^\d{4}-\d{1,2}-\d{1,2}/.test(clean) && !TASK_HINT.test(clean));
    const hasTaskSignal = !!parsed.dueAt || TASK_HINT.test(clean);
    if (hasHomeSignal && !/^(接|送|提醒|开会|缴费|体检)/.test(clean)) target = 'home_items';
    else if (hasTaskSignal) target = 'tasks';
    else if (LOCATION_HINT.test(clean)) target = 'home_items';
    else target = '';
  }

  return {
    target: target,
    needsClarify: !target || (typeof parsed.confidence === 'number' && parsed.confidence < 0.3 && !/^(待办|家记|物品|信息)\s*[:：]/.test(text))
  };
}

function extractExpireAt(text) {
  const m = String(text || '').match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/);
  if (!m) return '';
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return y + '-' + (mo < 10 ? '0' + mo : mo) + '-' + (d < 10 ? '0' + d : d);
}

function parseMessage(rawText, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const text = String(rawText || '').trim();
  const nowDate = now instanceof Date ? now : new Date(now);
  const parsed = ai.parseText(text, { now: nowDate, members: o.members || [] });
  const cls = classifyRecord(text, parsed, o);
  const clean = text.replace(/^(待办|家记|物品|信息)\s*[:：]\s*/, '');
  const title = parsed.title && parsed.title !== clean ? parsed.title : clean;
  const expireAt = /到期|过期|续保|有效期/.test(clean)
    ? (extractExpireAt(clean) || (parsed.dueAt ? ymd(parsed.dueAt) : ''))
    : '';
  const location = parsed.location || '';
  const category = EXPIRE_HINT.test(clean) ? '证件' : (LOCATION_HINT.test(clean) ? '物品' : '');

  const payload = Object.assign({}, parsed, {
    title: title,
    rawText: text,
    targetTable: cls.target,
    // 家藏草稿双模板标记：info → jiacang 信息表单，item → 物品表单（命名避开代办 draft.viewType）
    homeViewType: cls.target === 'home_items' && (/^信息\s*[:：]/.test(text) || INFO_HINT.test(clean)) ? 'info' : 'item',
    expireAt: expireAt,
    category: category,
    location: location,
    // 与小程序 columns 对齐的提醒草稿 JSON（档位 B 回填后由小程序写入 tasks）
    remindJson: cls.target === 'tasks' && parsed.dueAt
      ? remind.initRemindJsonForCreate({ title: title, dueAt: parsed.dueAt })
      : ''
  });

  return {
    parsed: parsed,
    target: cls.target,
    needsClarify: cls.needsClarify,
    payload: payload
  };
}

/** 近 7 天「家庭 ID + 归一化标题」查重。 */
function findDuplicate(mirrorTable, familyId, title, now) {
  const key = normalizeTitle(title);
  if (!key) return null;
  const rows = mirrorTable.find(function (r) {
    return String(r.family_id || '') === String(familyId) && !r.deleted;
  });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (normalizeTitle(r.title) !== key) continue;
    const ts = toTimestamp(r.updated_at) || toTimestamp(r.created_at);
    if (ts && now - ts <= DUP_WINDOW) return r;
  }
  return null;
}

function draftSummary(payload, target) {
  const lines = ['已记下：' + payload.title];
  if (target === 'tasks') {
    if (payload.dueText) lines.push('时间：' + payload.dueText);
    if (payload.assignee) lines.push('负责人：' + payload.assignee);
    if (payload.remindJson) lines.push('提醒：已按场景生成');
  } else {
    if (payload.expireAt) lines.push('到期：' + payload.expireAt);
    if (payload.location) lines.push('位置：' + payload.location);
    lines.push('将存入家藏');
  }
  return lines.join('\n');
}

module.exports = {
  parseMessage: parseMessage,
  classifyRecord: classifyRecord,
  findDuplicate: findDuplicate,
  draftSummary: draftSummary,
  normalizeTitle: normalizeTitle,
  extractExpireAt: extractExpireAt,
  DUP_WINDOW: DUP_WINDOW,
  DRAFT_TTL: DRAFT_TTL
};
