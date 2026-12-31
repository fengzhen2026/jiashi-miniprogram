// 家序 · 云端数据层
// 与 utils/store.js 保持相同的调用签名，页面层切换只需替换 require 路径。
// 所有用户数据读写都经过 Auth gate；owner_id 由数据库 DEFAULT auth.uid() 填充，前端不传。

const { cloud } = require('./cloud');
const localStore = require('./local-store');
const avatar = require('./avatar');
const avatarCache = require('./avatar-cache');
// 提醒分发（P0）：纯函数模块，负责 remind_json 的生成/联动/解析。
const remind = require('./remind');
// 周期规则引擎：repeat_rule 列升级为 JSON 字符串，旧中文词兼容降级
const repeatEngine = require('./repeat');

const fkeys = require('./family-keys');
const nameKit = require('./family-name-kit');
const FAMILY_KEY = fkeys.FAMILY_KEY;
const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '请先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  NOT_FOUND: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '没有保存成功，这条记录可能已被删除或无权修改' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '没有可提交的字段' },
};

// 成员底色板：按 owner_id 稳定哈希取色，不依赖云端返回顺序。
// 原实现按数组下标分配，而 select('*') 无稳定排序：成员增减或查询顺序变化会让同一个人的底色漂移，
// 首页/跟进页上线头像后用户靠颜色认人，漂移会造成误认。
const MEMBER_COLORS = ['#3157d5', '#137a54', '#6941c6', '#b45309', '#0e7490', '#be123c'];
function memberColor(id) {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return MEMBER_COLORS[h % MEMBER_COLORS.length];
}

function fail(msg) {
  return { data: null, error: { code: 'CLIENT_EXCEPTION', message: (msg && msg.message) || String(msg) } };
}
function safe(promise) {
  return promise.then(function (r) { return r; }).catch(function (e) { return fail(e); });
}

function normalizeTitle(v) {
  return String(v || '').trim().replace(/\s+/g, ' ');
}

// ---------- 会话与家庭上下文 ----------
// 静默重登兜底：wx.login 拿 code 换会话无需用户授权，会话失效时自动恢复。
// 并发锁避免 14 处 requireIdentity 同时重登；冷却避免失败后无限重试。
const LOGIN_GUARD_KEY = 'jiashi_login_guard_v1';
const SILENT_RETRY_COOLDOWN = 10000;
let _silentLoginPromise = null;
let _lastSilentLoginAt = 0;

function silentLogin() {
  // 主动退出后不重登，尊重用户退出意图
  try {
    if (wx.getStorageSync(LOGIN_GUARD_KEY) === 'manual') return Promise.resolve(null);
  } catch (e) {}
  if (Date.now() - _lastSilentLoginAt < SILENT_RETRY_COOLDOWN) return Promise.resolve(null);
  if (_silentLoginPromise) return _silentLoginPromise;

  _lastSilentLoginAt = Date.now();
  _silentLoginPromise = new Promise(function (resolve) {
    try {
      if (typeof wx === 'undefined' || typeof wx.login !== 'function') { resolve(null); return; }
      wx.login({
        success: function (res) {
          if (!res || !res.code) { resolve(null); return; }
          let appid = '';
          try { appid = wx.getAccountInfoSync().miniProgram.appId; } catch (e) {}
          if (!appid) { resolve(null); return; }
          cloud.auth.signInWithWechat(res.code, appid).then(function (r) {
            resolve(r && !r.error && r.data ? r.data : null);
          }).catch(function () { resolve(null); });
        },
        fail: function () { resolve(null); },
      });
    } catch (e) {
      resolve(null);
    }
  }).then(function (session) {
    _silentLoginPromise = null;
    return session;
  });
  return _silentLoginPromise;
}

// 被身份守卫踢到 setup 时消费此标记：已静默恢复则无感回首页
function takeLoginGuard() {
  try {
    if (wx.getStorageSync(LOGIN_GUARD_KEY) === 'silent') {
      wx.removeStorageSync(LOGIN_GUARD_KEY);
      return true;
    }
  } catch (e) {}
  return false;
}

function getSession() {
  return cloud.auth.getSession().then(function (r) {
    const session = r && !r.error && r.data ? r.data : null;
    if (session) {
      // 会话有效（含静默重登刚恢复）→ 清除守卫标记
      try { wx.removeStorageSync(LOGIN_GUARD_KEY); } catch (e) {}
      return session;
    }
    return silentLogin();
  });
}

function requireIdentity() {
  return getSession().then(function (session) {
    if (!session) return { session: null, error: ERR.NO_SESSION };
    const ctx = getFamilyContext();
    if (!ctx || !ctx.familyId) return { session: session, error: ERR.NO_FAMILY };
    return { session: session, familyId: ctx.familyId, error: null };
  });
}

function getFamilyContext() {
  return fkeys.readCtx();
}
function setFamilyContext(ctx) {
  fkeys.updateCurrent(ctx);
}
function clearFamilyContext() {
  fkeys.clearAll();
}

// 创建家庭：RPC 内部同时建成员记录；display 是创建者在本家庭的称呼。
// 多家庭下是「追加并切换」，FAMILY_KEY 与 FAMILY_LIST_KEY 原子同批写。
function createFamily(name, inviteCode, display, familyIcon) {
  const famName = normalizeTitle(name);
  const who = normalizeTitle(display) || '管理员';
  if (!famName || Array.from(famName).length > 20) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_FAMILY_NAME', message: '家庭名需为 1–20 个字' } });
  }
  if (Array.from(who).length > 12) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_NAME', message: '称呼需为 1–12 个字' } });
  }
  const rawIcon = familyIcon == null ? '' : String(familyIcon);
  const icon = nameKit.iconOrDefault(rawIcon);
  if (rawIcon !== '' && icon === '') {
    return Promise.resolve({ data: null, error: { code: 'INVALID_ICON', message: '徽章不在可选范围内' } });
  }
  return safe(cloud.database.rpc('create_family', {
    family_name: famName,
    family_invite_code: inviteCode,
    display: who,
  }).then(function (r) {
    if (r.error) return { data: null, error: r.error };
    // 独立 RPC 落徽章；失败不回滚已建家庭，ctx 徽章回退空串由首字色块兜底
    const iconDone = icon
      ? safe(cloud.database.rpc('set_family_icon', { p_family_id: r.data, p_icon: icon }))
          .then(function (ir) { return (ir && !ir.error) ? nameKit.iconOrDefault(ir.data) : ''; })
          .catch(function () { return ''; })
      : Promise.resolve('');
    return Promise.all([getSession(), iconDone]).then(function (pair) {
      const session = pair[0];
      const savedIcon = pair[1];
      const ctx = {
        familyId: r.data,
        inviteCode: inviteCode,
        familyName: famName,
        familyIcon: savedIcon,
        meId: session ? session.user.id : '',
        meName: who,
        role: '管理员',
      };
      fkeys.commitFamily(ctx, { role: '管理员', displayName: who, memberCount: 1 });
      return { data: ctx, error: null };
    });
  }));
}

// 用邀请码加入家庭：meName/role 以本家 family_members.display_name 为准，不拿微信昵称跨家复用。
function joinFamily(inviteCode, displayName) {
  return safe(cloud.database.rpc('join_family', {
    invite: inviteCode,
    display: displayName || '家人',
  }).then(function (r) {
    if (r.error) return { data: null, error: r.error };
    return getSession().then(function (session) {
      const uid = session ? session.user.id : '';
      // 家庭名以云端档案为准（families_read RLS 允许成员读）；查询失败才退回默认名。
      return safe(cloud.database.from('families')
        .select('invite_code, name, family_icon')
        .eq('id', r.data)
        .limit(1)
        .then(function (fr) {
          const famArr = (fr && !fr.error && Array.isArray(fr.data)) ? fr.data : [];
          const row = famArr.filter(function (x) {
            return x && (x.id == null || String(x.id) === String(r.data));
          })[0] || null;
          return safe(cloud.database.from('family_members')
            .select('display_name, role')
            .eq('family_id', r.data)
            .eq('owner_id', uid)
            .limit(1)
            .then(function (mr) {
              const me = mr && !mr.error && Array.isArray(mr.data)
                ? mr.data.filter(function (x) {
                    return x && (x.family_id == null || String(x.family_id) === String(r.data))
                      && (!x.owner_id || (uid && String(x.owner_id) === String(uid)));
                  })[0]
                : null;
              const who = (me && me.display_name) || (session && session.user.name) || displayName || '家人';
              const role = (me && (me.role === 'admin' ? '管理员' : '成员')) || '成员';
              const ctx = {
                familyId: r.data,
                inviteCode: (row && row.invite_code) || inviteCode,
                familyName: row && row.name ? row.name : '我们的家',
                familyIcon: nameKit.iconOrDefault(row && row.family_icon),
                meId: uid,
                meName: who,
                role: role,
              };
              fkeys.commitFamily(ctx, { role: role, displayName: who });
              return { data: ctx, error: null };
            }));
        }));
    });
  }));
}

// 冷启动从云端恢复我所属的全部家庭；本地为空且 ≥2 家时强制选一次，不静默进任一家。
// 返回 { data: ctx|null, error, families: [...] }；families 供强制选家页与 join 页消费。
function restoreFamily() {
  return getSession().then(function (session) {
    if (!session) return { data: null, error: ERR.NO_SESSION, families: [] };
    const uid = session.user.id;
    return safe(Promise.all([
      cloud.database.from('family_members').select('*').eq('owner_id', uid),
      cloud.database.from('families').select('id, name, invite_code, family_icon'),
    ]).then(function (pair) {
      const mr = pair[0], fr = pair[1];
      if (mr && mr.error) return { data: null, error: mr.error, families: [] };
      const allRows = (mr && Array.isArray(mr.data)) ? mr.data : [];
      // 双层防御：服务端 .eq('owner_id', uid) + 客户端过滤，避免任何行级串号
      const rows = allRows.filter(function (m) {
        return m && (!m.owner_id || String(m.owner_id) === String(uid));
      });
      if (!rows.length) {
        fkeys.writeList([]);
        return { data: null, error: ERR.NO_FAMILY, families: [] };
      }
      const famRows = (fr && !fr.error && Array.isArray(fr.data)) ? fr.data : [];
      const famById = {};
      famRows.forEach(function (f) { if (f && f.id != null) famById[String(f.id)] = f; });
      // 成员数按全量行统计（含虚拟占位与其他成员）；所属家庭仍只取本人行
      const countByFam = {};
      allRows.forEach(function (m) {
        const k = String(m.family_id);
        countByFam[k] = (countByFam[k] || 0) + 1;
      });
      const known = {};
      fkeys.readList().forEach(function (x) { if (x && x.familyId != null) known[String(x.familyId)] = x; });
      const now = Date.now();
      const families = rows.filter(function (m) { return m && m.family_id != null; }).map(function (m) {
        const fid = String(m.family_id);
        const f = famById[fid] || {};
        const prev = known[fid] || {};
        return fkeys.listEntry({
          familyId: m.family_id,
          familyName: f.name || prev.familyName || '',
          familyIcon: nameKit.iconOrDefault(f.family_icon || prev.familyIcon),
          inviteCode: f.invite_code || prev.inviteCode || '',
          meId: uid,
          meName: m.display_name || prev.meName || '',
          displayName: m.display_name || prev.displayName || '',
          role: m.role === 'admin' ? '管理员' : '成员',
          memberCount: countByFam[fid] || 1,
          joinedAt: prev.joinedAt || now,
          lastUsedAt: prev.lastUsedAt || 0,
        });
      });
      families.sort(function (a, b) { return (b.lastUsedAt || 0) - (a.lastUsedAt || 0); });
      fkeys.writeList(families);

      const cur = getFamilyContext() || {};
      const keep = families.filter(function (x) { return fkeys.sameFamily(x.familyId, cur.familyId); })[0];
      if (keep) {
        const ctx = {
          familyId: keep.familyId, familyName: keep.familyName, familyIcon: keep.familyIcon, inviteCode: keep.inviteCode,
          meId: uid, meName: keep.meName, role: keep.role,
        };
        fkeys.updateCurrent(ctx);
        return { data: ctx, error: null, families: families };
      }
      if (families.length === 1) {
        const only = families[0];
        const ctx = {
          familyId: only.familyId, familyName: only.familyName, familyIcon: only.familyIcon, inviteCode: only.inviteCode,
          meId: uid, meName: only.meName, role: only.role,
        };
        fkeys.commitFamily(ctx, { role: only.role, displayName: only.meName, memberCount: only.memberCount, joinedAt: only.joinedAt });
        return { data: ctx, error: null, families: families };
      }
      if (families.length > 1) {
        // 不写 FAMILY_KEY：让启动层弹出选家页，避免静默进入其中一家
        return {
          data: null,
          error: { code: 'NEED_FAMILY_SELECT', message: '请选择要进入的家庭' },
          families: families,
        };
      }
      return { data: null, error: ERR.NO_FAMILY, families: [] };
    }));
  });
}

// 当前切家代数：页面发起异步请求时记录，回调返回时不等即丢弃，防旧家数据闪现
function getFamilyEpoch() { return fkeys.currentEpoch(); }

// 本机已知的我所属家庭列表（按最近使用倒序）
function getFamilyList() {
  const list = fkeys.readList();
  const cur = getFamilyContext();
  if (!list.length && cur && cur.familyId) return [fkeys.listEntry(cur)];
  return list;
}

// 切家后后台静默回查云端家庭名/邀请码/本人称呼，纠正其他设备改名造成的本地缓存滞后。
// 列表对应项始终更新；FAMILY_KEY 仅在 epoch 与 familyId 均未再变时更新，防覆盖后续切家。
function refreshFamilyProfileAsync(fid, epochAtSwitch) {
  getSession().then(function (session) {
    if (!session || !session.user || !session.user.id) return null;
    const uid = session.user.id;
    return Promise.all([
      safe(cloud.database.from('families').select('id, name, invite_code, family_icon').eq('id', fid).limit(1)),
      safe(cloud.database.from('family_members').select('family_id, owner_id, display_name, role').eq('family_id', fid).eq('owner_id', uid).limit(1)),
    ]).then(function (pair) {
      const fr = pair[0], mr = pair[1];
      const fRow = (fr && !fr.error && Array.isArray(fr.data))
        ? fr.data.filter(function (x) { return x && fkeys.sameFamily(x.id, fid); })[0] : null;
      const mRow = (mr && !mr.error && Array.isArray(mr.data))
        ? mr.data.filter(function (m) {
            return m && (!m.owner_id || String(m.owner_id) === String(uid))
              && (m.family_id == null || fkeys.sameFamily(m.family_id, fid));
          })[0] : null;
      const patch = {};
      if (fRow && fRow.name) { patch.familyName = fRow.name; }
      if (fRow && fRow.invite_code) { patch.inviteCode = fRow.invite_code; }
      // 允许空串复位（他机取消徽章时本机同步回色块兜底）
      if (fRow) { patch.familyIcon = nameKit.iconOrDefault(fRow.family_icon); }
      if (mRow && mRow.display_name) {
        patch.meName = mRow.display_name;
        patch.role = mRow.role === 'admin' ? '管理员' : '成员';
      }
      if (patch.familyName === undefined && patch.inviteCode === undefined
        && patch.familyIcon === undefined && patch.meName === undefined) return;
      fkeys.updateListEntry(fid, patch);
      const cur = getFamilyContext() || {};
      if (fkeys.currentEpoch() !== epochAtSwitch || !fkeys.sameFamily(cur.familyId, fid)) return;
      const next = Object.assign({}, cur, patch);
      fkeys.updateCurrent(next);
    }).catch(function () {});
  }).catch(function () {});
}

// 显式切换到指定家庭：刷新 ctx（家庭名/邀请码/本家称呼/角色）并 bump epoch
function switchFamily(familyId) {
  if (familyId == null || String(familyId) === '') {
    return Promise.resolve({ data: null, error: ERR.NO_FAMILY });
  }
  let entry = getFamilyList().filter(function (x) { return fkeys.sameFamily(x.familyId, familyId); })[0];
  const done = function (e) {
    if (!e) return { data: null, error: ERR.NO_FAMILY };
    const ctx = {
      familyId: e.familyId, familyName: e.familyName || '我们的家', familyIcon: e.familyIcon || '',
      inviteCode: e.inviteCode || '',
      meId: e.meId || '', meName: e.meName || '我', role: e.role || '',
    };
    const epoch = fkeys.commitFamily(ctx, { role: e.role, displayName: e.meName, memberCount: e.memberCount, joinedAt: e.joinedAt });
    refreshFamilyProfileAsync(ctx.familyId, epoch);
    return { data: ctx, error: null };
  };
  if (entry) return Promise.resolve(done(entry));
  return restoreFamily().then(function (r) {
    entry = (r.families || []).filter(function (x) { return fkeys.sameFamily(x.familyId, familyId); })[0];
    return done(entry);
  });
}

// 修改当前家庭名（仅本家创建者；云端 rename_family 带 p_family_id 校验 owner）
// 可选第二参数 familyIcon：传 '' 表示复位为色块，不传则保持原徽章不变
function renameFamily(newName, familyIcon) {
  const name = normalizeTitle(newName);
  // 按 Unicode 码点计字（Array.from），与 SQL CHAR_LENGTH 对齐，避免 emoji 按 UTF-16 length 算 2 被误拦
  if (!name || Array.from(name).length > 20) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_NAME', message: '家庭名需为 1–20 个字' } });
  }
  const hasIcon = familyIcon !== undefined;
  const rawIcon = hasIcon ? (familyIcon == null ? '' : String(familyIcon)) : '';
  const icon = nameKit.iconOrDefault(rawIcon);
  if (hasIcon && rawIcon !== '' && icon === '') {
    return Promise.resolve({ data: null, error: { code: 'INVALID_ICON', message: '徽章不在可选范围内' } });
  }
  const ctx = getFamilyContext() || {};
  if (!ctx.familyId) return Promise.resolve({ data: null, error: ERR.NO_FAMILY });
  const epoch = fkeys.currentEpoch();
  const fid = ctx.familyId;
  return safe(cloud.database.rpc('rename_family', {
    p_family_id: fid,
    p_new_name: name,
  }).then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const stale = function () {
      return { data: hasIcon ? { familyName: name, familyIcon: icon } : { familyName: name }, error: null, stale: true };
    };
    const finish = function (savedIcon, iconError) {
      const cur = getFamilyContext() || {};
      if (fkeys.currentEpoch() !== epoch || !fkeys.sameFamily(cur.familyId, fid)) return stale();
      cur.familyName = name;
      if (hasIcon) cur.familyIcon = savedIcon;
      fkeys.updateCurrent(cur);
      const data = hasIcon ? { familyName: name, familyIcon: savedIcon } : { familyName: name };
      return { data: data, error: iconError || null };
    };
    if (hasIcon && icon !== (ctx.familyIcon || '')) {
      return safe(cloud.database.rpc('set_family_icon', { p_family_id: fid, p_icon: icon })).then(function (ir) {
        if (ir && ir.error) return finish(ctx.familyIcon || '', ir.error);
        return finish(nameKit.iconOrDefault(ir && ir.data), null);
      }).catch(function (e) { return finish(ctx.familyIcon || '', e); });
    }
    return finish(hasIcon ? icon : undefined, null);
  }));
}

// 独立修改当前家庭徽章（'' 复位为色块）；回包校验 epoch 防切家串写
function setFamilyIcon(icon) {
  const raw = icon == null ? '' : String(icon);
  const valid = nameKit.iconOrDefault(raw);
  if (raw !== '' && valid === '') {
    return Promise.resolve({ data: null, error: { code: 'INVALID_ICON', message: '徽章不在可选范围内' } });
  }
  const ctx = getFamilyContext() || {};
  if (!ctx.familyId) return Promise.resolve({ data: null, error: ERR.NO_FAMILY });
  const epoch = fkeys.currentEpoch();
  const fid = ctx.familyId;
  return safe(cloud.database.rpc('set_family_icon', { p_family_id: fid, p_icon: valid }).then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const cur = getFamilyContext() || {};
    if (fkeys.currentEpoch() !== epoch || !fkeys.sameFamily(cur.familyId, fid)) {
      return { data: null, error: null, stale: true };
    }
    cur.familyIcon = valid;
    fkeys.updateCurrent(cur);
    return { data: { familyIcon: valid }, error: null };
  }));
}

// ---------- 行映射 ----------
// 视图分组按「当前登录用户」动态计算，不依赖存储字段：
// 同一件事务对妈妈是「等他人」，对爷爷是「待我处理」，一个字段装不下两种视角。
// 存储里的 view_type 仅保留 follow_up 这种人工标记，其余一律重算。
function viewerViewType(row, meId) {
  if (row.state === 'done') return 'done';
  if (row.view_type === 'follow_up') return 'follow_up';
  const assigneeId = row.assignee_id || '';
  if (!assigneeId) return 'todo'; // 无人接：任何人可接，归入我的待办
  return assigneeId === meId ? 'todo' : 'wait_other';
}

function rowToTask(row) {
  const ctx = getFamilyContext() || {};
  const meId = ctx.meId || '';
  const assigneeId = row.assignee_id || '';
  const meta = (row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta)) ? row.meta : {};
  return {
    id: String(row.id),
    title: row.title || '',
    note: row.note || '',
    location: row.location || '',
    assignee: row.assignee_name || '',
    assigneeId: assigneeId,
    isMine: !!assigneeId && assigneeId === meId,
    isCreator: (row.owner_id || '') === meId,
    visibility: row.visibility || 'core_family',
    viewType: viewerViewType(row, meId),
    state: row.state || 'pending',
    dueAt: row.due_at || 0,
    trip: row.trip && typeof row.trip === 'object' ? row.trip : null,
    tripDate: row.trip_date || 0,
    tripWeatherOff: !!(row.trip && row.trip.weatherOff),
    kind: row.kind || '',
    meta: meta,
    sourceId: row.source_id || '',
    sourceSeq: Number(row.source_seq) || 0,
    // 生日事实平铺到顶层：首页月历投影（index.js _taskDaysInMonth）按顶层 calendarType/lunarMonth 读取
    calendarType: meta.calendarType === 'lunar' ? 'lunar' : 'solar',
    lunarMonth: Number(meta.lunarMonth) || 0,
    lunarDay: Number(meta.lunarDay) || 0,
    isLeapMonth: !!meta.isLeapMonth,
    relation: meta.relation || '',
    advanceDays: Number(meta.advanceDays) || 0,
    repeat: repeatTextOfRow(row),
    // 结构化周期规则（JSON 串）与幂等键；旧行 repeat_rule 为中文词时 repeatRule 为空，读取方按 repeat 降级
    repeatRule: isJsonRule(row.repeat_rule) ? row.repeat_rule : '',
    seriesId: seriesIdOfRow(row),
    periodKey: row.period_key || '',
    remind: remind.parseRemindJson(row.remind_json),
    rawText: row.raw_text || '',
    logs: Array.isArray(row.logs) ? row.logs : [],
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    createdAt: row.created_at ? Date.parse(row.created_at) : 0,
    updatedAt: row.updated_at ? Date.parse(row.updated_at) : 0,
    // 完成时间（毫秒，done_at 列）：重新打开 / 改回其它状态时清 0；旧库未迁移时读不到按 0 兜底
    doneAt: Number(row.done_at) || 0,
    deletedAt: Number(row.deleted_at) || 0,
  };
}

// 回收站：软删除标记保留 30 天，过期视为不可恢复。
const RECYCLE_DAYS = 30;
function recycleCutoff() { return Date.now() - RECYCLE_DAYS * 86400000; }
// ---------- 周期规则与幂等键（repeat_rule 兼容 JSON / 旧中文词） ----------
function isJsonRule(v) {
  return typeof v === 'string' && v.charAt(0) === '{';
}
// 展示与旧逻辑使用的周期中文词：JSON 规则转回「每月/每季度」，旧行原样返回
function repeatTextOfRow(row) {
  const raw = (row && row.repeat_rule) || '';
  if (!isJsonRule(raw)) return raw;
  try {
    const rule = repeatEngine.parseRepeatRule(raw, row.due_at || 0);
    return repeatEngine.textOfRule(rule) || '';
  } catch (e) { return ''; }
}
// seriesId 取 period_key 前缀（首个期任务创建时生成）；老数据为空，由使用方回落任务 id
function seriesIdOfRow(row) {
  const pk = (row && row.period_key) || '';
  if (pk && pk.indexOf(':') > 0) return pk.slice(0, pk.indexOf(':'));
  return '';
}
function isUniqueViolation(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || err.hint || '');
  return code === '23505' || /duplicate key|unique constraint|period_key/i.test(msg);
}
// 迁移 SQL 未执行时的兜底：列不存在 → 去掉 period_key 重试，不阻断主流程
function isMissingColumnError(err, col) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || err.hint || '');
  if (!col || msg.indexOf(col) < 0) return false;
  return code === '42703' || code === 'PGRST204' || /column|schema cache|does not exist/i.test(msg);
}

// 任务新增列：云库未迁移时逐列降级重试，不阻断任务保存/修改（档案 4 列 + 完成时间 done_at）
const ARCHIVE_COLS = ['meta', 'kind', 'source_id', 'source_seq', 'done_at'];
function missingArchiveCol(err, row) {
  if (!row) return '';
  for (var i = 0; i < ARCHIVE_COLS.length; i++) {
    var c = ARCHIVE_COLS[i];
    if (Object.prototype.hasOwnProperty.call(row, c) && isMissingColumnError(err, c)) return c;
  }
  return '';
}
// 生日元数据：优先 payload.meta；兼容只传顶层生日字段的调用方（collect / local-store 同构）
function pickTaskMeta(payload) {
  if (payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)) return payload.meta;
  if (payload.kind === 'birthday' || payload.calendarType || payload.lunarMonth) {
    return {
      relation: payload.relation || '',
      calendarType: payload.calendarType === 'lunar' ? 'lunar' : 'solar',
      lunarMonth: Number(payload.lunarMonth) || 0,
      lunarDay: Number(payload.lunarDay) || 0,
      isLeapMonth: !!payload.isLeapMonth,
      advanceDays: Number(payload.advanceDays) || 0,
    };
  }
  return {};
}

function taskToRow(payload, ctx) {
  // 微信会话里没有显示名，创建者名取家庭上下文里的本地显示名（加入家庭时填写）。
  const fctx = getFamilyContext() || {};
  const row = {
    title: payload.title,
    note: payload.note || '',
    location: payload.location || '',
    assignee_name: payload.assignee || '',
    assignee_id: payload.assigneeId || '',
    visibility: payload.visibility || 'core_family',
    // 仅保留 follow_up 这一人工标记，其余分组由 rowToTask 按查看者重算。
    view_type: payload.viewType === 'follow_up' ? 'follow_up' : 'todo',
    state: payload.state || 'pending',
    due_at: payload.dueAt || 0,
    // 目的地天气只需两列；weatherOff 随 trip 对象一并落 jsonb，不另加列。
    trip: payload.trip && typeof payload.trip === 'object'
      ? Object.assign({}, payload.trip, { weatherOff: !!payload.tripWeatherOff })
      : null,
    trip_date: payload.tripDate || 0,
    // 周期规则：新数据写 JSON 字符串；调用方只给中文词时保持旧格式（读取端双向兼容）
    repeat_rule: (payload.repeatRule && typeof payload.repeatRule === 'string')
      ? payload.repeatRule
      : (payload.repeatRule && typeof payload.repeatRule === 'object'
        ? JSON.stringify(payload.repeatRule)
        : (payload.repeat || '')),
    // 周期幂等键（seriesId:token），独立列供部分唯一索引约束；非周期任务空串不参与唯一约束
    period_key: payload.periodKey || '',
    // 提醒结构随行存储（TEXT/空串）：创建时有 dueAt 自动按场景模板初始化，见 remind.initRemindJsonForCreate
    remind_json: remind.initRemindJsonForCreate(payload),
    raw_text: payload.rawText || '',
    // 家庭档案 P0：任务类型键 + 扩展元数据（生日事实）；source_* 为 P1 派生待办预留，P0 留空
    kind: payload.kind || '',
    meta: pickTaskMeta(payload),
    source_id: payload.sourceId || '',
    source_seq: Number(payload.sourceSeq) || 0,
    owner_name: fctx.meName || (ctx && ctx.meName) || null,
    logs: [],
  };
  // 完成时间（done_at，毫秒）：只有已完成才写列，避免普通新任务给未迁移库多一次列探测
  if (payload.doneAt || payload.state === 'done') row.done_at = Number(payload.doneAt) || Date.now();
  return row;
}

// 统一 trip 补丁：页面可能只传 top-level tripWeatherOff，也可能传整个 trip 对象。
// 真相存在 jsonb.trip.weatherOff，必须在写入前合并，否则「关闭后再开启」会失效。
function applyTripPatch(row, patch) {
  if (patch.trip === undefined && patch.tripWeatherOff === undefined) return;
  const trip = patch.trip !== undefined
    ? (patch.trip && typeof patch.trip === 'object' ? Object.assign({}, patch.trip) : {})
    : (row.trip && typeof row.trip === 'object' ? Object.assign({}, row.trip) : {});
  if (patch.tripWeatherOff !== undefined) trip.weatherOff = !!patch.tripWeatherOff;
  row.trip = Object.keys(trip).length ? trip : null;
}

// ---------- 相似匹配（从当前家庭的事务里查） ----------
function findSimilar(title, dueAt, visibility) {
  const target = normalizeTitle(title);
  if (!target) return Promise.resolve([]);
  const ctx = getFamilyContext();
  if (!ctx || !ctx.familyId) return Promise.resolve([]);
  const windowMs = 2 * 86400000;
  return safe(cloud.database.from('tasks')
    .select('*')
    .eq('family_id', ctx.familyId)
    .eq('deleted_at', 0)
    .neq('state', 'done')
    .then(function (r) {
      if (r.error || !r.data) return [];
      return r.data.filter(function (row) {
        // 只与同可见范围的事务比对：避免把他人私密条目当作重复提示暴露出来。
        if (visibility && row.visibility && row.visibility !== visibility) return false;
        const t2 = normalizeTitle(row.title);
        const same = t2 === target;
        const contained = target.length >= 2 && t2.length >= 2 &&
          (t2.indexOf(target) !== -1 || target.indexOf(t2) !== -1);
        if (!same && !contained) return false;
        if (row.due_at && dueAt && Math.abs(row.due_at - dueAt) > windowMs) return false;
        return true;
      }).map(rowToTask);
    }));
}

// ---------- 家庭上下文辅助 ----------
// 负责人只拿到名字时，反查该名字对应的真实成员 uid；查不到返回空串（表示「家庭外的人」）。
function findMemberByName(name) {
  const ctx = getFamilyContext();
  const target = normalizeTitle(name);
  if (!ctx || !ctx.familyId || !target) return Promise.resolve('');
  return safe(cloud.database.from('family_members')
    .select('owner_id, display_name')
    .eq('family_id', ctx.familyId)
    .then(function (r) {
      if (r.error || !r.data) return '';
      const hit = r.data.filter(function (m) {
        return normalizeTitle(m.display_name) === target;
      })[0];
      return hit ? hit.owner_id : '';
    }));
}

// 从原话或标题中抽取人物。原话优先，避免标题清洗后残留动作词导致漏抽。
// 兼容「接冯舒雅，」「接冯舒雅 接」「送朵朵放学」等写法，并排除「接送孩子」这类泛称。
// 「带xx」易把物品误判成人名（如「带手提电脑」→「手提电脑」）：常见物品词一律不作为人物沉淀
const PERSON_ITEM_EXCLUDE_RE = /电脑|手机|钥匙|雨伞|水杯|水壶|书包|背包|充电|耳机|手提|平板|遥控|口罩|纸巾|衣服|外套|鞋子|牛奶|零食|玩具|绘本|药品/;
function extractMemoryPerson(text) {
  const source = normalizeTitle(text);
  if (!source) return '';
  // 「带上xx」的「带」是介词引导而非接送人，用 (?!上) 排除
  const re = /(?:接|送|陪|带(?!上))\s*([\u4e00-\u9fa5]{2,4}?)(?=放学|上学|下课|回家|去|到|，|,|。|\s|$)/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const prev = source.charAt(m.index - 1);
    const name = m[1];
    if (prev && '接送陪带'.indexOf(prev) !== -1) continue;
    if (/^[接送陪带]/.test(name)) continue;
    if (/^(?:孩子|宝贝|小孩|老人)$/.test(name)) continue;
    if (PERSON_ITEM_EXCLUDE_RE.test(name)) continue;
    return name;
  }
  return '';
}

// 从事务里沉淀长期记忆：地点直接落库，人物用「接/送/陪/带 + 人名」的模式抽取。
// 只做新增去重，不改他人记录（memories 的 update 策略限定创建者）。
function learnFromPayload(payload) {
  const ctx = getFamilyContext();
  if (!ctx || !ctx.familyId) return Promise.resolve(null);
  const items = [];
  const place = normalizeTitle(payload.location);
  // 行程伪地点（「北京出发」等方位描述）不是可复用场所，沉淀会污染地点库。
  const isPseudoPlace = /出发$/.test(place) || /^(家里|路上|这里|那里)$/.test(place);
  if (place && !isPseudoPlace) {
    // 学校类地点带标签，供下次语义推断命中；儿童学校仅核心家人可见，
    // 这条约束已在解析出口落到任务 visibility，这里只做记忆侧标注。
    const schoolRe = /学校|小学|中学|幼儿园|托班/;
    const detail = schoolRe.test(place) ? '事务地点 · 学校' : '事务地点';
    items.push({ kind: 'place', name: place, detail: detail });
  }
  const person = extractMemoryPerson(payload.rawText || '') || extractMemoryPerson(payload.title || '');
  if (person) items.push({ kind: 'person', name: person, detail: '事务相关' });
  if (!items.length) return Promise.resolve(null);
  return safe(cloud.database.from('memories')
    .select('name, kind')
    .eq('family_id', ctx.familyId)
    .then(function (r) {
      const known = (r && !r.error && r.data ? r.data : []).map(function (x) {
        return x.kind + '|' + normalizeTitle(x.name);
      });
      const fresh = items.filter(function (it) {
        return known.indexOf(it.kind + '|' + it.name) === -1;
      });
      if (!fresh.length) return null;
      return cloud.database.from('memories').insert(fresh.map(function (it) {
        return {
          family_id: ctx.familyId,
          kind: it.kind,
          name: it.name,
          detail: it.detail,
          refs: 1,
        };
      }));
    }));
}

// ---------- 事务 store ----------
function createTaskStore() {
  return require('./chat-sync').wrapStore({
    list() {
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks')
          .select('*')
          .eq('family_id', ctx.familyId)
          .eq('deleted_at', 0)
          .order('created_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return { data: (r.data || []).map(rowToTask), error: null };
          }));
      });
    },

    create(payload) {
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        if (!payload || !normalizeTitle(payload.title)) {
          return { data: null, error: ERR.INVALID_PAYLOAD };
        }
        const title = normalizeTitle(payload.title);
        // 周期幂等快速路径 + 同标题判重（force 只绕同标题判重，不绕周期期次判重）
        const findByPeriodKey = function () {
          if (!payload.periodKey) return Promise.resolve(null);
          return safe(cloud.database.from('tasks')
            .select('*')
            .eq('family_id', ctx.familyId)
            .eq('period_key', payload.periodKey)
            .eq('deleted_at', 0)
            .then(function (r) {
              if (r.error || !Array.isArray(r.data) || !r.data.length) return null;
              return rowToTask(r.data[0]);
            }));
        };
        const check = function () {
          return findByPeriodKey().then(function (existing) {
            if (existing) return { conflict: true, existing: existing, periodDup: true };
            if (payload.force) return null;
            return findSimilar(title, payload.dueAt || 0, payload.visibility || '').then(function (matches) {
              return matches.length ? { conflict: true, existing: matches[0] } : null;
            });
          });
        };
        return check().then(function (c) {
          if (c && c.conflict) {
            return { data: { conflict: true, existing: c.existing, periodDup: !!c.periodDup }, error: null };
          }
          // 负责人只有名字时反查真实成员 uid，避免身份只靠字符串绑定。
          const resolve = (payload.assignee && !payload.assigneeId)
            ? findMemberByName(payload.assignee)
            : Promise.resolve(payload.assigneeId || '');
          return resolve.then(function (assigneeId) {
            const merged = Object.assign({}, payload, { title: title, assigneeId: assigneeId });
            const row = taskToRow(merged, ctx);
            row.family_id = ctx.familyId;
            const insertRow = function (rw, guard) {
              return cloud.database.from('tasks').insert(rw).select().then(function (r0) {
                if (r0 && r0.error && guard > 0) {
                  const col = (isMissingColumnError(r0.error, 'period_key') && Object.prototype.hasOwnProperty.call(rw, 'period_key'))
                    ? 'period_key' : missingArchiveCol(r0.error, rw);
                  if (col) { const rw2 = Object.assign({}, rw); delete rw2[col]; return insertRow(rw2, guard - 1); }
                }
                return r0;
              });
            };
            return safe(insertRow(row, 5).then(function (r) {
              if (r.error) {
                // 并发兜底：两台设备同时查不到并 INSERT，后者撞部分唯一索引 → 回读复用，不向用户报错
                if (isUniqueViolation(r.error) && payload.periodKey) {
                  return findByPeriodKey().then(function (existing) {
                    if (existing) return { data: { conflict: true, existing: existing, periodDup: true }, error: null };
                    return { data: null, error: r.error };
                  });
                }
                return { data: null, error: r.error };
              }
              const created = Array.isArray(r.data) ? r.data[0] : null;
              if (!created) return { data: null, error: ERR.NOT_FOUND };
              const task = rowToTask(created);
              // 新建周期任务：以本任务 id 作为 seriesId 生成 periodKey 并回写（幂等键不随金额）
              if (!task.periodKey && created.repeat_rule) {
                const pk = repeatEngine.buildPeriodKey(String(created.id), created.repeat_rule, created.due_at || 0);
                if (pk) {
                  task.periodKey = pk;
                  task.seriesId = String(created.id);
                  cloud.database.from('tasks').update({ period_key: pk })
                    .eq('id', Number(created.id)).eq('family_id', ctx.familyId)
                    .then(function () {}).catch(function () {});
                }
              }
              learnFromPayload(merged);
              return { data: task, error: null };
            }));
          });
        });
      });
    },

    update(id, patch) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const row = {};
        if (patch.title !== undefined) row.title = patch.title;
        if (patch.note !== undefined) row.note = patch.note;
        if (patch.location !== undefined) row.location = patch.location;
        if (patch.assignee !== undefined) row.assignee_name = patch.assignee;
        if (patch.assigneeId !== undefined) row.assignee_id = patch.assigneeId;
        if (patch.visibility !== undefined) row.visibility = patch.visibility;
        if (patch.viewType !== undefined) row.view_type = patch.viewType;
        if (patch.state !== undefined) row.state = patch.state;
        if (patch.dueAt !== undefined) row.due_at = patch.dueAt;
        applyTripPatch(row, patch);
        if (patch.tripDate !== undefined) row.trip_date = patch.tripDate || 0;
        if (patch.repeatRule !== undefined) row.repeat_rule = patch.repeatRule || '';
        // repeat 仅在未给结构化规则时作旧路径兼容（避免 JSON 规则被中文词覆盖）
        if (patch.repeat !== undefined && patch.repeatRule === undefined) row.repeat_rule = patch.repeat;
        if (patch.periodKey !== undefined) row.period_key = patch.periodKey || '';
        if (patch.kind !== undefined) row.kind = patch.kind || '';
        if (patch.meta !== undefined) row.meta = (patch.meta && typeof patch.meta === 'object') ? patch.meta : {};
        if (patch.sourceId !== undefined) row.source_id = patch.sourceId || '';
        if (patch.sourceSeq !== undefined) row.source_seq = Number(patch.sourceSeq) || 0;
        if (patch.logs !== undefined) row.logs = patch.logs;
        // 完成时间：显式 doneAt 优先；标记完成写当前时间；重新打开 / 改回其它状态清 0
        if (patch.doneAt !== undefined) row.done_at = Number(patch.doneAt) || 0;
        else if (patch.state === 'done') row.done_at = Date.now();
        else if (patch.state !== undefined) row.done_at = 0;
        // remind 联动：显式 patch.remind 直接落库；否则「改期→重置 pending」「完成→cancel」。
        // 需要读旧行决定联动值（cancel/reset 基于现有 remind 结构），读不到则不写该列。
        const needRemindRead = patch.remind === undefined &&
          (patch.state === 'done' || patch.dueAt !== undefined);
        row.updated_at = new Date().toISOString();
        function doUpdate() {
          const runUpdate = function (updateRow) {
            return safe(cloud.database.from('tasks').update(updateRow)
              .eq('id', Number(id))
              .eq('family_id', ctx.familyId)
              .select());
          };
          const updateWithDegrade = function (updateRow, guard) {
            return runUpdate(updateRow).then(function (r) {
              if (r && r.error && guard > 0) {
                const col = (isMissingColumnError(r.error, 'period_key') && Object.prototype.hasOwnProperty.call(updateRow, 'period_key'))
                  ? 'period_key' : missingArchiveCol(r.error, updateRow);
                if (col) { const rw2 = Object.assign({}, updateRow); delete rw2[col]; return updateWithDegrade(rw2, guard - 1); }
              }
              return r;
            });
          };
          return updateWithDegrade(row, 5).then(function (r) {
              if (r.error) return { data: null, error: r.error };
              const affected = Array.isArray(r.data) ? r.data : [];
              if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
              return { data: rowToTask(affected[0]), error: null };
            });
        }
        if (!needRemindRead) return doUpdate();
        return safe(cloud.database.from('tasks').select('*')
          .eq('id', Number(id))
          .eq('family_id', ctx.familyId)
          .then(function (r0) {
            if (!r0.error && Array.isArray(r0.data) && r0.data.length) {
              const rj = remind.patchRemindJson(r0.data[0].remind_json, patch);
              if (rj !== undefined) row.remind_json = rj;
            }
            return doUpdate();
          }));
      });
    },

    // 软删除：写 deleted_at 时间戳，30 天内可从回收站恢复。
    // 走 tasks_update 策略（家庭成员可写），不再受 tasks_delete 的 owner 限制。
    remove(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks')
          .update({ deleted_at: Date.now(), updated_at: new Date().toISOString() })
          .eq('id', Number(id))
          .eq('family_id', ctx.familyId)
          .eq('deleted_at', 0)
          .select()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            const affected = Array.isArray(r.data) ? r.data : [];
            if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
            return { data: { removed: affected.length }, error: null };
          }));
      });
    },

    // 回收站列表：仅 30 天内的软删除记录，按删除时间倒序。
    listDeleted() {
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks')
          .select('*')
          .eq('family_id', ctx.familyId)
          .gt('deleted_at', 0)
          .gte('deleted_at', recycleCutoff())
          .order('deleted_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return { data: (r.data || []).map(rowToTask), error: null };
          }));
      });
    },

    // 恢复：清空删除标记。过期记录拒绝恢复。
    restore(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        // 回收站恢复：同 period_key 的活跃任务已存在时拒绝恢复（否则唯一索引冲突且语义重复）
        const doRestore = function () {
          return safe(cloud.database.from('tasks')
            .update({ deleted_at: 0, updated_at: new Date().toISOString() })
            .eq('id', Number(id))
            .eq('family_id', ctx.familyId)
            .gte('deleted_at', recycleCutoff())
            .select()).then(function (r) {
            if (r.error) {
              if (isUniqueViolation(r.error)) {
                return { data: null, error: { code: 'PERIOD_CONFLICT', message: '同一周期已有一条进行中的事务，无法恢复这条记录' } };
              }
              return { data: null, error: r.error };
            }
            const affected = Array.isArray(r.data) ? r.data : [];
            if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
            return { data: { restored: affected.length }, error: null };
          });
        };
        return safe(cloud.database.from('tasks').select('*')
          .eq('id', Number(id))
          .eq('family_id', ctx.familyId)
          .then(function (r) {
            if (r.error || !Array.isArray(r.data) || !r.data.length) return doRestore();
            const row = r.data[0];
            const pk = row.period_key || '';
            // 家庭档案派生待办：同来源已有新的活跃派生待办时拒绝恢复，避免两条活跃重复提醒（INV-2）
            const srcGuard = function () {
              if (!row.kind || !row.source_id) return Promise.resolve(null);
              return safe(cloud.database.from('tasks').select('id, state, kind, source_id')
                .eq('family_id', ctx.familyId)
                .eq('deleted_at', 0)
                .eq('kind', row.kind)
                .eq('source_id', row.source_id)
                .then(function (r3) {
                  if (r3.error || !Array.isArray(r3.data)) return null;
                  const c = require('./archive-link').restoreConflict({ kind: row.kind, sourceId: row.source_id }, r3.data, id);
                  return c ? { data: null, error: c } : null;
                }));
            };
            // 孤儿守卫：来源档案仍在回收站 / 已不存在时拒绝恢复派生待办（回收站二期）
            const orphanGuard = function () {
              if (!row.kind || !row.source_id) return Promise.resolve(null);
              const arc = require('./archive-link');
              return arc.sourceState(row.kind, String(row.source_id)).then(function (st) {
                const oe = arc.orphanError(st && st.state);
                return oe ? { data: null, error: oe } : null;
              });
            };
            return orphanGuard().then(function (og) {
              if (og) return og;
              return srcGuard();
            }).then(function (g) {
              if (g) return g;
              if (!pk) return doRestore();
              return safe(cloud.database.from('tasks').select('id')
                .eq('family_id', ctx.familyId)
                .eq('period_key', pk)
                .eq('deleted_at', 0)
                .then(function (r2) {
                  if (!r2.error && Array.isArray(r2.data) && r2.data.length) {
                    return { data: null, error: { code: 'PERIOD_CONFLICT', message: '同一周期已有一条进行中的事务，无法恢复这条记录' } };
                  }
                  return doRestore();
                }));
            });
          }));
      });
    },

    // 彻底删除：物理删除，仅创建者可用（软删/恢复仍允许家庭成员协作）。
    // RLS 的 tasks_delete 只到家庭粒度，owner 限制必须在此处显式加过滤条件。
    purge(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      const meId = (getFamilyContext() || {}).meId || '';
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks').delete()
          .eq('id', Number(id))
          .eq('family_id', ctx.familyId)
          .eq('owner_id', meId)
          .gt('deleted_at', 0)
          .select()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            const removed = Array.isArray(r.data) ? r.data : [];
            if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
            return { data: { purged: removed.length }, error: null };
          }));
      });
    },

    // 过期清理：移除超过 30 天的软删记录。best effort，失败不阻塞回收站展示。
    purgeExpired() {
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks').delete()
          .eq('family_id', ctx.familyId)
          .gt('deleted_at', 0)
          .lt('deleted_at', recycleCutoff())
          .select()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            return { data: { purged: (r.data || []).length }, error: null };
          }));
      });
    },

    addLog(id, text, type, actorId) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireIdentity().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        return safe(cloud.database.from('tasks').select('logs').eq('id', Number(id)).single()
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            if (!r.data) return { data: null, error: ERR.NOT_FOUND };
            const logs = Array.isArray(r.data.logs) ? r.data.logs.slice() : [];
            const now = Date.now();
            const last = logs[logs.length - 1];
            // 幂等：同一文案 3 秒内重复写入视为重复提交。
            const dup = last && last.text === text && now - (last.at || 0) < 3000;
            // 同类合并：同一 type 60 秒内连续写入视为同一次操作，覆盖上一条。
            const merge = !dup && !!type && last && last.type === type && now - (last.at || 0) < 60000;
            if (dup) {
              // 重复提交，不写入
            } else if (merge) {
              logs[logs.length - 1] = {
                id: last.id || (String(now) + '-' + String(Math.floor(Math.random() * 10000))),
                text: text,
                at: now,
                type: type,
                actorId: actorId || last.actorId || '',
              };
            } else {
              logs.push({
                id: String(now) + '-' + String(Math.floor(Math.random() * 10000)),
                text: text,
                at: now,
                type: type || '',
                actorId: actorId || '',
              });
            }
            return safe(cloud.database.from('tasks').update({ logs: logs, updated_at: new Date().toISOString() })
              .eq('id', Number(id)).eq('family_id', ctx.familyId).select()
              .then(function (u) {
                if (u.error) return { data: null, error: u.error };
                const affected = Array.isArray(u.data) ? u.data : [];
                if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
                return { data: rowToTask(affected[0]), error: null };
              }));
          }));
      });
    },
  }, 'task');
}

// 修改我在本家庭的称呼。RLS 的 members_update 策略限定 owner_id = auth.uid()，
// 因此只能改自己那一条，改不到别人。
function updateMyName(name) {
  const who = normalizeTitle(name);
  if (!who || Array.from(who).length > 12) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_NAME', message: '称呼需为 1–12 个字' } });
  }
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const uid = ctx.session.user.id;
    const fid = ctx.familyId;
    return safe(cloud.database.from('family_members')
      .update({ display_name: who })
      .eq('family_id', fid)
      .eq('owner_id', uid)
      .select()
      .then(function (r) {
        if (r.error) return { data: null, error: r.error };
        if (!Array.isArray(r.data) || !r.data.length) return { data: null, error: ERR.NOT_FOUND };
        fkeys.updateListEntry(fid, { meName: who });
        const c = getFamilyContext() || {};
        // 在途期间切了家：只回写原家庭列表项，不污染当前家庭的 meName
        if (fkeys.sameFamily(c.familyId, fid)) {
          c.meName = who;
          fkeys.updateCurrent(c);
        }
        return { data: { meName: who }, error: null };
      }));
  });
}

// ---------- 头像 ----------
// 主存储：family_members.avatar_key 存对象 key（shared/<uid>/avatars/*.jpg）。
// 历史/兜底：family_members.avatar_url 存 base64 data URI。
// 读时优先 key（签名 URL），没有 key 才用 base64 —— 两条都兼容，不写迁移脚本。

// 更新我的头像（base64 data URI 或空串=清除）。仅兜底通道使用。
// RLS members_update 限定 owner_id = auth.uid()，因此只能改自己这一条。
function updateMyAvatar(dataUrl) {
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const value = dataUrl || null;
    return safe(cloud.database.from('family_members')
      .update({ avatar_url: value })
      .eq('family_id', ctx.familyId)
      .eq('owner_id', ctx.session.user.id)
      .select()
      .then(function (r) {
        if (r.error) return { data: null, error: r.error };
        if (!Array.isArray(r.data) || !r.data.length) return { data: null, error: ERR.NOT_FOUND };
        return { data: { avatarUrl: value || '', avatarKey: '' }, error: null };
      }));
  });
}

// 写 avatar_key 并清掉 base64，保证「当前头像」只有一个来源。
function commitAvatarKey(key, ctx) {
  return safe(cloud.database.from('family_members')
    .update({ avatar_key: key, avatar_url: null })
    .eq('family_id', ctx.familyId)
    .eq('owner_id', ctx.session.user.id)
    .select()
    .then(function (r) {
      if (r.error) return { data: null, error: r.error };
      if (!Array.isArray(r.data) || !r.data.length) return { data: null, error: ERR.NOT_FOUND };
      return { data: { avatarKey: key, avatarUrl: '' }, error: null };
    }));
}

function readMyAvatar(ctx) {
  return safe(cloud.database.from('family_members')
    .select('avatar_key,avatar_url')
    .eq('family_id', ctx.familyId)
    .eq('owner_id', ctx.session.user.id)
    .then(function (r) {
      const row = (!r.error && Array.isArray(r.data) && r.data[0]) || {};
      return { key: row.avatar_key || '', dataUrl: row.avatar_url || '' };
    }));
}

function dropObject(key) {
  if (!key) return;
  try {
    cloud.storage.remove([key]).catch(function () {});
  } catch (e) {}
}

// 上传二进制到签名 URL。
// 不走 cloud.storage.upload：SDK 的小程序 fetch 适配层只接受字符串 body，
// ArrayBuffer 会在发请求前抛错。这里只用 SDK 换签名，上传交给 wx.request。
function putObject(key, buffer) {
  return safe(cloud.storage.createSignedUploadUrl(key, { upsert: false }).then(function (s) {
    if (!s || s.error || !s.data || !s.data.signedUrl) return false;
    return new Promise(function (resolve) {
      wx.request({
        url: s.data.signedUrl,
        method: 'PUT',
        header: {
          'content-type': 'image/jpeg',
          'x-upsert': 'false',
          'cache-control': 'max-age=31536000',
        },
        data: buffer,
        success: function (res) { resolve(res.statusCode >= 200 && res.statusCode < 300); },
        fail: function () { resolve(false); },
      });
    });
  })).then(function (r) { return r === true; });
}

// 主通道不通时的退路：base64 存库。宁可降级，也不让用户设不上头像。
function saveAsBase64(tempPath, ctx, prev, code) {
  return avatar.toDataUrl(tempPath).then(function (dataUrl) {
    if (!dataUrl) {
      return { data: null, error: { code: code, message: '图片处理失败，请换一张试试' } };
    }
    return updateMyAvatar(dataUrl).then(function (r) {
      if (r.error) return r;
      // 已切到 base64，云对象再无引用，清掉避免存储残留
      if (prev && prev.key) dropObject(prev.key);
      return { data: { avatarKey: '', avatarUrl: dataUrl, fallback: true }, error: null };
    });
  });
}

// 换头像主入口：压缩 → 上传对象存储 → 写 avatar_key → 清理旧对象 → 返回可渲染 URL。
// 任一步失败都回落到 base64，调用方只需看 r.error。
function uploadMyAvatar(tempPath) {
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    if (!tempPath) return { data: null, error: { code: 'INVALID_FILE', message: '没有拿到图片' } };
    return readMyAvatar(ctx).then(function (prev) {
      return avatar.prepare(tempPath).then(function (file) {
        if (!file) return saveAsBase64(tempPath, ctx, prev, 'PREPARE_FAILED');
        const key = cloud.storage.sharedPath(
          ctx.session.user.id,
          'avatars/' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '.jpg'
        );
        return putObject(key, file.buffer).then(function (ok) {
          if (!ok) return saveAsBase64(tempPath, ctx, prev, 'UPLOAD_FAILED');
          return commitAvatarKey(key, ctx).then(function (r) {
            // 写库失败则把刚传的对象删掉，不留没有引用的孤儿文件
            if (r.error) { dropObject(key); return r; }
            if (prev.key && prev.key !== key) dropObject(prev.key);
            return avatarCache.signOne(key).then(function (url) {
              return { data: { avatarKey: key, avatarUrl: url || '' }, error: null };
            });
          });
        });
      });
    });
  });
}

// 清除我的头像（两条通道都清）。
function clearMyAvatar() {
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return readMyAvatar(ctx).then(function (prev) {
      return safe(cloud.database.from('family_members')
        .update({ avatar_key: null, avatar_url: null })
        .eq('family_id', ctx.familyId)
        .eq('owner_id', ctx.session.user.id)
        .select()
        .then(function (r) {
          if (r.error) return { data: null, error: r.error };
          if (prev.key) { dropObject(prev.key); avatarCache.dropUrl(prev.key); }
          return { data: { avatarKey: '', avatarUrl: '' }, error: null };
        }));
    });
  });
}

// ---------- 成员 / 记忆 ----------
// 头像解析收敛在这里：页面拿到的 avatarUrl 永远是可渲染地址（签名 URL 或 base64），
// 因此 4 个渲染页面不需要知道对象存储的存在。
// 成员查询内核：返回 {data, error}，供 listMembers（旧契约：只回数组）与
// listMembersDetail（家庭页专用：区分「真的没有成员」和「查询失败」）共用。
function queryMembers() {
  const ctx = getFamilyContext();
  if (!ctx || !ctx.familyId) return Promise.resolve({ data: [], error: null });
  return safe(cloud.database.from('family_members')
    .select('*')
    .eq('family_id', ctx.familyId)
    .then(function (r) {
      if (r.error || !r.data) return { data: [], error: (r && r.error) || null };
      const rows = r.data;
      const keys = rows.map(function (m) { return m.avatar_key || ''; }).filter(Boolean);
      return avatarCache.resolve(keys).then(function (urlMap) {
        return { data: rows.map(function (m) {
          const key = m.avatar_key || '';
          const isGuest = (m.member_kind || 'user') === 'guest';
          return {
            id: m.owner_id,
            name: m.display_name || '家人',
            // 兜底首字由数据层预计算：WXML 表达式不支持方法调用（charAt 渲染为空）
            nameFirst: (m.display_name || '家人').charAt(0),
            role: m.role === 'admin' ? '管理员' : (m.role === 'child' ? '孩子' : '成员'),
            isMe: !isGuest && m.owner_id === ctx.meId,
            isVirtual: isGuest,
            memberRowId: m.id,
            color: memberColor(m.owner_id),
            // 兜底链：签名 URL → 历史 base64 → 空串（渲染层回落首字色块）
            avatarUrl: (key && urlMap[key]) || m.avatar_url || '',
            avatarKey: key,
          };
        }), error: null };
      });
    })).then(function (r) {
      return { data: Array.isArray(r.data) ? r.data : [], error: (r && r.error) || null };
    });
}

function listMembers() {
  return queryMembers().then(function (r) { return r.data; });
}

// 家庭页专用：不吞错误，空态与失败态可区分（弱网/会话失效时不再伪装成「还没有家庭成员」）。
function listMembersDetail() {
  return queryMembers();
}

// 占位（虚拟）成员的合成 owner_id 形如 guest_<32位hex>，永不为 auth.uid()。
function isVirtualOwnerId(id) {
  return String(id || '').indexOf('guest_') === 0;
}

// 新建占位成员：走 SECURITY DEFINER RPC（内部校验家庭成员身份、名称长度与幂等）。
function addGuestMember(name) {
  const clean = String(name || '').trim();
  if (!clean) return Promise.resolve({ data: null, error: { code: 'INVALID_NAME', message: '请填写家人称呼' } });
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(cloud.database.rpc('add_guest_member', {
      p_family_id: ctx.familyId,
      p_name: clean,
    }).then(function (r) {
      if (r.error || !r.data) return { data: null, error: r.error || ERR.NOT_FOUND };
      const d = r.data;
      return { data: { memberRowId: d.id, id: d.ownerId, name: d.name, isVirtual: !!d.isVirtual }, error: null };
    }));
  });
}

function removeGuestMember(memberRowId) {
  const rowId = Number(memberRowId);
  if (!rowId) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(cloud.database.rpc('remove_guest_member', { p_member_id: rowId }).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      return { data: r.data || { removed: false }, error: null };
    }));
  });
}

// 修改占位（待加入）成员称呼：本家正式成员均可改，RPC 内同步 tasks.assignee_name，不动 owner_id
function renameGuestMember(memberRowId, newName) {
  const rowId = Number(memberRowId);
  if (!rowId) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  // 与 add_guest_member / 触发器一致只做 trim，按 Unicode 码点计 1–12 字
  const name = String(newName || '').trim();
  if (!name || Array.from(name).length > 12) {
    return Promise.resolve({ data: null, error: { code: 'INVALID_NAME', message: '称呼需为 1–12 个字' } });
  }
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(cloud.database.rpc('rename_guest_member', {
      p_member_id: rowId,
      p_new_name: name,
    }).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      return { data: r.data || { renamed: true, name: name }, error: null };
    }));
  });
}

function claimGuestMember(memberRowId, targetOwnerId) {
  const rowId = Number(memberRowId);
  if (!rowId) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    const params = { p_guest_member_id: rowId };
    if (targetOwnerId) params.p_target_owner_id = String(targetOwnerId);
    return safe(cloud.database.rpc('claim_guest_member', params).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      return { data: r.data || { claimed: false }, error: null };
    }));
  });
}

// 获取本家庭邀请码：优先本地上下文，缺失时由家庭成员身份查 families.invite_code（families_read RLS 允许）并回填缓存。
function getInviteCode() {
  const ctx = getFamilyContext() || {};
  if (ctx.inviteCode) return Promise.resolve(String(ctx.inviteCode));
  if (!ctx.familyId) return Promise.resolve('');
  return safe(cloud.database.from('families')
    .select('invite_code')
    .eq('id', ctx.familyId)
    .limit(1)
    .then(function (r) {
      const row = r && r.data && r.data[0];
      const code = row && row.invite_code ? String(row.invite_code) : '';
      if (code) {
        const cur = getFamilyContext() || {};
        cur.inviteCode = code;
        setFamilyContext(cur);
      }
      return code;
    })).then(function (code) { return typeof code === 'string' ? code : ''; });
}

// 重置当前家庭邀请码（仅本家创建者）：服务端 SECURITY DEFINER 校验 owner + 成员身份并换新码，旧码立即作废。
function regenerateInviteCode() {
  const ctx = getFamilyContext() || {};
  return safe(cloud.database.rpc('regenerate_invite_code', { p_family_id: ctx.familyId || null }).then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const code = r.data ? String(r.data) : '';
    if (code) {
      const cur = getFamilyContext() || {};
      cur.inviteCode = code;
      fkeys.updateCurrent(cur);
    }
    return { data: code, error: null };
  }));
}

// 邀请卡落地页专用：被邀请人此时还没有家庭上下文，只校验登录会话，绝不走 requireIdentity。
function getInviteInfo(inviteCode) {
  const code = String(inviteCode || '').trim().toUpperCase();
  if (!code) return Promise.resolve({ data: null, error: { code: 'INVALID_INVITE', message: '缺少邀请码' } });
  return getSession().then(function (session) {
    if (!session) return { data: null, error: ERR.NO_SESSION };
    return safe(cloud.database.rpc('get_invite_info', { p_invite: code }).then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const d = r.data || {};
      return { data: d, error: null };
    }));
  });
}

function countAssigneeTasks(assigneeId) {
  const aid = String(assigneeId || '');
  if (!aid) return Promise.resolve({ data: 0, error: null });
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: 0, error: ctx.error };
    return safe(cloud.database.from('tasks')
      .select('id')
      .eq('family_id', ctx.familyId)
      .eq('assignee_id', aid)
      .eq('deleted_at', 0)
      .then(function (r) {
        if (r.error || !r.data) return { data: 0, error: r.error || null };
        return { data: r.data.length, error: null };
      }));
  });
}

function listMemory() {
  const ctx = getFamilyContext();
  if (!ctx || !ctx.familyId) return Promise.resolve([]);
  return safe(cloud.database.from('memories')
    .select('*')
    .eq('family_id', ctx.familyId)
    .then(function (r) {
      if (r.error || !r.data) return [];
      return r.data.map(function (m) {
        return { id: String(m.id), kind: m.kind, name: m.name, detail: m.detail || '', refs: m.refs || 0 };
      });
    }));
}

function addMemory(kind, name, detail) {
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(cloud.database.from('memories').insert({
      family_id: ctx.familyId,
      kind: kind,
      name: name,
      detail: detail || '',
      refs: 1,
    }).select().then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const row = Array.isArray(r.data) ? r.data[0] : null;
      return row ? { data: { id: String(row.id), kind: row.kind, name: row.name, detail: row.detail, refs: row.refs }, error: null }
                 : { data: null, error: ERR.NOT_FOUND };
    }));
  });
}

function deleteMemory(id) {
  const mid = String(id === undefined || id === null ? '' : id).trim();
  if (!mid) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
  return requireIdentity().then(function (ctx) {
    if (ctx.error) return { data: null, error: ctx.error };
    return safe(cloud.database.from('memories').delete()
      .eq('id', mid)
      .eq('family_id', ctx.familyId)
      .select()
      .then(function (r) {
        if (r.error) return { data: null, error: r.error };
        if (!Array.isArray(r.data) || !r.data.length) {
          return { data: null, error: { code: 'NO_PERMISSION', message: '删除未生效：无权限或记录已不存在' } };
        }
        return { data: { id: mid, deleted: true }, error: null };
      }));
  });
}

function signOut() {
  clearFamilyContext();
  // 主动退出：标记后静默重登不再触发，避免退出态被立刻冲掉
  try { wx.setStorageSync(LOGIN_GUARD_KEY, 'manual'); } catch (e) {}
  return cloud.auth.signOut();
}

// 统一的身份/家庭失效处理：返回 true 表示已接管（页面应停止后续渲染）
function guardError(err) {
  if (!err) return false;
  const code = err.code;
  if (code === 'NO_SESSION' || code === 'NO_FAMILY' ||
      code === 'UNAUTHENTICATED' || err.status === 401) {
    // 标记「被守卫踢出」：setup 静默恢复成功后可无感回首页
    try { wx.setStorageSync(LOGIN_GUARD_KEY, 'silent'); } catch (e) {}
    wx.reLaunch({ url: '/pages/setup/setup' });
    return true;
  }
  return false;
}

module.exports = {
  createTaskStore,
  findSimilar,
  findMemberByName,
  extractMemoryPerson,
  listMembers,
  listMembersDetail,
  isVirtualOwnerId,
  addGuestMember,
  removeGuestMember,
  renameGuestMember,
  claimGuestMember,
  getInviteInfo,
  getInviteCode,
  regenerateInviteCode,
  countAssigneeTasks,
  listMemory,
  addMemory,
  deleteMemory,
  extractMemoryPerson,
  updateMyName,
  updateMyAvatar,
  uploadMyAvatar,
  clearMyAvatar,
  getSession,
  takeLoginGuard,
  getFamilyContext,
  setFamilyContext,
  clearFamilyContext,
  createFamily,
  joinFamily,
  restoreFamily,
  getFamilyList,
  getFamilyEpoch,
  switchFamily,
  renameFamily,
  setFamilyIcon,
  signOut,
  guardError,
  // 纯字段映射导出，供双轨一致性测试断言（不含网络调用）
  _rowToTask: rowToTask,
  _taskToRow: taskToRow,
  _applyTripPatch: applyTripPatch,
  // 纯工具函数沿用本地实现，与数据存储无关
  dueTextOf: localStore.dueTextOf,
  nextDueAt: localStore.nextDueAt,
  sortByDue: localStore.sortByDue,
  groupByDue: localStore.groupByDue,
};
