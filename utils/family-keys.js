// 家序 · 多家庭上下文公共常量与原子读写
// 单值 FAMILY_KEY 表示「当前家庭」，FAMILY_LIST_KEY 表示「本机已知的我所属家庭」。
// 两者必须在切家/建家/加入时同批更新，避免出现「当前家已切、列表还是旧家」的静默串家窗口。
const FAMILY_KEY = 'jiashi_family_ctx_v1';
const FAMILY_LIST_KEY = 'jiashi_family_list_v1';
const FAMILY_EPOCH_KEY = 'jiashi_family_epoch_v1';
const PENDING_INVITE_KEY = 'jiashi_pending_members_v1';
const MAX_FAMILY_LIST = 10;
const nameKit = require('./family-name-kit');

function readRaw(key) {
  try { return wx.getStorageSync(key); } catch (e) { return ''; }
}
function writeRaw(key, value) {
  try { wx.setStorageSync(key, value); return true; } catch (e) { return false; }
}
function removeRaw(key) {
  try { wx.removeStorageSync(key); } catch (e) {}
}

function readCtx() {
  const v = readRaw(FAMILY_KEY);
  return v && typeof v === 'object' ? v : null;
}
function readList() {
  const v = readRaw(FAMILY_LIST_KEY);
  return Array.isArray(v) ? v : [];
}
function writeList(list) {
  const arr = Array.isArray(list) ? list.slice(0, MAX_FAMILY_LIST) : [];
  writeRaw(FAMILY_LIST_KEY, arr);
  return arr;
}

// 待邀请名单按家庭分键：建第二个家时不能把第一家的待邀请人带过去
function pendingKey(familyId) {
  return familyId ? PENDING_INVITE_KEY + '_' + String(familyId) : PENDING_INVITE_KEY;
}
function readPending(familyId) {
  const v = readRaw(pendingKey(familyId));
  return Array.isArray(v) ? v : [];
}
function writePending(familyId, names) {
  writeRaw(pendingKey(familyId), Array.isArray(names) ? names : []);
}

function currentEpoch() {
  const v = Number(readRaw(FAMILY_EPOCH_KEY));
  return isFinite(v) && v > 0 ? v : 0;
}
function bumpEpoch() {
  const e = currentEpoch() + 1;
  writeRaw(FAMILY_EPOCH_KEY, e);
  return e;
}

function sameFamily(a, b) {
  return a != null && b != null && String(a) !== '' && String(b) !== '' && String(a) === String(b);
}

function listEntry(entry) {
  const e = entry || {};
  return {
    familyId: e.familyId,
    familyName: e.familyName || '',
    familyIcon: nameKit.iconOrDefault(e.familyIcon !== undefined ? e.familyIcon : e.family_icon),
    meId: e.meId || '',
    meName: e.meName || e.displayName || '',
    displayName: e.displayName || e.meName || '',
    inviteCode: e.inviteCode || '',
    role: e.role || '',
    memberCount: Number(e.memberCount) || 0,
    joinedAt: Number(e.joinedAt) || 0,
    lastUsedAt: Number(e.lastUsedAt) || 0,
  };
}

// 原子提交一次家庭切换/追加：列表 → 当前 ctx → epoch 自增。
// 页面异步回调在请求发起时记录 epoch，返回时比对不等即丢弃，防旧家数据闪现。
function commitFamily(ctx, meta) {
  const c = ctx || {};
  const m = meta || {};
  const old = readList().filter(function (x) { return x && !sameFamily(x.familyId, c.familyId); });
  const existing = readList().filter(function (x) { return x && sameFamily(x.familyId, c.familyId); })[0] || {};
  const now = Date.now();
  const entry = listEntry({
    familyId: c.familyId,
    familyName: c.familyName || existing.familyName || m.familyName || '',
    familyIcon: c.familyIcon !== undefined ? c.familyIcon : (existing.familyIcon || m.familyIcon || ''),
    meId: c.meId || existing.meId || m.meId || '',
    meName: m.displayName || c.meName || existing.meName || '',
    displayName: m.displayName || c.meName || existing.displayName || '',
    inviteCode: c.inviteCode || existing.inviteCode || '',
    role: m.role || c.role || existing.role || '',
    memberCount: m.memberCount !== undefined ? m.memberCount : (existing.memberCount || 0),
    joinedAt: existing.joinedAt || m.joinedAt || now,
    lastUsedAt: now,
  });
  const next = [entry].concat(old);
  next.sort(function (a, b) { return (b.lastUsedAt || 0) - (a.lastUsedAt || 0); });
  writeList(next);
  writeRaw(FAMILY_KEY, c);
  return bumpEpoch();
}

// 仅更新当前 ctx 的易变字段（邀请码/称呼/家庭名），同步回写列表对应项；不 bump epoch。
function updateCurrent(ctx) {
  if (!ctx || !ctx.familyId) return;
  writeRaw(FAMILY_KEY, ctx);
  const list = readList();
  let hit = false;
  const next = list.map(function (x) {
    if (!sameFamily(x && x.familyId, ctx.familyId)) return x;
    hit = true;
    return listEntry(Object.assign({}, x, {
      familyName: ctx.familyName || x.familyName,
      familyIcon: ctx.familyIcon !== undefined ? ctx.familyIcon : x.familyIcon,
      meName: ctx.meName || x.meName,
      displayName: ctx.meName || x.displayName,
      inviteCode: ctx.inviteCode !== undefined ? ctx.inviteCode : x.inviteCode,
    }));
  });
  if (hit) writeList(next);
}

function clearAll() {
  removeRaw(FAMILY_KEY);
  removeRaw(FAMILY_LIST_KEY);
  return bumpEpoch();
}

// 跨 tab 一次性信号：家庭页「去修改称呼」跳转 mine 后自动唤起改称呼弹层
const MINE_RENAME_FLAG_KEY = 'jiashi_mine_open_rename_v1';

// 仅更新列表中指定家庭的字段（用于切家后后台静默回查/在途改名回写），不改变排序与当前家
function updateListEntry(familyId, patch) {
  const p = patch || {};
  let hit = false;
  const next = readList().map(function (x) {
    if (!sameFamily(x && x.familyId, familyId)) return x;
    hit = true;
    const merged = Object.assign({}, x, p);
    if (p.meName) merged.displayName = p.meName;
    merged.lastUsedAt = x.lastUsedAt;
    merged.joinedAt = x.joinedAt;
    return listEntry(merged);
  });
  if (hit) writeList(next);
  return hit;
}

module.exports = {
  MINE_RENAME_FLAG_KEY: MINE_RENAME_FLAG_KEY,
  updateListEntry: updateListEntry,
  FAMILY_KEY: FAMILY_KEY,
  FAMILY_LIST_KEY: FAMILY_LIST_KEY,
  FAMILY_EPOCH_KEY: FAMILY_EPOCH_KEY,
  PENDING_INVITE_KEY: PENDING_INVITE_KEY,
  MAX_FAMILY_LIST: MAX_FAMILY_LIST,
  readRaw: readRaw,
  writeRaw: writeRaw,
  removeRaw: removeRaw,
  readCtx: readCtx,
  readList: readList,
  writeList: writeList,
  readPending: readPending,
  writePending: writePending,
  pendingKey: pendingKey,
  currentEpoch: currentEpoch,
  bumpEpoch: bumpEpoch,
  sameFamily: sameFamily,
  listEntry: listEntry,
  commitFamily: commitFamily,
  updateCurrent: updateCurrent,
  clearAll: clearAll,
};
