'use strict';

/**
 * 小程序 ↔ P2 服务端内部 API（HMAC-SHA256 签名 + 时间戳防重放）。
 * 用途：草稿拉取与确认回写、镜像全量同步（含存量回填）、UnionID 绑定、订阅余量记录。
 */
const crypto = require('crypto');
const { markDraftConfirmed } = require('./commands');

function signRequest(secret, method, path, bodyStr, timestamp) {
  const raw = [timestamp, method, path, bodyStr].join('\n');
  return crypto.createHmac('sha256', String(secret || '')).update(raw).digest('hex');
}

function verifyRequest(secret, method, path, bodyStr, timestamp, sign, now) {
  if (!secret || !timestamp || !sign) return false;
  const ts = Number(timestamp);
  const cur = now || Date.now();
  if (Math.abs(cur - ts) > 5 * 60 * 1000) return false;
  const expect = signRequest(secret, method, path, bodyStr, timestamp);
  const a = Buffer.from(expect, 'hex');
  const b = Buffer.from(String(sign), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createApi(cfg, deps) {
  const o = deps || {};
  const store = o.store;
  const identity = o.identity;
  const now = o.now || function () { return Date.now(); };
  const secret = o.apiSecret || cfg.apiSecret || '';
  const drafts = store.table('chat_drafts');
  const mirror = store.table('chat_memory_mirror');
  const quota = store.table('subscription_quota');

  function handle(method, path, body, meta) {
    const m = meta || {};
    if (!verifyRequest(secret, method, path, m.rawBody || '', m.timestamp, m.sign, now())) {
      return Promise.resolve({ status: 401, body: { error: 'invalid signature' } });
    }
    const b = body || {};

    if (path === '/api/draft/get' && method === 'POST') {
      const d = drafts.findOne(function (r) { return r.draft_id === b.draft_id; });
      if (!d) return Promise.resolve({ status: 404, body: { error: 'draft not found' } });
      // union_id + draft_id 双重校验，防转发链接跨家庭读取
      if (!b.union_id || d.union_id !== b.union_id) {
        return Promise.resolve({ status: 403, body: { error: 'union mismatch' } });
      }
      if (d.status !== 'pending' || d.expire_at < now()) {
        return Promise.resolve({ status: 410, body: { error: 'draft unavailable', status: d.status } });
      }
      return Promise.resolve({ status: 200, body: { draft_id: d.draft_id, raw_text: d.raw_text, parsed_json: d.parsed_json, target_table: d.target_table } });
    }

    if (path === '/api/draft/confirmed' && method === 'POST') {
      const n = markDraftConfirmed(store, b.draft_id, b.union_id);
      return Promise.resolve({ status: n ? 200 : 404, body: { confirmed: n > 0 } });
    }

    if (path === '/api/bind' && method === 'POST') {
      if (b.invite_token) {
        const r = identity.consumeInvite(b.invite_token, b.mp_openid, b.union_id, b.member_id, b.display_name);
        return Promise.resolve({ status: r.error ? 400 : 200, body: r });
      }
      const r = identity.bind(b);
      return Promise.resolve({ status: r.error ? 400 : 200, body: r });
    }

    if (path === '/api/mirror/sync' && method === 'POST') {
      const binding = identity.resolveByUnionId(b.union_id) || identity.resolveByMpOpenid(b.mp_openid);
      if (!binding) return Promise.resolve({ status: 403, body: { error: 'unbound' } });
      const records = Array.isArray(b.records) ? b.records : [];
      const familyId = String(binding.family_id);
      if (b.full) {
        // 首次绑定存量回填：由小程序端发起（RLS 限制只能端上读取），先清后写
        mirror.remove(function (r) { return String(r.family_id) === familyId; });
      }
      let applied = 0;
      records.forEach(function (rec) {
        const rid = String(rec.record_id || '');
        if (!rid || String(rec.family_id || familyId) !== familyId) return;
        const normalized = Object.assign({}, rec, { family_id: familyId, synced_at: now() });
        const existing = mirror.findOne(function (r) { return r.record_id === rid; });
        if (existing) mirror.update(function (r) { return r.record_id === rid; }, normalized);
        else mirror.insert(normalized);
        applied++;
      });
      store.table('sync_state').insert({
        kind: 'sync',
        union_id: binding.union_id,
        family_id: familyId,
        full: !!b.full,
        applied: applied,
        at: now()
      });
      return Promise.resolve({ status: 200, body: { applied: applied } });
    }

    if (path === '/api/subscribe/quota' && method === 'POST') {
      if (!b.union_id) return Promise.resolve({ status: 400, body: { error: 'missing union_id' } });
      const row = {
        union_id: b.union_id,
        category: b.category || 'default',
        remain: Number.isFinite(b.remain) ? b.remain : 1,
        subscribed_at: now()
      };
      quota.insert(row);
      return Promise.resolve({ status: 200, body: { ok: true, quota: row } });
    }

    return Promise.resolve({ status: 404, body: { error: 'not found' } });
  }

  return { handle: handle, verifyRequest: verifyRequest, signRequest: signRequest };
}

module.exports = { createApi: createApi, signRequest: signRequest, verifyRequest: verifyRequest };
