'use strict';

/**
 * 会话内查询引擎：6 类意图 + 权限先行 + 排序 + 脱敏 + ≤6 项分页 + 2048 字节上限
 * + 多轮上下文（TTL 30 分钟）与指代消解（歧义时澄清不猜测）。
 */
const { sanitizeTitle, sanitizeLocation, sanitizeNote } = require('./sanitize');

const MAX_ITEMS = 6;
const MAX_BYTES = 2048;
const INTENT_TTL = 30 * 60 * 1000;
const PAGER_TTL = 10 * 60 * 1000;

function stripQ(text) {
  return String(text || '')
    .replace(/^(帮我|请|麻烦|查一下|查查|查询|看一下|看看|找一下|找找|问下|我想知道)/g, '')
    .replace(/(吗|呢|啊|吧|呀|[?？])+$/g, '')
    .trim();
}

function toTimestamp(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  const s = String(v).trim();
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  if (/^\d{13}$/.test(s)) return Number(s);
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return 0;
}

function ymd(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function parseRange(text, now) {
  const t = String(text || '');
  const day = 24 * 3600 * 1000;
  const base = new Date(now);
  if (/下个月/.test(t)) {
    const start = new Date(base.getFullYear(), base.getMonth() + 1, 1).getTime();
    const end = new Date(base.getFullYear(), base.getMonth() + 2, 1).getTime();
    return { start: start, end: end, label: '下个月' };
  }
  if (/本周|这周/.test(t)) {
    const w = (base.getDay() + 6) % 7;
    const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - w).getTime();
    return { start: start, end: start + 7 * day, label: '本周' };
  }
  if (/今天|今日/.test(t)) {
    const start = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
    return { start: start, end: start + day, label: '今天' };
  }
  if (/明天/.test(t)) {
    const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1).getTime();
    return { start: start, end: start + day, label: '明天' };
  }
  const days = t.match(/未来\s*(\d+)\s*天|最近\s*(\d+)\s*天/);
  if (days) {
    const n = Number(days[1] || days[2]);
    return { start: now, end: now + n * day, label: '未来 ' + n + ' 天' };
  }
  if (/最近|快到期|要过期/.test(t)) {
    return { start: now, end: now + 90 * day, label: '未来 90 天' };
  }
  return null;
}

const SYNONYMS = [
  ['护照', '证件', '护照'], ['车险', '保单', '车险'], ['医保卡', '证件', '医保卡'],
  ['身份证', '证件', '身份证'], ['户口本', '证件', '户口本']
];

function expandKeywords(keyword) {
  const out = [keyword];
  SYNONYMS.forEach(function (g) {
    if (keyword && (keyword.indexOf(g[0]) !== -1 || keyword.indexOf(g[1]) !== -1)) {
      out.push(g[0], g[1]);
    }
  });
  return out.filter(Boolean);
}

function classifyIntent(text, now) {
  const raw = String(text || '').trim();
  const clean = stripQ(raw);
  const nowTs = now || Date.now();
  const range = parseRange(clean, nowTs);

  if (/多少|一共|几个|统计|汇总|总数/.test(clean)) {
    return { intent: 'stats', keyword: '', range: range, raw: raw };
  }
  if (/待办|提醒|任务|安排|要做什么/.test(clean) || (range && /今天|本周|明天/.test(clean))) {
    return { intent: 'tasks', keyword: clean, range: range, raw: raw };
  }
  if (/到期|过期|续保|有效期/.test(clean)) {
    const kw = clean.replace(/(最近|下个月|未来\s*\d+\s*天|有哪些|什么|要|的|到期|过期|续保|有效期|证件)/g, '').trim();
    return { intent: 'expire', keyword: kw, range: range, raw: raw };
  }
  const locMatch = clean.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,12}(?:抽屉|柜子|书架|包里|盒子里|房间|玄关|书房|客厅|厨房|卧室))(?:\s*(?:里|中|有什么|放了什么))?/);
  if (/放哪|在哪|哪儿|什么里|有什么/.test(clean) && locMatch) {
    return { intent: 'location', keyword: '', location: locMatch[1], range: null, raw: raw };
  }
  if (/家藏里有哪些|有哪些证件|我的家记|哪些(?:证件|保单|物品|资料)|类别/.test(clean)) {
    const cat = clean.replace(/^(家藏里|我的|有哪些|什么|哪些)/g, '').replace(/(家记|证件|保单|物品|资料|类别)/g, '').trim();
    return { intent: 'category', category: cat, keyword: clean, range: null, raw: raw };
  }
  return {
    intent: 'name',
    keyword: clean.replace(/(放哪|在哪|哪儿|了|的|吗|呢)/g, '').trim(),
    range: null,
    raw: raw
  };
}

function visibleFilter(binding, identity) {
  return function (r) { return identity.canSee(binding, r); };
}

function rankRows(rows, q) {
  const kws = expandKeywords(q.keyword || '');
  const now = Date.now();
  const scored = rows.map(function (r) {
    const title = String(r.title || '');
    const loc = String(r.location || '');
    const note = String(r.note || '');
    let score = 0;
    if (q.intent === 'expire' || q.intent === 'name') {
      kws.forEach(function (k) {
        if (title === k) score += 100;
        else if (title.indexOf(k) !== -1) score += 60;
        if (loc.indexOf(k) !== -1) score += 20;
        if (note.indexOf(k) !== -1) score += 10;
      });
    }
    if (q.intent === 'location' && q.location) {
      if (loc.indexOf(q.location) !== -1) score += 80;
      if (title.indexOf(q.location) !== -1) score += 30;
    }
    if (q.intent === 'category' && q.category) {
      if (String(r.category || '').indexOf(q.category) !== -1) score += 80;
    }
    const exp = toTimestamp(r.expire_at || r.due_at);
    if (exp && (q.intent === 'expire' || q.intent === 'name')) {
      score += Math.max(0, 30 - Math.round(Math.abs(exp - now) / (24 * 3600 * 1000)));
    }
    return { row: r, score: score, updated: toTimestamp(r.updated_at) || 0, exp: exp };
  });
  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (q.intent === 'expire' && a.exp && b.exp && a.exp !== b.exp) return a.exp - b.exp;
    if (b.updated !== a.updated) return b.updated - a.updated;
    return String(a.row.title || '').localeCompare(String(b.row.title || ''));
  });
  return scored.map(function (x) { return x.row; });
}

function matchRows(rows, q) {
  const kws = expandKeywords(q.keyword || '');
  return rows.filter(function (r) {
    const text = [r.title, r.location, r.note, r.category, r.value].join(' ');
    if (q.intent === 'tasks') {
      const due = toTimestamp(r.due_at || r.expire_at);
      if (r.source !== 'tasks' && !/待办|提醒|任务/.test(text)) return false;
      if (q.range && due) return due >= q.range.start && due <= q.range.end;
      return true;
    }
    if (q.intent === 'stats') return true;
    if (q.intent === 'expire') {
      const exp = toTimestamp(r.expire_at);
      if (!exp) return false;
      if (q.range) return exp >= q.range.start && exp <= q.range.end;
      if (kws.length && !kws.some(function (k) { return text.indexOf(k) !== -1; })) return false;
      return true;
    }
    if (q.intent === 'location') {
      if (q.location) {
        const loc = String(r.location || '');
        if (loc.indexOf(q.location) !== -1) return true;
        if (q.keyword && text.indexOf(q.keyword) !== -1) return true;
        return false;
      }
      return kws.some(function (k) { return text.indexOf(k) !== -1; });
    }
    if (q.intent === 'category') {
      if (q.category && String(r.category || '').indexOf(q.category) !== -1) return true;
      if (/证件/.test(q.raw) && /证件/.test(String(r.category || '') + String(r.title || ''))) return true;
      if (/家记/.test(q.raw)) return true;
      return false;
    }
    // name 兜底
    if (!kws.length) return false;
    return kws.some(function (k) { return text.indexOf(k) !== -1; });
  });
}

function lineOf(r) {
  const title = sanitizeTitle(r.title);
  const exp = ymd(toTimestamp(r.expire_at));
  const due = ymd(toTimestamp(r.due_at));
  const loc = r.location ? sanitizeLocation(r.location) : '';
  const parts = ['· ' + title];
  if (r.source === 'tasks' || (due && !exp)) parts.push('时间：' + (due || '未定'));
  if (exp) parts.push('到期：' + exp);
  if (loc) parts.push('位置：' + loc);
  if (r.note) parts.push('备注：' + sanitizeNote(r.note).slice(0, 30));
  return parts.join('｜');
}

function truncateBytes(text, maxBytes) {
  const suffix = '\n…（内容较长，请在小程序查看）';
  const limit = maxBytes - Buffer.byteLength(suffix, 'utf8');
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let cut = limit;
  while (cut > 0 && (buf[cut] & 0xc0) === 0x80) cut--;
  const head = buf.slice(0, cut).toString('utf8').replace(/\n[^\n]*$/, '');
  return head + suffix;
}

function formatReply(rows, q, opts) {
  const o = opts || {};
  const offset = o.offset || 0;
  const page = rows.slice(offset, offset + MAX_ITEMS);
  const rest = Math.max(0, rows.length - offset - page.length);
  let out = '';
  if (q.intent === 'stats') {
    const byCat = {};
    rows.forEach(function (r) {
      const c = r.category || (r.source === 'tasks' ? '待办' : '其他');
      byCat[c] = (byCat[c] || 0) + 1;
    });
    const parts = Object.keys(byCat).sort(function (a, b) { return byCat[b] - byCat[a]; })
      .map(function (c) { return c + ' ' + byCat[c] + ' 项'; });
    out = '共记了 ' + rows.length + ' 项：\n' + (parts.slice(0, 6).join('、') || '暂无记录');
    if (parts.length > 6) out += ' 等';
  } else if (!rows.length) {
    out = '没找到「' + (q.keyword || q.location || q.category || '相关') + '」的记录。回复「家记：…」可新增一条。';
  } else if (!page.length) {
    out = '已经没有更多了。';
  } else {
    const head = q.intent === 'tasks'
      ? (q.range ? q.range.label : '待办') + '共 ' + rows.length + ' 项：\n'
      : q.intent === 'expire'
        ? (q.range ? q.range.label + '内到期 ' : '到期') + rows.length + ' 项：\n'
        : '找到 ' + rows.length + ' 条：\n';
    out = head + page.map(lineOf).join('\n');
    if (rest > 0) out += '\n还有 ' + rest + ' 条，回复「更多」继续查看。';
  }
  return truncateBytes(out, MAX_BYTES);
}

function createQueryEngine(store, opts) {
  const o = opts || {};
  const now = o.now || function () { return Date.now(); };
  const identity = o.identity;
  const ctxTable = store.table('chat_context');
  const mirror = store.table('chat_memory_mirror');

  function setContext(unionId, scope, payload, ttl) {
    ctxTable.remove(function (r) { return r.union_id === unionId && r.scope === scope; });
    ctxTable.insert({
      union_id: unionId,
      scope: scope,
      payload: payload,
      created_at: now(),
      expire_at: now() + (ttl || INTENT_TTL)
    });
  }

  function getContext(unionId, scope) {
    const row = ctxTable.findOne(function (r) {
      return r.union_id === unionId && r.scope === scope && r.expire_at > now();
    });
    return row ? row.payload : null;
  }

  /**
   * 指代消解：仅当本轮明确为「更多 / 改期到明天 / 它 / 那个」且无独立对象时借用最近意图。
   * 存在多个候选或最近意图已过期时返回 needsClarify，不猜测。
   */
  function resolveReference(text, unionId) {
    const raw = String(text || '').trim();
    const last = getContext(unionId, 'intent');
    const more = /^(更多|继续|下一页)$/.test(raw);
    const pronoun = /^(它|那个|这条|这个|改期到明天|明天提醒我)$/.test(raw);
    if (more) {
      const pager = getContext(unionId, 'pager');
      return pager ? { reference: 'pager', pager: pager } : { needsClarify: true, message: '没有待续的查询结果，请重新说明要查什么。' };
    }
    if (pronoun) {
      if (!last) return { needsClarify: true, message: '不确定你指的是哪一条，请说出名称或时间。' };
      return { reference: 'intent', intent: last };
    }
    return { reference: null };
  }

  function answer(text, binding, opts2) {
    const o2 = opts2 || {};
    if (!binding) return { reply: '尚未绑定家庭身份，请先在小程序完成绑定后再查询。', code: 'NO_BINDING' };
    const ref = resolveReference(text, binding.union_id);
    if (ref.needsClarify) return { reply: ref.message, code: 'NEEDS_CLARIFY' };

    let q;
    if (ref.reference === 'pager') {
      q = ref.pager.q;
    } else {
      q = classifyIntent(text, now());
      if (ref.reference === 'intent' && q.intent === 'name') {
        q = Object.assign({}, ref.intent);
      }
    }

    const visible = identity.filterVisible(mirror.find(function () { return true; }), binding);
    const matched = matchRows(visible, q);
    const ranked = rankRows(matched, q);
    const offset = ref.reference === 'pager' ? (ref.pager.offset || 0) : 0;
    const reply = formatReply(ranked, q, { offset: offset });
    const nextOffset = offset + Math.min(MAX_ITEMS, Math.max(0, ranked.length - offset));

    setContext(binding.union_id, 'intent', q, INTENT_TTL);
    if (ranked.length > nextOffset) {
      setContext(binding.union_id, 'pager', { q: q, offset: nextOffset }, PAGER_TTL);
    } else {
      ctxTable.remove(function (r) { return r.union_id === binding.union_id && r.scope === 'pager'; });
    }
    return { reply: reply, code: 'OK', intent: q.intent, total: ranked.length, shown: Math.min(MAX_ITEMS, Math.max(0, ranked.length - offset)) };
  }

  return {
    classifyIntent: classifyIntent,
    matchRows: matchRows,
    rankRows: rankRows,
    formatReply: formatReply,
    resolveReference: resolveReference,
    answer: answer,
    setContext: setContext,
    getContext: getContext
  };
}

module.exports = {
  createQueryEngine: createQueryEngine,
  classifyIntent: classifyIntent,
  matchRows: matchRows,
  rankRows: rankRows,
  formatReply: formatReply,
  truncateBytes: truncateBytes,
  ymd: ymd,
  toTimestamp: toTimestamp,
  MAX_ITEMS: MAX_ITEMS,
  MAX_BYTES: MAX_BYTES,
  INTENT_TTL: INTENT_TTL
};
