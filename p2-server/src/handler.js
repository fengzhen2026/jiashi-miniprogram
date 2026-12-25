'use strict';

/**
 * 消息分发入口：msgid 幂等、急停开关、5 秒内异步回执、单次仅回 1 条客服消息。
 * 链路：绑定码 → 确认/完成/改期 → 发消息记录 → 会话内查询。
 */
const { createStore } = require('./store');
const { createWechatApi } = require('./wechat-api');
const { createIdentity } = require('./identity');
const { createQueryEngine } = require('./query');
const { createDraftFromMessage, handleConfirm, handleAction } = require('./commands');

const QUERY_HINT = /(放哪|在哪|哪儿|有什么|多少|一共|哪些|到期|过期|续保|最近|待办|提醒|我的家记|统计|汇总|更多|^它$|^那个$|^这条$|^这个$)/;
const RECORD_PREFIX = /^(家记|物品|信息|待办)\s*[:：]/;

function createHandler(cfg, deps) {
  const o = deps || {};
  const store = o.store || createStore({ filePath: cfg.dataFile });
  const api = o.api || createWechatApi(cfg, { fetcher: o.fetcher });
  const now = o.now || function () { return Date.now(); };
  const identity = o.identity || createIdentity(store, { now: now });
  const queryEngine = o.queryEngine || createQueryEngine(store, { identity: identity, now: now });
  const msgidLog = store.table('msgid_log');
  const invites = store.table('sync_state');

  function isDuplicate(openid, msg) {
    const key = [openid, msg.MsgId || '', msg.CreateTime || '', msg.Event || '', msg.EventKey || ''].join('|');
    const found = msgidLog.findOne(function (r) { return r.key === key; });
    if (found) return true;
    msgidLog.insert({ key: key, at: now() });
    if (msgidLog.count() > 5000) {
      const rows = msgidLog.all().sort(function (a, b) { return a.at - b.at; });
      msgidLog.remove(function (r) { return r.at <= rows[rows.length - 5000].at; });
    }
    return false;
  }

  function reply(openid, text) {
    return api.sendCustomerText(openid, text).then(function () { return { handled: true, reply: text }; });
  }

  function handleEvent(msg) {
    const openid = msg.FromUserName;
    if (msg.Event === 'subscribe' && msg.EventKey) {
      const token = String(msg.EventKey).replace(/^qrscene_/, '');
      const invite = invites.findOne(function (r) { return r.kind === 'invite' && r.invite_token === token; });
      if (invite && !invite.used) {
        return reply(openid, '已收到家庭邀请码，请回复你的 UnionID 或联系家人在小程序完成绑定。');
      }
    }
    if (msg.Event === 'subscribe') {
      return reply(openid, '欢迎使用家序。直接发一句话即可记录待办，或问「护照放哪了」查询家记。');
    }
    return Promise.resolve({ skipped: 'event' });
  }

  function handleText(msg) {
    const openid = msg.FromUserName;
    const text = String(msg.Content || '').trim();
    const binding = identity.resolveByMpOpenid(openid);
    const deps2 = { store: store, api: api, cfg: cfg, now: now, queryEngine: queryEngine };

    // 绑定码：用户关注后发送 12 位一次性令牌
    const invite = invites.findOne(function (r) {
      return r.kind === 'invite' && r.invite_token === text && !r.used;
    });
    if (invite) {
      if (!binding) return reply(openid, '已识别家庭邀请码，请先在小程序完成 UnionID 绑定后回复该码。');
      const res = identity.consumeInvite(text, openid, binding.union_id, binding.member_id, binding.display_name);
      return reply(openid, res.error ? '邀请码无效或已过期。' : '绑定成功，已加入「' + res.binding.family_id + '」家庭。');
    }

    if (/^确认$|^确认入库$/.test(text)) {
      if (!binding) return reply(openid, '尚未绑定家庭身份，请先在小程序完成绑定。');
      return handleConfirm(binding, deps2).then(function (r) {
        return r && r.sent ? Promise.resolve(r) : reply(openid, (r && r.reply) || '当前没有待确认的记录。');
      });
    }

    if (/(完成|做完了|搞定|改期|推迟|延后|改到)/.test(text) && !RECORD_PREFIX.test(text)) {
      if (binding) {
        return handleAction(text, binding, deps2).then(function (r) {
          return r && r.sent ? r : reply(openid, (r && r.reply) || '没有找到对应的待办。');
        });
      }
    }

    const looksLikeQuery = QUERY_HINT.test(text) && !RECORD_PREFIX.test(text);
    if (looksLikeQuery) {
      if (cfg.killSwitch.query) return reply(openid, '查询功能已临时关闭，请稍后再试。');
      // 「改期到明天」由上面的 handleAction 处理；其余查询固定回 1 条
      const ans = queryEngine.answer(text, binding);
      if (ans.code === 'NEEDS_CLARIFY' && ans.reply.indexOf('改期') !== -1) {
        return handleAction(text, binding, deps2).then(function (r) {
          return r && r.sent ? r : reply(openid, ans.reply);
        });
      }
      return reply(openid, ans.reply);
    }

    return createDraftFromMessage(text, binding, deps2).then(function (r) {
      return r && r.sent ? r : reply(openid, (r && r.reply) || '请说明要记录的待办或家记。');
    });
  }

  function handle(msg) {
    if (!msg || !msg.FromUserName) return Promise.resolve({ skipped: 'no-openid' });
    if (cfg.killSwitch.all) return Promise.resolve({ skipped: 'kill-all' });
    if (isDuplicate(msg.FromUserName, msg)) return Promise.resolve({ skipped: 'duplicate' });
    if (msg.MsgType === 'event') return handleEvent(msg);
    if (msg.MsgType !== 'text') return Promise.resolve({ skipped: 'non-text' });
    return handleText(msg);
  }

  return {
    handle: handle,
    store: store,
    api: api,
    identity: identity,
    queryEngine: queryEngine
  };
}

module.exports = { createHandler: createHandler };
