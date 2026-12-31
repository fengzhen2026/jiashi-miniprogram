'use strict';

/**
 * 写入与状态变更闭环（阶段 1）：
 * - 发消息记录 → 存 chat_drafts → 客服消息文字链直达 pages/collect/collect?draft=<draftId>
 * - 会话内完成/改期 → 生成 pages/detail/detail?id=...&action=... 文字链，由小程序在登录态下执行
 * - 确认回执不违规补发（B2）：确认入库由小程序 toast + chat_drafts.status 承担
 */
const { parseMessage, findDuplicate, draftSummary, normalizeTitle, DRAFT_TTL } = require('./parse');
const { miniprogramLink } = require('./wechat-api');
const { toTimestamp, ymd } = require('./query');

const CONFIRM_WINDOW = 30 * 60 * 1000;

function createDraftFromMessage(text, binding, deps) {
  const o = deps || {};
  const store = o.store;
  const api = o.api;
  const cfg = o.cfg;
  const now = o.now || Date.now();
  const link = o.link || miniprogramLink;

  if (!binding) return Promise.resolve({ code: 'NO_BINDING', sent: false, reply: '尚未绑定家庭身份，请先在小程序完成绑定。' });
  if (cfg.killSwitch.write) return Promise.resolve({ code: 'KILL_WRITE', sent: false, reply: '记录功能已临时关闭，请稍后再试。' });

  const parsed = parseMessage(text, { now: now, members: o.members || [] });
  const payload = parsed.payload;

  if (parsed.needsClarify) {
    return Promise.resolve({
      code: 'NEEDS_CLARIFY', sent: false,
      reply: '没太确定这是「待办」还是「家记」。请加前缀再发一次：\n「待办：…」或「家记：…」'
    });
  }

  const titleKey = normalizeTitle(payload.title);
  const pendingDraft = titleKey ? store.table('chat_drafts').findOne(function (r) {
    return r.status === 'pending' && String(r.family_id || '') === String(binding.family_id) &&
      r.expire_at > now && normalizeTitle(r.parsed_json && r.parsed_json.title) === titleKey;
  }) : null;
  const dup = pendingDraft ? { record_id: pendingDraft.draft_id, title: payload.title } :
    findDuplicate(store.table('chat_memory_mirror'), binding.family_id, payload.title, now);
  if (dup) {
    // 按目标表分流跳转：家记类 mirror 记录是 home_items，detail 页（代办详情）打不开，
    // 改跳家藏列表；pendingDraft 仍走 collect?draft=（小程序分流后自动进家藏预填表单）。
    let page;
    let linkText;
    if (pendingDraft) {
      page = 'pages/collect/collect?draft=' + encodeURIComponent(dup.record_id);
      linkText = '打开已有记录 ›';
    } else if (parsed.target === 'home_items') {
      page = 'pages/jiacang/jiacang';
      linkText = '打开家藏查看 ›';
    } else {
      page = 'pages/detail/detail?id=' + encodeURIComponent(dup.record_id);
      linkText = '打开已有记录 ›';
    }
    return api.sendCustomerText(binding.mp_openid,
      '「' + payload.title + '」已存在，是否更新？\n' + link(cfg.mpAppId, page, linkText)
    ).then(function () { return { code: 'DUPLICATE', sent: true, reply: '已存在，是否更新？' }; });
  }

  const draftId = store.randomId(16);
  const draft = store.table('chat_drafts').insert({
    draft_id: draftId,
    union_id: binding.union_id,
    mp_openid: binding.mp_openid,
    family_id: binding.family_id,
    raw_text: text,
    parsed_json: payload,
    target_table: parsed.target,
    status: 'pending',
    created_at: now,
    expire_at: now + DRAFT_TTL
  });

  // 过期草稿清理（只清理本人）
  store.table('chat_drafts').remove(function (r) {
    return r.union_id === binding.union_id && r.expire_at < now;
  });

  const path = 'pages/collect/collect?draft=' + encodeURIComponent(draftId);
  const content = draftSummary(payload, parsed.target) + '\n' + link(cfg.mpAppId, path, '点此确认入库 ›');
  return api.sendCustomerText(binding.mp_openid, content).then(function () {
    return { code: 'OK', sent: true, draft_id: draft.draft_id, target: parsed.target, reply: content };
  });
}

/** 用户回复「确认」时，指向最近 pending 草稿的确认链接；不直接写主库、不补发二次回执。 */
function handleConfirm(binding, deps) {
  const o = deps || {};
  const store = o.store;
  const api = o.api;
  const cfg = o.cfg;
  const now = o.now || Date.now();
  const link = o.link || miniprogramLink;

  const draft = store.table('chat_drafts').findOne(function (r) {
    return r.union_id === binding.union_id && r.status === 'pending' && now - r.created_at <= CONFIRM_WINDOW;
  });
  if (!draft) {
    return api.sendCustomerText(binding.mp_openid, '当前没有待确认的记录。直接发「家记：…」或「待办：…」即可新增。')
      .then(function () { return { code: 'NO_DRAFT', sent: true }; });
  }
  const path = 'pages/collect/collect?draft=' + encodeURIComponent(draft.draft_id);
  return api.sendCustomerText(binding.mp_openid,
    draftSummary(draft.parsed_json, draft.target_table) + '\n' + link(cfg.mpAppId, path, '点此确认入库 ›')
  ).then(function () { return { code: 'OK', sent: true, draft_id: draft.draft_id }; });
}

/** 会话内「完成 / 改期」：生成详情页动作链接，由小程序在登录态下执行。 */
function handleAction(text, binding, deps) {
  const o = deps || {};
  const store = o.store;
  const api = o.api;
  const cfg = o.cfg;
  const now = o.now || Date.now();
  const link = o.link || miniprogramLink;
  const raw = String(text || '').trim();
  const isComplete = /完成|做完了|搞定|已接|已办/.test(raw);
  const isReschedule = /改期|推迟|延后|改到/.test(raw);
  if (!isComplete && !isReschedule) return Promise.resolve(null);

  const lastAction = o.queryEngine && o.queryEngine.getContext(binding.union_id, 'action');
  const keyword = raw
    .replace(/(完成|做完了|搞定|已接|已办|改期|推迟|延后|改到|明天|后天|下周|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\s*点半|\d{1,2}\s*点|到|了|吧|的|把|将)/g, '')
    .trim() || (lastAction && lastAction.title) || '';
  const candidates = store.table('chat_memory_mirror').find(function (r) {
    return String(r.family_id || '') === String(binding.family_id) &&
      r.source === 'tasks' && !r.deleted && r.status !== 'done' &&
      (!keyword || String(r.title || '').indexOf(keyword) !== -1);
  });
  if (candidates.length > 1) {
    return api.sendCustomerText(binding.mp_openid,
      '匹配到 ' + candidates.length + ' 条待办，请说明具体名称：\n' +
      candidates.slice(0, 6).map(function (r) { return '· ' + r.title; }).join('\n')
    ).then(function () { return { code: 'NEEDS_CLARIFY', sent: true }; });
  }
  if (!candidates.length) {
    return api.sendCustomerText(binding.mp_openid, '没找到对应的待办，请说出完整名称。')
      .then(function () { return { code: 'NOT_FOUND', sent: true }; });
  }
  const task = candidates[0];
  let path = 'pages/detail/detail?id=' + encodeURIComponent(task.record_id) + '&action=' + (isComplete ? 'complete' : 'reschedule');
  if (isReschedule) {
    const m = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]|明天|后天|下周/);
    const base = new Date(now);
    let dueTs = 0;
    if (m && m[0] === '明天') dueTs = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 16, 30).getTime();
    else if (m && m[0] === '后天') dueTs = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2, 16, 30).getTime();
    else if (m && m[1]) dueTs = new Date(base.getFullYear(), Number(m[1]) - 1, Number(m[2]), 16, 30).getTime();
    if (dueTs) path += '&due=' + dueTs;
  }
  if (o.queryEngine) o.queryEngine.setContext(binding.union_id, 'action', { title: task.title, record_id: task.record_id }, 30 * 60 * 1000);
  const label = isComplete ? '点此确认完成 ›' : '点此确认改期 ›';
  return api.sendCustomerText(binding.mp_openid,
    (isComplete ? '完成「' : '改期「') + task.title + '」\n' + link(cfg.mpAppId, path, label)
  ).then(function () { return { code: 'OK', sent: true, record_id: task.record_id }; });
}

/** 小程序端确认入库后回写草稿状态（防重复入库），需 union_id + draft_id 双重校验。 */
function markDraftConfirmed(store, draftId, unionId) {
  return store.table('chat_drafts').update(function (r) {
    return r.draft_id === draftId && r.union_id === unionId && r.status === 'pending';
  }, { status: 'confirmed', confirmed_at: Date.now() });
}

module.exports = {
  createDraftFromMessage: createDraftFromMessage,
  handleConfirm: handleConfirm,
  handleAction: handleAction,
  markDraftConfirmed: markDraftConfirmed
};
