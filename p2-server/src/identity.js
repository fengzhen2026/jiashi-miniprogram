'use strict';

/**
 * UnionID 身份映射、家庭成员与可见范围校验。
 * 公众号 openid ≠ 小程序 openid，须由开放平台 UnionID 打通；
 * 跨家庭严格隔离，私有条目仅本人可见。
 *
 * 可见范围全站收敛两档：only_me（仅自己）/ core_family（家人可见，历史 family 同义）。
 * 角色（管理员 / 成员 / 孩子）只用于展示与称呼，不参与可见性过滤。
 */

function createIdentity(store, opts) {
  const o = opts || {};
  const now = o.now || function () { return Date.now(); };
  const bindings = store.table('unionid_binding');
  const invites = store.table('sync_state');

  function normalizeRole(role) {
    return String(role || 'member').trim();
  }

  function bind(info) {
    if (!info || !info.unionId || !info.familyId) return { error: 'missing unionId or familyId' };
    const unionId = String(info.unionId);
    const existing = bindings.findOne(function (r) { return r.union_id === unionId && r.kind !== 'invite'; });
    const row = {
      kind: 'binding',
      union_id: unionId,
      mp_openid: String(info.mpOpenid || (existing && existing.mp_openid) || ''),
      mini_openid: String(info.miniOpenid || (existing && existing.mini_openid) || ''),
      family_id: String(info.familyId),
      member_id: String(info.memberId || (existing && existing.member_id) || ''),
      display_name: String(info.displayName || (existing && existing.display_name) || ''),
      role: normalizeRole(info.role || (existing && existing.role)),
      status: info.status || 'active',
      bound_at: now()
    };
    if (existing) {
      bindings.update(function (r) { return r.union_id === unionId && r.kind !== 'invite'; }, row);
    } else {
      bindings.insert(row);
    }
    return { binding: row };
  }

  function resolveByMpOpenid(openid) {
    if (!openid) return null;
    return bindings.findOne(function (r) { return r.kind !== 'invite' && r.mp_openid === openid && r.status === 'active'; });
  }

  function resolveByUnionId(unionId) {
    if (!unionId) return null;
    return bindings.findOne(function (r) { return r.kind !== 'invite' && r.union_id === unionId && r.status === 'active'; });
  }

  /** 「仅自己」的归属判定：优先按成员 ID，其次按公众号 openid 兜底。 */
  function isOwner(binding, record) {
    const owner = String(record.owner_id || '');
    const member = String(binding.member_id || '');
    const mpOpenid = String(record.owner_mp_openid || '');
    return (!!owner && !!member && owner === member) || (!!mpOpenid && mpOpenid === binding.mp_openid);
  }

  /**
   * 权限先行：先判家庭归属，再判可见范围，绝不跨家庭返回。
   * 白名单式判定：只有显式的家人可见档位（core_family / family，含缺省）对同家庭成员放行；
   * 未识别的脏值一律 fail-closed 按「仅自己」处理，避免拼写错误变成全员可见。
   */
  function canSee(binding, record) {
    if (!binding || !record) return false;
    if (String(record.family_id || '') !== String(binding.family_id)) return false;
    if (record.deleted) return false;
    const vis = String(record.visibility || '').trim();
    if (vis === 'only_me') return isOwner(binding, record);
    if (vis === '' || vis === 'core_family' || vis === 'family') return true;
    return isOwner(binding, record);
  }

  function filterVisible(records, binding) {
    return (records || []).filter(function (r) { return canSee(binding, r); });
  }

  /** 生成一次性邀请令牌（10 分钟有效），老人关注服务号后发码完成绑定。 */
  function createInvite(familyId, opts2) {
    const o2 = opts2 || {};
    const token = store.randomId(12);
    invites.insert({
      kind: 'invite',
      invite_token: token,
      family_id: String(familyId),
      role: normalizeRole(o2.role || 'member'),
      ttl_seconds: o2.ttlSeconds || 600,
      used: 0,
      created_at: now()
    });
    return { token: token, expireAt: now() + (o2.ttlSeconds || 600) * 1000 };
  }

  function consumeInvite(token, openid, unionId, memberId, displayName) {
    const row = invites.findOne(function (r) { return r.kind === 'invite' && r.invite_token === token; });
    if (!row) return { error: 'invalid token' };
    if (row.used) return { error: 'token used' };
    if (now() - row.created_at > row.ttl_seconds * 1000) return { error: 'token expired' };
    invites.update(function (r) { return r.invite_token === token; }, { used: 1, used_at: now() });
    return bind({
      unionId: unionId,
      mpOpenid: openid,
      familyId: row.family_id,
      memberId: memberId,
      displayName: displayName,
      role: row.role
    });
  }

  return {
    bind: bind,
    resolveByMpOpenid: resolveByMpOpenid,
    resolveByUnionId: resolveByUnionId,
    canSee: canSee,
    filterVisible: filterVisible,
    createInvite: createInvite,
    consumeInvite: consumeInvite
  };
}

module.exports = { createIdentity: createIdentity };
