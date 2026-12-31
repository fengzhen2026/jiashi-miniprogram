/**
 * utils/gift-tip.js — 家庭档案 · 压岁钱首页提示条判定（纯函数 + 本机状态读写）
 *
 * 三个农历窗口（各窗口每年最多出 1 次，全年 ≤ 3 次）：
 *   小年：腊月廿三 ~ 腊月廿八（key = 农历年-xiaonian）
 *   春节：除夕 ~ 正月初五（key = 春节所在农历年-chunjie）
 *   元宵：正月十三 ~ 正月十六（key = 农历年-yuanxiao）
 * 状态存本机（只含年份、是否关闭、已出过的节点），演示模式用独立键且永不出条。
 * 优先级：逾期/到期 banner > 压岁钱提示条 > 配额 banner；让位时不记 shown（之后进入窗口仍可出）。
 */
'use strict';

const lunar = require('./lunar');

const KEY_LIVE = 'jiashi_gift_tip_state_v1';
const KEY_DEMO = 'demo_gift_tip_state_v1';
const MODE_KEY = 'jiashi_mode_v1';

// 收集页轮播卡借位频控（独立于提示条状态，互不挤占窗口次数）：key = 农历年-promo，每年 1 次
const PROMO_KEY_LIVE = 'jiashi_gift_promo_v1';
const PROMO_KEY_DEMO = 'demo_gift_promo_v1';
const PROMO_TITLE = '压岁钱记一笔';
const PROMO_EYEBROW = '春节收了压岁钱？';
const PROMO_SAMPLE = '记一笔压岁钱，姑姑给了 1000';
const PROMO_SUB = '直达礼薄 · 金额只存这台手机';

const TIP_TITLE = '压岁钱记一笔？';
const TIP_SUB = '收了多少、谁给的，记下来；金额只存在这台手机';

function isDemoMode() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return false;
    return wx.getStorageSync(MODE_KEY) === 'demo';
  } catch (e) { return false; }
}
function stateKey(demo) { return (demo === undefined ? isDemoMode() : !!demo) ? KEY_DEMO : KEY_LIVE; }

/** 公历日 → 当前所在窗口 { key, label } 或 null。窗口都在腊月/正月，闰月不参与。 */
function windowOf(y, m, d) {
  const l = lunar.solar2lunar(Number(y), Number(m), Number(d));
  if (!l || l.isLeap) return null;
  const lYear = l.lYear;
  const lm = l.lMonth;
  const ld = l.lDay;
  // 小年：腊月廿三 ~ 廿八
  if (lm === 12 && ld >= 23 && ld <= 28) return { key: lYear + '-xiaonian', label: '小年' };
  // 除夕：腊月最后一天（廿九或三十）；key 用春节所在农历年，与正月初一共用同一 key
  if (lm === 12) {
    const days = lunar.monthDays(lYear, 12);
    if (ld === days) return { key: (lYear + 1) + '-chunjie', label: '春节' };
    return null;
  }
  // 春节：正月初一 ~ 初五
  if (lm === 1 && ld >= 1 && ld <= 5) return { key: lYear + '-chunjie', label: '春节' };
  // 元宵：正月十三 ~ 十六
  if (lm === 1 && ld >= 13 && ld <= 16) return { key: lYear + '-yuanxiao', label: '元宵' };
  return null;
}

function emptyState(year) { return { year: Number(year), closed: false, shown: [] }; }

/** 跨年自动重置：状态里的年份不是当前公历年就当空状态 */
function normalizeState(raw, nowYear) {
  if (!raw || typeof raw !== 'object') return emptyState(nowYear);
  if (Number(raw.year) !== Number(nowYear)) return emptyState(nowYear);
  return {
    year: Number(nowYear),
    closed: !!raw.closed,
    shown: Array.isArray(raw.shown) ? raw.shown.slice(0, 12) : [],
  };
}

function readState(nowTs, demo) {
  const y = new Date(nowTs || Date.now()).getFullYear();
  try {
    return normalizeState(wx.getStorageSync(stateKey(demo)), y);
  } catch (e) { return emptyState(y); }
}
function writeState(state, demo) {
  try { wx.setStorageSync(stateKey(demo), state); return true; } catch (e) { return false; }
}
/** 出条即记 shown（每节点每年最多 1 次） */
function markShown(key, nowTs, demo) {
  if (!key) return false;
  const s = readState(nowTs, demo);
  if (s.shown.indexOf(key) < 0) s.shown.push(key);
  s.closed = false;
  return writeState(s, demo);
}
/** 点 × 关闭：当年不再出任何压岁钱提示 */
function markClosed(nowTs, demo) {
  const s = readState(nowTs, demo);
  s.closed = true;
  return writeState(s, demo);
}

// ---------- 收集页轮播卡借位（仅春节窗口 除夕~正月初五） ----------

function promoStateKey(demo) {
  return (demo === undefined ? isDemoMode() : !!demo) ? PROMO_KEY_DEMO : PROMO_KEY_LIVE;
}
function emptyPromoState(year) { return { year: Number(year), shown: [] }; }
/** 跨年自动重置，与提示条同口径 */
function normalizePromoState(raw, nowYear) {
  if (!raw || typeof raw !== 'object') return emptyPromoState(nowYear);
  if (Number(raw.year) !== Number(nowYear)) return emptyPromoState(nowYear);
  return {
    year: Number(nowYear),
    shown: Array.isArray(raw.shown) ? raw.shown.slice(0, 8) : [],
  };
}
function readPromoState(nowTs, demo) {
  const y = new Date(nowTs || Date.now()).getFullYear();
  try {
    return normalizePromoState(wx.getStorageSync(promoStateKey(demo)), y);
  } catch (e) { return emptyPromoState(y); }
}
function writePromoState(state, demo) {
  try { wx.setStorageSync(promoStateKey(demo), state); return true; } catch (e) { return false; }
}

/**
 * 借位判定：春节窗口内且本窗口未出过 → 借出（渲染方须随即 markPromoShown，防止同页二次刷新闪变）。
 * 与首页提示条互不占用（独立存储键）；但尊重提示条 × 的「当年不再出任何压岁钱提示」承诺。
 * demo 照出（卡片无金额外发风险，且演示时能展示触点），状态与正式分键隔离。
 * opts: { nowTs, isDemo }
 * 返回 { active, key, reason }  reason: show | no-window | closed | shown
 */
function promoDecide(opts) {
  const o = opts || {};
  const nowTs = o.nowTs || Date.now();
  const d = new Date(nowTs);
  const demo = o.isDemo === undefined ? isDemoMode() : !!o.isDemo;
  const win = windowOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
  // 只借春节窗口（除夕~正月初五）；小年/元宵有首页提示条，不借位
  if (!win || win.label !== '春节') return { active: false, key: '', reason: 'no-window' };
  const tipSt = readState(nowTs, demo);
  if (tipSt.closed) return { active: false, key: '', reason: 'closed' };
  const st = readPromoState(nowTs, demo);
  if (st.shown.indexOf(win.key) >= 0) return { active: false, key: win.key, reason: 'shown' };
  return { active: true, key: win.key, reason: 'show' };
}
/** 借位渲染即记 shown（每春节窗口每年最多 1 次），与提示条 shown 分开记 */
function markPromoShown(key, nowTs, demo) {
  if (!key) return false;
  const s = readPromoState(nowTs, demo);
  if (s.shown.indexOf(key) < 0) s.shown.push(key);
  return writePromoState(s, demo);
}

/**
 * 是否出条及原因。
 * opts: { nowTs, isDemo, higherPriority }
 * 返回 { show, reason, key, label, title, sub }
 * reason: show | demo | no-window | closed | shown | yield
 */
function decide(opts) {
  const o = opts || {};
  const nowTs = o.nowTs || Date.now();
  const d = new Date(nowTs);
  const demo = o.isDemo === undefined ? isDemoMode() : !!o.isDemo;
  if (demo) return { show: false, reason: 'demo', key: '', label: '', title: TIP_TITLE, sub: TIP_SUB };
  const win = windowOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
  if (!win) return { show: false, reason: 'no-window', key: '', label: '', title: TIP_TITLE, sub: TIP_SUB };
  const st = readState(nowTs, demo);
  if (st.closed) return { show: false, reason: 'closed', key: win.key, label: win.label, title: TIP_TITLE, sub: TIP_SUB };
  if (st.shown.indexOf(win.key) >= 0) return { show: false, reason: 'shown', key: win.key, label: win.label, title: TIP_TITLE, sub: TIP_SUB };
  if (o.higherPriority) return { show: false, reason: 'yield', key: win.key, label: win.label, title: TIP_TITLE, sub: TIP_SUB };
  return { show: true, reason: 'show', key: win.key, label: win.label, title: TIP_TITLE, sub: TIP_SUB };
}

module.exports = {
  windowOf: windowOf,
  decide: decide,
  readState: readState,
  writeState: writeState,
  markShown: markShown,
  markClosed: markClosed,
  normalizeState: normalizeState,
  promoDecide: promoDecide,
  markPromoShown: markPromoShown,
  readPromoState: readPromoState,
  normalizePromoState: normalizePromoState,
  TIP_TITLE: TIP_TITLE,
  TIP_SUB: TIP_SUB,
  PROMO_TITLE: PROMO_TITLE,
  PROMO_EYEBROW: PROMO_EYEBROW,
  PROMO_SAMPLE: PROMO_SAMPLE,
  PROMO_SUB: PROMO_SUB,
  KEY_LIVE: KEY_LIVE,
  KEY_DEMO: KEY_DEMO,
  PROMO_KEY_LIVE: PROMO_KEY_LIVE,
  PROMO_KEY_DEMO: PROMO_KEY_DEMO,
};
