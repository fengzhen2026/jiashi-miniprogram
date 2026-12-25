'use strict';

/**
 * 低频定向订阅通知卡片（P2 主动提醒）：
 * - 仅发已订阅、已绑定、未退订的责任人（按 openid 定向）
 * - 一次订阅一条，24h 内最多 1 条/人，不群发、不营销、不导流通用首页
 * - 免打扰迁移：工作日 21:30–次日 07:30、周末 07:30–09:30
 * - push_claim 幂等键 taskId#levelIndex；分级急停可单独关停主动下发
 */
const { sanitizeTitle, sanitizeLocation } = require('./sanitize');

const SHANGHAI_OFFSET = 8 * 3600 * 1000;

function shanghaiParts(ts) {
  const d = new Date(ts + SHANGHAI_OFFSET);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    weekday: d.getUTCDay(), // 0=周日, 6=周六
    isWeekend: d.getUTCDay() === 0 || d.getUTCDay() === 6
  };
}

function parseHM(s) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

function migrateQuiet(pushAt, cfg) {
  const p = shanghaiParts(pushAt);
  const mins = p.hour * 60 + p.minute;
  const q = cfg.quietHours || {};
  if (p.isWeekend) {
    const start = parseHM(q.weekendStart || '07:30');
    const end = parseHM(q.weekendEnd || '09:30');
    const dayStart = Math.floor((pushAt + SHANGHAI_OFFSET) / 86400000) * 86400000 - SHANGHAI_OFFSET;
    if (mins >= start && mins < end) return dayStart + end * 60000;
    if (mins < start) return dayStart + end * 60000;
    return pushAt;
  }
  const start = parseHM(q.weekdayStart || '21:30');
  const end = parseHM(q.weekdayEnd || '07:30');
  const dayStart = Math.floor((pushAt + SHANGHAI_OFFSET) / 86400000) * 86400000 - SHANGHAI_OFFSET;
  if (mins >= start) return dayStart + 86400000 + end * 60000;
  if (mins < end) return dayStart + end * 60000;
  return pushAt;
}

/** 模板标题规范：不以标点开头、以「通知」或「提醒」结尾、不含品牌名 */
function normalizeTemplateTitle(title) {
  let s = String(title || '').replace(/家序bot|家序/g, '').replace(/^[\s，,。.！!？?：:、\-—]+/, '').trim();
  if (!/(通知|提醒)$/.test(s)) s += '提醒';
  return s.slice(0, 20);
}

function buildCardPayload(plan, cfg) {
  const title = normalizeTemplateTitle(plan.cardTitle || '证件到期提醒');
  const when = plan.whenText || '';
  const thing = sanitizeTitle(plan.title || '').slice(0, 20);
  const loc = plan.location ? sanitizeLocation(plan.location).slice(0, 20) : '';
  const data = {
    thing1: { value: thing || '家庭事项' },
    time2: { value: when || '待确认' },
    phrase3: { value: loc || (plan.assignee || '本人') }
  };
  const page = 'pages/detail/detail?id=' + encodeURIComponent(String(plan.taskId || ''));
  return { title: title, data: data, page: page };
}

function createProactiveSender(store, cfg, api, deps) {
  const o = deps || {};
  const now = o.now || function () { return Date.now(); };
  const claims = store.table('push_claim');
  const quotas = store.table('subscription_quota');
  const optouts = store.table('optout');
  const bindings = store.table('unionid_binding');
  const templates = (cfg.subscribeTemplates || {});

  function isOptedOut(openid, category) {
    return !!optouts.findOne(function (r) {
      return r.mp_openid === openid && !r.restore_at &&
        (!r.category || r.category === category || r.category === 'all');
    });
  }

  function hasQuota(openid, category) {
    const row = quotas.findOne(function (r) { return r.mp_openid === openid && r.category === category; });
    return !!(row && row.remain > 0);
  }

  function consumeQuota(openid, category) {
    quotas.update(function (r) { return r.mp_openid === openid && r.category === category; }, function (r) {
      return { remain: Math.max(0, Number(r.remain || 0) - 1), used_at: now() };
    });
  }

  function withinDailyLimit(openid) {
    const day = 24 * 3600 * 1000;
    const recent = claims.find(function (r) {
      return r.mp_openid === openid && r.sent_at && now() - r.sent_at < day;
    });
    return recent.length === 0;
  }

  function sendDueCard(plan) {
    if (cfg.killSwitch.all || cfg.killSwitch.proactive) {
      return Promise.resolve({ sent: false, reason: 'kill-switch' });
    }
    const binding = bindings.findOne(function (r) {
      return r.kind !== 'invite' && r.union_id === plan.union_id && r.status === 'active';
    });
    if (!binding || !binding.mp_openid) return Promise.resolve({ sent: false, reason: 'no-binding' });
    const openid = binding.mp_openid;
    const category = plan.category || 'default';
    if (isOptedOut(openid, category)) return Promise.resolve({ sent: false, reason: 'optout' });
    const key = String(plan.taskId || '') + '#' + String(plan.levelIndex || 0);
    if (claims.findOne(function (r) { return r.key === key; })) {
      return Promise.resolve({ sent: false, reason: 'duplicate' });
    }
    if (!withinDailyLimit(openid)) return Promise.resolve({ sent: false, reason: 'daily-limit' });
    if (!hasQuota(openid, category)) return Promise.resolve({ sent: false, reason: 'no-quota' });
    // CAS 占位：先写发送中，避免并发双发
    const claim = claims.insert({ key: key, mp_openid: openid, union_id: plan.union_id, status: 'sending', sent_at: now() });
    const payload = buildCardPayload(plan, cfg);
    const templateId = templates[category] || cfg.subscribeTemplateId;
    return api.sendSubscribeMessage(openid, templateId, payload.data, payload.page, 'formal')
      .then(function (res) {
        const ok = res && Number(res.errcode || 0) === 0;
        claims.update(function (r) { return r.key === key; }, { status: ok ? 'sent' : 'failed', result: res });
        if (ok) consumeQuota(openid, category);
        return { sent: ok, reason: ok ? 'ok' : 'api-error', key: claim.key, payload: payload };
      })
      .catch(function (e) {
        claims.update(function (r) { return r.key === key; }, { status: 'failed', error: String(e.message || e) });
        return { sent: false, reason: 'api-exception' };
      });
  }

  function optOut(openid, category) {
    optouts.insert({ mp_openid: openid, category: category || 'all', at: now() });
  }

  function restore(openid, category) {
    optouts.update(function (r) {
      return r.mp_openid === openid && (r.category === (category || 'all') || r.category === 'all') && !r.restore_at;
    }, { restore_at: now() });
  }

  return {
    sendDueCard: sendDueCard,
    optOut: optOut,
    restore: restore,
    migrateQuiet: migrateQuiet,
    buildCardPayload: buildCardPayload,
    normalizeTemplateTitle: normalizeTemplateTitle
  };
}

module.exports = {
  createProactiveSender: createProactiveSender,
  migrateQuiet: migrateQuiet,
  buildCardPayload: buildCardPayload,
  normalizeTemplateTitle: normalizeTemplateTitle,
  shanghaiParts: shanghaiParts
};
