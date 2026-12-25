/**
 * 逾期口径与收口分档（首页 / 进行中 / 跟进 / 提醒共用）
 *
 * 统一规则：
 * - 终态：done（已完成）、declined（已婉拒）、deletedAt>0（已软删）均不再算逾期、不进活跃清单。
 * - 逾期：非终态、有 dueAt、且 dueAt <= now。
 * - 逾期天数按自然日 0 点对齐求差（与 utils/due.js 一致）：今天已过时刻记 0 天，昨天记 1 天。
 * - 分档：recent = 逾期 0~7 天；old = 8~30 天；long = >30 天。
 * - 首页聚合仅允许「标题 + 截止时间 + 可见范围 + 负责人 + 备注」全一致，防止隐私条目被合并。
 */
const RECENT_OVERDUE_DAYS = 7;
const OLD_OVERDUE_DAYS = 30;

function dayIndex(d) {
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000);
}

function isClosed(t) {
  if (!t) return true;
  return t.state === 'done' || t.state === 'declined' || !!(t.deletedAt || t.deleted_at);
}

function isActive(t) {
  return !!t && !isClosed(t) && t.viewType !== 'done';
}

function isOverdue(t, now) {
  if (!isActive(t) || !t.dueAt || t.dueAt <= 0) return false;
  const ts = now || Date.now();
  return t.dueAt <= ts;
}

// 自然日差：今天已过时刻返回 0，昨天返回 1，以此类推。
function overdueDays(t, now) {
  if (!isOverdue(t, now)) return -1;
  const ts = now || Date.now();
  const diff = dayIndex(new Date(ts)) - dayIndex(new Date(t.dueAt));
  return diff > 0 ? diff : 0;
}

function overdueBucket(t, now) {
  const days = overdueDays(t, now);
  if (days < 0) return 'none';
  if (days <= RECENT_OVERDUE_DAYS) return 'recent';
  if (days <= OLD_OVERDUE_DAYS) return 'old';
  return 'long';
}

// 严格聚合键：缺字段用空串归一，绝不按标题单独合并。
function aggregateKey(t) {
  return [
    String(t.title || '').trim(),
    Number(t.dueAt) || 0,
    String(t.visibility || 'core_family'),
    String(t.assignee || '未指定'),
    String(t.note || '').trim(),
  ].join('|');
}

function aggregateRecent(tasks, now, limit) {
  const ts = now || Date.now();
  const max = limit || 5;
  const seen = {};
  const out = [];
  const sorted = (tasks || []).slice().sort(function (a, b) {
    const ao = isOverdue(a, ts) ? 0 : 1;
    const bo = isOverdue(b, ts) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const av = Number(a.dueAt) || 0;
    const bv = Number(b.dueAt) || 0;
    if (av && bv) return av - bv;
    if (av) return -1;
    if (bv) return 1;
    return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
  });
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    if (!isActive(t)) continue;
    const bucket = overdueBucket(t, ts);
    // 周期任务不折叠：逾期即本次未完成，保留在主屏由「完成并排下一次 / 改期」处理。
    if ((bucket === 'old' || bucket === 'long') && !t.repeat) continue;
    const key = aggregateKey(t);
    if (seen[key]) {
      seen[key].ids.push(t.id);
      seen[key].dupCount += 1;
      continue;
    }
    const item = {
      task: t,
      ids: [t.id],
      dupCount: 1,
      overdue: isOverdue(t, ts),
      overdueBucket: bucket,
    };
    seen[key] = item;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

// 已过期待办分层：近 7 天展开，更早折叠，数据不丢。
function splitOverdue(tasks, now) {
  const ts = now || Date.now();
  const recent = [];
  const older = [];
  (tasks || []).forEach(function (t) {
    if (!isOverdue(t, ts)) return;
    if (overdueBucket(t, ts) === 'recent' || t.repeat) recent.push(t);
    else older.push(t);
  });
  return { recent: recent, older: older, olderCount: older.length };
}

// 逾期阶梯：逾期第 1 / 3 / 7 天各提醒一次，之后停止（不再每日重复推送）。
const OVERDUE_LADDER = [
  { index: 901, day: 1, label: '逾期第1天' },
  { index: 902, day: 3, label: '逾期第3天' },
  { index: 903, day: 7, label: '逾期第7天' },
];

// 端内展示：只返回当前所处的那一级（取最后一个已到点的级别）；超过第 7 天返回空，
// 旧账不再长期刷「提醒到点」。
function overdueLadder(dueAt, now) {
  if (!dueAt || dueAt <= 0) return [];
  const ts = now || Date.now();
  if (dueAt > ts) return [];
  // 超过第 7 天窗口不再提示（与首页/清单的「近 7 天」折叠窗口一致），旧账不再刷「提醒到点」。
  const days = dayIndex(new Date(ts)) - dayIndex(new Date(dueAt));
  if (days > RECENT_OVERDUE_DAYS) return [];
  let hit = null;
  for (let i = 0; i < OVERDUE_LADDER.length; i++) {
    const it = OVERDUE_LADDER[i];
    const time = dueAt + it.day * 86400000;
    if (time <= ts) hit = { index: it.index, label: it.label, time: time, channel: 'inbox' };
  }
  return hit ? [hit] : [];
}

// 订阅计划：只排尚未到点的阶梯触发时间，不补发历史级别。
function overduePlanTimes(dueAt, now) {
  if (!dueAt || dueAt <= 0) return [];
  const ts = now || Date.now();
  const out = [];
  for (let i = 0; i < OVERDUE_LADDER.length; i++) {
    const it = OVERDUE_LADDER[i];
    const time = dueAt + it.day * 86400000;
    if (time > ts) out.push({ index: it.index, label: it.label, time: time });
  }
  return out;
}

module.exports = {
  RECENT_OVERDUE_DAYS: RECENT_OVERDUE_DAYS,
  OLD_OVERDUE_DAYS: OLD_OVERDUE_DAYS,
  dayIndex: dayIndex,
  isClosed: isClosed,
  isActive: isActive,
  isOverdue: isOverdue,
  overdueDays: overdueDays,
  overdueBucket: overdueBucket,
  aggregateKey: aggregateKey,
  aggregateRecent: aggregateRecent,
  splitOverdue: splitOverdue,
  OVERDUE_LADDER: OVERDUE_LADDER,
  overdueLadder: overdueLadder,
  overduePlanTimes: overduePlanTimes,
};
