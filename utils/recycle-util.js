/**
 * utils/recycle-util.js — 回收站二期公共工具（4 张档案表软删列读取 / 降级判定 / 剩余天数）
 *
 * 口径：deleted_at = 0 正常；> 0 为软删毫秒时间戳；回收站展示 30 天内，超期拒绝恢复并由 best-effort 清理。
 * 与 tasks 表的 deleted_at 口径完全一致（cloud-store.js / local-store.js 既有实现）。
 */
'use strict';

const RECYCLE_DAYS = 30;

function recycleCutoff(now) {
  return (now || Date.now()) - RECYCLE_DAYS * 86400000;
}

function deletedAtOf(row) {
  return Number(row && row.deleted_at) || 0;
}

function isDeleted(row) {
  return deletedAtOf(row) > 0;
}

/** 软删列尚未迁移（列不存在）时返回 true：remove 降级回旧硬删，避免整条删除链路不可用 */
function isMissingColError(err) {
  const msg = String((err && (err.message || err.msg || err.details || err.hint)) || err || '');
  return /deleted_at/i.test(msg) && /column|字段|列|schema|does not exist|不存在|PGRST204/i.test(msg);
}

function remainDays(deletedAt, now) {
  const t = Number(deletedAt) || 0;
  if (!t) return 0;
  const left = RECYCLE_DAYS * 86400000 - ((now || Date.now()) - t);
  return Math.max(0, Math.ceil(left / 86400000));
}

const EXPIRED_ERR = { code: 'RECYCLE_EXPIRED', message: '已超过 30 天，无法恢复' };

module.exports = {
  RECYCLE_DAYS: RECYCLE_DAYS,
  recycleCutoff: recycleCutoff,
  deletedAtOf: deletedAtOf,
  isDeleted: isDeleted,
  isMissingColError: isMissingColError,
  remainDays: remainDays,
  EXPIRED_ERR: EXPIRED_ERR,
};
