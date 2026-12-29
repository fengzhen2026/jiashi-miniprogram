/**
 * utils/chat-sync.js — 家记/待办 → P2 服务端只读检索镜像同步
 *
 * 事实源始终在小程序云库（RLS 保护），镜像仅用于服务号会话内查询与查重。
 * 同步覆盖增 / 改 / 删 / 完成 / 改期 / 回收站 / 可见范围变更；
 * 首次绑定由小程序端批量上报存量（RLS 限制只能端上读取）。
 * 全部网络调用防御式降级，不阻塞 P0/P1 主流程。
 */
const p2Client = require('./p2-client');

const SYNC_KEY = 'jiashi_p2_sync_state';
// 服务号认证与 P2 服务端联调通过后置 true；认证前保持关闭，零网络请求。
const SYNC_ENABLED = false;

function mapTaskToMirror(task, familyId) {
  const id = task && (task.id || task.record_id);
  if (!task || !id) return null;
  return {
    record_id: String(id),
    source: 'tasks',
    family_id: String(familyId || task.familyId || ''),
    owner_id: String(task.assigneeId || task.ownerId || ''),
    title: String(task.title || ''),
    status: String(task.state || 'active'),
    due_at: Number(task.dueAt || 0) || null,
    visibility: String(task.visibility || 'family'),
    deleted: task.deletedAt ? 1 : 0,
    updated_at: task.updatedAt || Date.now()
  };
}

function mapHomeItemToMirror(item, familyId) {
  const id = item && (item.id || item.record_id);
  if (!item || !id) return null;
  return {
    record_id: String(id),
    source: 'home_items',
    family_id: String(familyId || item.familyId || ''),
    owner_id: String(item.ownerId || ''),
    title: String(item.title || ''),
    type: String(item.type || 'item'),
    value: String(item.value || ''),
    expire_at: item.expireAt || null,
    location: String(item.location || ''),
    space: String(item.space || ''),
    category: String(item.category || ''),
    note: String(item.note || ''),
    visibility: String(item.visibility || 'only_me'),
    deleted: item.deletedAt ? 1 : 0,
    updated_at: item.updatedAt || Date.now()
  };
}

function buildSyncPayload(input) {
  const o = input || {};
  const familyId = String(o.familyId || '');
  const out = [];
  (o.tasks || []).forEach(function (t) {
    const r = mapTaskToMirror(t, familyId);
    if (r) out.push(r);
  });
  (o.homeItems || []).forEach(function (h) {
    const r = mapHomeItemToMirror(h, familyId);
    if (r) out.push(r);
  });
  return out;
}

// 服务号绑定的是「主家庭」（unionid_binding 单条 family_id）；
// 主家庭取本机已知家庭列表中最早加入的一家（joinedAt 最小），无列表时退回当前 ctx。
function primaryFamilyId(ctx) {
  try {
    const fkeys = require('./family-keys');
    const list = fkeys.readList();
    if (list.length) {
      const sorted = list.slice().sort(function (a, b) { return (a.joinedAt || 0) - (b.joinedAt || 0); });
      return String((sorted[0] && sorted[0].familyId) || '');
    }
  } catch (_) {}
  return String((ctx && ctx.familyId) || '');
}

function setSyncState(state) {
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      wx.setStorageSync(SYNC_KEY, { state: state, at: Date.now() });
    }
  } catch (_) {}
}

function getSyncState() {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      return wx.getStorageSync(SYNC_KEY) || { state: 'idle', at: 0 };
    }
  } catch (_) {}
  return { state: 'idle', at: 0 };
}

function createSyncer(opts) {
  const o = opts || {};
  const client = o.client || p2Client;
  const store = o.store;
  const taskStore = o.taskStore;
  const homeStore = o.homeStore;

  function visibleUnionId() {
    if (o.unionId) return Promise.resolve(o.unionId);
    if (store && typeof store.getSession === 'function') {
      return Promise.resolve(store.getSession()).then(function (s) {
        return (s && (s.unionId || (s.user && s.user.unionId))) || '';
      }).catch(function () { return ''; });
    }
    return Promise.resolve('');
  }

  /** 首次绑定存量回填：端上一次读取可见任务与家藏，全量上报。 */
  function syncFull() {
    return visibleUnionId().then(function (unionId) {
      if (!unionId) return { ok: false, error: 'no unionId' };
      setSyncState('syncing');
      const ctx = store && typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      const familyId = String(ctx.familyId || '');
      // 仅主家庭上下文允许全量回填；否则会把别家记录打上主家庭标签并先清空主家庭镜像
      if (!familyId || familyId !== primaryFamilyId(ctx)) {
        return { ok: false, error: 'non-primary family skipped' };
      }
      const tasksP = taskStore && typeof taskStore.list === 'function'
        ? Promise.resolve(taskStore.list()).then(function (r) { return ((r && r.data) || []).filter(function (t) { return String((t && t.familyId) || familyId) === familyId; }); }).catch(function () { return []; })
        : Promise.resolve([]);
      const homeP = homeStore && typeof homeStore.list === 'function'
        ? Promise.resolve(homeStore.list()).then(function (r) { return ((r && r.data) || []).filter(function (h) { return String((h && h.familyId) || '') === familyId; }); }).catch(function () { return []; })
        : Promise.resolve([]);
      return Promise.all([tasksP, homeP]).then(function (arr) {
        const records = buildSyncPayload({ tasks: arr[0], homeItems: arr[1], familyId: familyId });
        return client.syncMirror(unionId, records, true);
      }).then(function (res) {
        setSyncState(res && res.ok ? 'done' : 'failed');
        return res;
      }).catch(function (e) {
        setSyncState('failed');
        return { ok: false, error: String(e && e.message || e) };
      });
    });
  }

  /**
   * 增量同步：由云库写入成功后调用，覆盖增/改/删/完成/改期/回收站/权限变更。
   * @param {'task'|'homeItem'} kind
   * @param {object} record 当前对象；删除时仅传 { id, familyId }
   */
  function syncChange(kind, record) {
    return visibleUnionId().then(function (unionId) {
      if (!unionId || !record || !record.id) return { ok: false, error: 'missing params' };
      const ctx = store && typeof store.getFamilyContext === 'function' ? (store.getFamilyContext() || {}) : {};
      const curFamilyId = String(ctx.familyId || '');
      const familyId = String(record.familyId || curFamilyId || '');
      // 只同步主家庭上下文中的本家记录，杜绝跨家串入镜像
      if (curFamilyId && curFamilyId !== primaryFamilyId(ctx)) return { ok: false, error: 'non-primary family skipped' };
      if (familyId && curFamilyId && familyId !== curFamilyId) return { ok: false, error: 'cross-family record skipped' };
      const mapped = kind === 'homeItem'
        ? mapHomeItemToMirror(record, familyId)
        : mapTaskToMirror(record, familyId);
      if (!mapped) return { ok: false, error: 'invalid record' };
      setSyncState('syncing');
      return client.syncMirror(unionId, [mapped], false).then(function (res) {
        setSyncState(res && res.ok ? 'done' : 'failed');
        return res;
      }).catch(function (e) {
        setSyncState('failed');
        return { ok: false, error: String(e && e.message || e) };
      });
    });
  }

  return { syncFull: syncFull, syncChange: syncChange };
}

/** 写操作后增量同步（防御式，关闭时零开销）。 */
function notifyChange(kind, record, op) {
  if (!module.exports.SYNC_ENABLED || !record) return Promise.resolve({ ok: false, skipped: true });
  return createSyncer().syncChange(kind, op === 'remove'
    ? Object.assign({}, record, { deletedAt: Date.now() })
    : record);
}

/**
 * 包装 store 的 create/update/remove，覆盖增 / 改 / 删 / 完成 / 改期 / 回收站 / 权限变更。
 * 仅在 Promise 成功且无 error 时触发镜像同步，绝不改变原返回值。
 */
function wrapStore(storeObj, kind) {
  if (!storeObj || storeObj.__p2Wrapped) return storeObj;
  ['create', 'update', 'remove'].forEach(function (fn) {
    if (typeof storeObj[fn] !== 'function') return;
    const orig = storeObj[fn];
    storeObj[fn] = function () {
      const args = Array.prototype.slice.call(arguments);
      const res = orig.apply(this, args);
      if (!res || typeof res.then !== 'function') return res;
      return res.then(function (r) {
        if (r && !r.error) {
          const rec = r.data && !Array.isArray(r.data) && r.data.id != null
            ? r.data
            : (r.data && r.data.removed ? Object.assign({ id: args[0] }, r.data) : null);
          if (rec) notifyChange(kind, rec, fn);
        }
        return r;
      });
    };
  });
  storeObj.__p2Wrapped = true;
  return storeObj;
}

module.exports = {
  SYNC_ENABLED: SYNC_ENABLED,
  mapTaskToMirror: mapTaskToMirror,
  mapHomeItemToMirror: mapHomeItemToMirror,
  buildSyncPayload: buildSyncPayload,
  setSyncState: setSyncState,
  getSyncState: getSyncState,
  createSyncer: createSyncer,
  notifyChange: notifyChange,
  wrapStore: wrapStore
};
