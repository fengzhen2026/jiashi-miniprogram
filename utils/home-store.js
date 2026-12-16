// 家序 · 家藏数据层（纯记录：物品/信息放在哪里）
// 与 tasks 体系隔离：不调用 parseText、不写 tasks 表、不依赖 requireIdentity 的家庭硬门槛。
// 权限由 RLS 决定：私密=owner 可读，共享=家庭成员可读；前端不传 owner_id。
// 私密记录 family_id 可为空——无家庭也能用；仅当用户主动共享时才要求家庭上下文。
// 写入顺序（批量整理）：日志先写 → 记录表 → 旧位置索引；任一步失败按 batchId 回滚日志。

const { cloud } = require('./cloud');

const FAMILY_KEY = 'jiashi_family_ctx_v1';
const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家藏' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '共享给家人需要先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写名称和位置' },
  NOT_FOUND: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '没有保存成功，这条记录可能已被删除或无权修改' },
};

const VISIBILITY = ['only_me', 'core_family', 'family'];
const SPACES = ['玄关', '客厅', '卧室', '书房', '厨房', '卫生间', '阳台', '储物间', '其他'];

function fail(msg) {
  return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (msg && msg.message) || String(msg) } };
}
function safe(promise) {
  return promise.then(function (r) { return r; }).catch(function (e) { return fail(e); });
}
function norm(v) {
  return String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
}
function nowIso() { return new Date().toISOString(); }

function getSession() {
  return cloud.auth.getSession().then(function (r) {
    return r && !r.error && r.data ? r.data : null;
  });
}
// 只要求登录，不要求家庭——私密记录可在无家庭时使用。
function requireSession() {
  return getSession().then(function (session) {
    return session ? { session: session, error: null } : { session: null, error: ERR.NO_SESSION };
  });
}
function getFamilyContext() {
  try {
    const v = wx.getStorageSync(FAMILY_KEY);
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}
function newBatchId() {
  return 'jc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ---------- 行映射 ----------
function rowToItem(row, me) {
  return {
    id: row.id,
    title: row.title || '',
    location: row.location || '',
    space: row.space || '',
    category: row.category || '',
    note: row.note || '',
    photoKey: row.photo_key || '',
    visibility: row.visibility || 'only_me',
    verifiedAt: row.verified_at || null,
    viewCount: Number(row.view_count || 0),
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    // 只有创建者可改（RLS update/delete = owner_id = auth.uid()），前端据此隐藏操作按钮
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}
function itemToRow(payload, ctx) {
  const visibility = VISIBILITY.indexOf(payload.visibility) >= 0 ? payload.visibility : 'only_me';
  const shared = visibility !== 'only_me';
  const row = {
    title: norm(payload.title),
    location: norm(payload.location),
    space: norm(payload.space) || '其他',
    category: norm(payload.category),
    note: norm(payload.note),
    visibility: visibility,
    updated_at: nowIso(),
  };
  if (payload.photoKey) row.photo_key = payload.photoKey;
  if (shared) {
    const fid = payload.familyId || (ctx.family && ctx.family.familyId) || null;
    if (!fid) return { error: ERR.NO_FAMILY };
    row.family_id = Number(fid);
    if (ctx.session && ctx.session.user && ctx.session.user.name) {
      row.owner_name = ctx.session.user.name;
    }
  }
  return { row: row };
}

function createStore() {
  return {
    // 全量可见条目：不带 family_id 过滤，由 RLS 返回「自己的 + 家庭共享的」
    list() {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items')
          .select('*')
          .order('created_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return {
              data: (r.data || []).map(function (row) { return rowToItem(row, me); }),
              error: null,
            };
          }));
      });
    },

    create(payload) {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        if (!payload || !norm(payload.title) || !norm(payload.location)) {
          return { data: null, error: ERR.INVALID_PAYLOAD };
        }
        const ctxFull = { session: ctx.session, family: getFamilyContext() };
        const built = itemToRow(payload, ctxFull);
        if (built.error) return { data: null, error: built.error };
        return safe(cloud.database.from('home_items').insert(built.row).select().then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const created = Array.isArray(r.data) ? r.data[0] : null;
          if (!created) return { data: null, error: ERR.NOT_FOUND };
          return { data: rowToItem(created, ctx.session.user.id), error: null };
        }));
      });
    },

    update(id, patch) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const row = { updated_at: nowIso() };
        if (patch.title !== undefined) row.title = norm(patch.title);
        if (patch.location !== undefined) row.location = norm(patch.location);
        if (patch.space !== undefined) row.space = norm(patch.space) || '其他';
        if (patch.category !== undefined) row.category = norm(patch.category);
        if (patch.note !== undefined) row.note = norm(patch.note);
        if (patch.photoKey !== undefined) row.photo_key = patch.photoKey || null;
        if (patch.visibility !== undefined) {
          const v = VISIBILITY.indexOf(patch.visibility) >= 0 ? patch.visibility : 'only_me';
          row.visibility = v;
          if (v !== 'only_me') {
            const fam = getFamilyContext();
            if (!fam || !fam.familyId) return { data: null, error: ERR.NO_FAMILY };
            row.family_id = Number(fam.familyId);
          }
        }
        if (patch.verifiedAt !== undefined) row.verified_at = patch.verifiedAt;
        return safe(cloud.database.from('home_items').update(row)
          .eq('id', Number(id))
          .select()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            const affected = Array.isArray(r.data) ? r.data : [];
            if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
            return { data: rowToItem(affected[0], ctx.session.user.id), error: null };
          }));
      });
    },

    remove(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('home_items').delete()
          .eq('id', Number(id))
          .select()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            const removed = Array.isArray(r.data) ? r.data : [];
            if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
            return { data: { removed: removed.length }, error: null };
          }));
      });
    },

    // 旧位置索引：全量可见（RLS 过滤），供搜索命中旧记忆
    listOld() {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('home_item_old_locations')
          .select('*')
          .order('created_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return {
              data: (r.data || []).map(function (row) {
                return {
                  id: row.id, itemId: row.item_id, oldLocation: row.old_location || '',
                  oldSpace: row.old_space || '', batchId: row.batch_id || '',
                  visibility: row.visibility || 'only_me', createdAt: row.created_at || null,
                };
              }),
              error: null,
            };
          }));
      });
    },

    // 移动日志：供「最近整理动态」与按批次回滚
    listMoves(batchId) {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        let q = cloud.database.from('home_item_moves').select('*');
        if (batchId) q = q.eq('batch_id', batchId);
        return safe(q.order('created_at', { ascending: false }).then(function (r) {
          if (r.error) return { data: null, error: r.error };
          return {
            data: (r.data || []).map(function (row) {
              return {
                id: row.id, itemId: row.item_id, batchId: row.batch_id,
                fromLocation: row.from_location || '', toLocation: row.to_location || '',
                fromSpace: row.from_space || '', toSpace: row.to_space || '',
                visibility: row.visibility || 'only_me', createdAt: row.created_at || null,
              };
            }),
            error: null,
          };
        }));
      });
    },

    // 搜索：名称/位置/空间/分类/备注 + 旧位置；命中旧位置时打标。
    // 纯客户端过滤，不进本地缓存（私密不落本地，P0 决策）。
    search(keyword, items, oldRows) {
      const kw = norm(keyword).toLowerCase();
      if (!kw) return { data: items || [], error: null };
      const olds = oldRows || [];
      const hit = (text) => String(text || '').toLowerCase().indexOf(kw) >= 0;
      const result = [];
      (items || []).forEach(function (it) {
        const own = hit(it.title) || hit(it.location) || hit(it.space) || hit(it.category) || hit(it.note);
        let matchedOld = null;
        if (!matchedOld) {
          for (let i = 0; i < olds.length; i++) {
            if (olds[i].itemId === it.id && (hit(olds[i].oldLocation) || hit(olds[i].oldSpace))) {
              matchedOld = olds[i];
              break;
            }
          }
        }
        if (own || matchedOld) {
          const out = Object.assign({}, it);
          if (matchedOld) out.matchedOld = matchedOld.oldLocation || matchedOld.oldSpace;
          result.push(out);
        }
      });
      return { data: result, error: null };
    },

    // 批量整理：changes = [{id, title, fromLocation, fromSpace, toLocation, toSpace, visibility}]
    // 一次提交三处落库；失败按已写日志回滚。返回 {batchId, applied, error}。
    moveBatch(changes) {
      if (!Array.isArray(changes) || !changes.length) {
        return Promise.resolve({ data: null, error: ERR.INVALID_PAYLOAD });
      }
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const batchId = newBatchId();
        const fam = getFamilyContext();
        const famId = fam && fam.familyId ? Number(fam.familyId) : null;
        const self = this;
        const logRows = changes.map(function (c) {
          const vis = VISIBILITY.indexOf(c.visibility) >= 0 ? c.visibility : 'only_me';
          const row = {
            item_id: Number(c.id), batch_id: batchId,
            from_location: norm(c.fromLocation), to_location: norm(c.toLocation),
            from_space: norm(c.fromSpace), to_space: norm(c.toSpace),
            visibility: vis, created_at: nowIso(),
          };
          if (vis !== 'only_me' && famId) row.family_id = famId;
          return row;
        });

        // 步骤 1：日志先写（失败即中止，无副作用）
        return safe(cloud.database.from('home_item_moves').insert(logRows).select().then(function (logRes) {
          if (logRes.error) return { data: null, error: logRes.error };
          const writtenLogs = Array.isArray(logRes.data) ? logRes.data : [];
          if (!writtenLogs.length) return { data: null, error: ERR.NOT_FOUND };

          // 步骤 2：更新当前位置
          const updateOne = function (c) {
            const row = {
              location: norm(c.toLocation), space: norm(c.toSpace) || '其他',
              verified_at: nowIso(), updated_at: nowIso(),
            };
            // 不用 safe：r.error 必须 throw 成 rejection，才能被 seqUpdate 捕获触发回滚。
            return cloud.database.from('home_items').update(row)
              .eq('id', Number(c.id)).select().then(function (r) {
                if (r.error) throw r.error;
                return r.data;
              });
          };
          // 步骤 3：旧位置入索引
          const indexOne = function (c) {
            const vis = VISIBILITY.indexOf(c.visibility) >= 0 ? c.visibility : 'only_me';
            const row = {
              item_id: Number(c.id), batch_id: batchId,
              old_location: norm(c.fromLocation), old_space: norm(c.fromSpace),
              visibility: vis, created_at: nowIso(),
            };
            if (vis !== 'only_me' && famId) row.family_id = famId;
            // 同上：不用 safe，保证错误能触发回滚。
            return cloud.database.from('home_item_old_locations').insert(row).then(function (r) {
              if (r.error) throw r.error;
              return r.data;
            });
          };

          const rollback = function (reason, writtenCount) {
            // 按日志把已更新的条目恢复 from 值，并删除本批次日志与旧索引
            const restore = changes.slice(0, writtenCount).map(function (c) {
              return safe(cloud.database.from('home_items')
                .update({ location: norm(c.fromLocation), space: norm(c.fromSpace) || '其他', updated_at: nowIso() })
                .eq('id', Number(c.id)).then(function () { return null; }));
            });
            return Promise.all(restore).then(function () {
              return Promise.all([
                safe(cloud.database.from('home_item_moves').delete().eq('batch_id', batchId).then(function () { return null; })),
                safe(cloud.database.from('home_item_old_locations').delete().eq('batch_id', batchId).then(function () { return null; })),
              ]);
            }).then(function () {
              return { data: null, error: { code: 'BATCH_ROLLED_BACK', message: '整理未全部保存，已回滚：' + ((reason && reason.message) || '未知错误') } };
            });
          };

          // 顺序执行：全部更新成功才建索引；任一步失败回滚
          let updated = 0;
          const seqUpdate = changes.reduce(function (chain, c) {
            return chain.then(function (acc) {
              if (acc) return acc;
              return updateOne(c).then(function () { updated++; return null; })
                .catch(function (e) { return { __fail: e, __stage: 'update' }; });
            });
          }, Promise.resolve(null));

          return seqUpdate.then(function (state) {
            if (state && state.__fail) return rollback(state.__fail, updated);
            const seqIndex = changes.reduce(function (chain, c) {
              return chain.then(function (acc) {
                if (acc) return acc;
                return indexOne(c).then(function () { return null; })
                  .catch(function (e) { return { __fail: e, __stage: 'index' }; });
              });
            }, Promise.resolve(null));
            return seqIndex.then(function (st) {
              if (st && st.__fail) return rollback(st.__fail, changes.length);
              return { data: { batchId: batchId, applied: changes.length }, error: null };
            });
          });
        }));
      });
    },

    // 整批撤销：按 batchId 查日志 → 恢复 from → 删日志与旧索引
    undoBatch(batchId) {
      if (!batchId) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      const self = this;
      return self.listMoves(batchId).then(function (res) {
        if (res.error) return { data: null, error: res.error };
        const logs = res.data || [];
        if (!logs.length) return { data: null, error: ERR.NOT_FOUND };
        const restore = logs.map(function (log) {
          return safe(cloud.database.from('home_items')
            .update({
              location: log.fromLocation, space: log.fromSpace || '其他',
              verified_at: nowIso(), updated_at: nowIso(),
            })
            .eq('id', Number(log.itemId)).then(function () { return null; }));
        });
        return Promise.all(restore).then(function () {
          return Promise.all([
            safe(cloud.database.from('home_item_moves').delete().eq('batch_id', batchId).then(function () { return null; })),
            safe(cloud.database.from('home_item_old_locations').delete().eq('batch_id', batchId).then(function () { return null; })),
          ]);
        }).then(function () {
          return { data: { reverted: logs.length }, error: null };
        });
      });
    },
  };
}

module.exports = {
  createStore,
  SPACES: SPACES.slice(),
  VISIBILITY: VISIBILITY.slice(),
  _rowToItem: rowToItem,
  _itemToRow: itemToRow,
  _norm: norm,
};
