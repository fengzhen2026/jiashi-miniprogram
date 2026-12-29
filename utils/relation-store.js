// 家序 · 记忆页三源只读关联层（P0）
// 契约见《家序_记忆页关联视图优化_多方案与业务流程图.html》第十章：
//   loadSources(deps) → Promise<{ memories, tasks, items, members, meId }>
//   computeGraph(sources, opts) → { nodes, edges, memoryRows, relRows, weakRows, unlinked, relTotal, defaultTab }
// 安全约束：
//   1) 纯函数 computeGraph 不访问 wx / 数据库；模块顶层不 require 依赖 wx 的 store，避免 Node 单测报错。
//   2) 建边只用记忆 name、任务 title/location、家记 title/location/space/category；绝不读取 value / note。
//   3) only_me 家记仅本人（ownerId === meId）可见，ownerId 缺失时按本地态放行。
//   4) 关联只在当前用户 RLS 已返回的可见子图内计算，不跨成员做权限放大。

const DAY = 86400000;
const DEFAULT_SENSITIVE_RE = /密码|口令|账号|证件|身份证|银行|合同|健康|病历/;
const TITLE_SECRET_RE = /密码|口令|身份证|银行卡|cvv/i;

const KIND_META = {
  person: { label: '人物', cls: 'person', color: '#6941c6' },
  place: { label: '地点', cls: 'place', color: '#0e7490' },
  prefer: { label: '偏好', cls: 'prefer', color: '#b45309' },
  task: { label: '事务', cls: 'task', color: '#0f766e' },
  item: { label: '家记', cls: 'item', color: '#d97706' },
};

const EDGE_KIND_LABEL = {
  assignee: '负责绑定',
  belong: '归属',
  alias: '成员绑定',
  cooccur: '共现',
  located: '位置',
  due: '时间相近',
  samePlace: '同地点',
};

const KIND_PRIORITY = ['belong', 'assignee', 'alias', 'located', 'cooccur', 'samePlace', 'due'];

let cachedHomeStore = null;
let homeStoreTried = false;

function lazyRequireHomeStore() {
  if (!homeStoreTried) {
    homeStoreTried = true;
    try { cachedHomeStore = require('./home-store'); } catch (e) { cachedHomeStore = null; }
  }
  return cachedHomeStore;
}

function lazyRequireStore() {
  try { return require('./store'); } catch (e) { return null; }
}

function normStr(v) { return v === undefined || v === null ? '' : String(v).trim(); }

function toMs(v) {
  if (v === undefined || v === null || v === '' || v === 0) return 0;
  if (typeof v === 'number') return isFinite(v) && v > 0 ? v : 0;
  const s = String(v).trim();
  if (!s) return 0;
  let t = Date.parse(s);
  if (isNaN(t)) t = Date.parse(s.replace(/-/g, '/'));
  return isNaN(t) ? 0 : t;
}

function unwrapArray(r) {
  if (Array.isArray(r)) return r;
  if (r && Array.isArray(r.data)) return r.data;
  return [];
}

function isMemberAliasMatch(memoryName, member) {
  const name = normStr(memoryName);
  if (!name || !member) return false;
  if (name === normStr(member.name)) return true;
  const aliases = Array.isArray(member.aliases)
    ? member.aliases
    : (typeof member.aliases === 'string' ? member.aliases.split(/[,，、\s]+/) : []);
  return aliases.some(function (a) { return normStr(a) === name; });
}

// ---------------- 数据源聚合 ----------------

function loadSources(deps) {
  const d = deps || {};
  const store = ('store' in d) ? d.store : lazyRequireStore();
  const timeoutMs = typeof d.timeoutMs === 'number' && d.timeoutMs > 0 ? d.timeoutMs : 3000;

  function safeCall(fn, fallback) {
    const work = Promise.resolve().then(fn).then(function (r) {
      return r === undefined || r === null ? fallback : r;
    }).catch(function () { return fallback; });
    return new Promise(function (resolve) {
      const timer = setTimeout(function () { resolve(fallback); }, timeoutMs);
      work.then(function (v) { clearTimeout(timer); resolve(v); }, function () { clearTimeout(timer); resolve(fallback); });
    });
  }

  // 演示态未显式注入 homeStore 时跳过云端家记查询（home-store 无本地演示库，直接返回空）
  let isDemo = false;
  try { isDemo = !!(store && typeof store.isDemoMode === 'function' && store.isDemoMode()); } catch (e) { isDemo = false; }
  const homeStore = ('homeStore' in d) ? d.homeStore : (isDemo ? null : lazyRequireHomeStore());

  const memoriesP = (store && typeof store.listMemory === 'function')
    ? safeCall(function () { return store.listMemory(); }, []).then(unwrapArray)
    : Promise.resolve([]);

  const taskStore = d.taskStore || null;
  const tasksP = (taskStore || (store && typeof store.createTaskStore === 'function'))
    ? safeCall(function () {
      const ts = taskStore || store.createTaskStore();
      return ts && typeof ts.list === 'function' ? ts.list() : [];
    }, []).then(unwrapArray)
    : Promise.resolve([]);

  // home-store 的 createStore().list() 在无会话 / 演示态返回 { data:null, error }，降级为 [] 不 reject
  const itemsP = (homeStore && typeof homeStore.createStore === 'function')
    ? safeCall(function () {
      const hs = homeStore.createStore();
      return hs && typeof hs.list === 'function' ? hs.list() : { data: [] };
    }, { data: [] }).then(function (r) {
      if (r && Array.isArray(r.data)) return r.data;
      return Array.isArray(r) ? r : [];
    })
    : Promise.resolve([]);

  const membersP = Array.isArray(d.members)
    ? Promise.resolve(d.members)
    : ((store && typeof store.listMembers === 'function')
      ? safeCall(function () { return store.listMembers(); }, []).then(unwrapArray)
      : Promise.resolve([]));

  return Promise.all([memoriesP, tasksP, itemsP, membersP]).then(function (arr) {
    let meId = d.meId != null ? String(d.meId) : '';
    if (!meId && store && typeof store.getFamilyContext === 'function') {
      try {
        const ctx = store.getFamilyContext();
        if (ctx && ctx.meId) meId = String(ctx.meId);
      } catch (e) { /* ignore */ }
    }
    const finish = function (resolvedMeId) {
      return {
        memories: arr[0],
        tasks: arr[1],
        items: arr[2],
        members: arr[3],
        meId: resolvedMeId || meId,
      };
    };
    if (meId || !store || typeof store.getSession !== 'function') return finish(meId);
    return safeCall(function () { return store.getSession(); }, null).then(function (sess) {
      const sid = sess && ((sess.user && sess.user.id) || sess.userId || sess.id);
      return finish(sid ? String(sid) : '');
    });
  });
}

// ---------------- 纯函数关联引擎 ----------------

function computeGraph(sources, opts) {
  const s = sources || {};
  const o = opts || {};
  const now = typeof o.now === 'number' && isFinite(o.now) ? o.now : Date.now();
  const meId = o.meId !== undefined && o.meId !== null && o.meId !== ''
    ? String(o.meId)
    : normStr(s.meId);
  const members = Array.isArray(s.members) ? s.members : [];
  const hsMod = lazyRequireHomeStore();
  const hsSensitive = (hsMod && typeof hsMod.isSensitiveCategory === 'function')
    ? hsMod.isSensitiveCategory.bind(hsMod)
    : null;

  function isSensitiveItem(it) {
    const cat = normStr(it.category);
    const title = normStr(it.title);
    if (typeof o.sensitiveFn === 'function') {
      try { if (o.sensitiveFn(cat)) return true; } catch (e) { /* ignore */ }
    }
    if (hsSensitive) {
      try { if (hsSensitive(cat)) return true; } catch (e) { /* ignore */ }
    }
    return DEFAULT_SENSITIVE_RE.test(cat) || TITLE_SECRET_RE.test(title);
  }

  function canUseMemory(m) {
    return m && m.id !== undefined && m.id !== null && normStr(m.name) !== '' && !(Number(m.deletedAt) > 0);
  }
  function canUseTask(t) {
    return t && t.id !== undefined && t.id !== null && normStr(t.title) !== '' && !(Number(t.deletedAt) > 0);
  }
  function canUseItem(it) {
    if (!it || it.id === undefined || it.id === null) return false;
    if (Number(it.deletedAt) > 0 || Number(it.deleted_at) > 0) return false;
    if (!normStr(it.title) && !normStr(it.category)) return false;
    if (normStr(it.visibility) === 'only_me' && normStr(it.ownerId)) {
      return String(it.ownerId) === String(meId || '');
    }
    return true;
  }

  const nodes = new Map();
  const memoryNodes = [];
  const taskList = []; // { key, t, updatedMs, srcTitle }
  const itemList = []; // { key, it, title, sensitive, expired }

  function nodeMeta(node) {
    if (node.type === 'memory') return KIND_META[node.kind] || KIND_META.prefer;
    return KIND_META[node.type] || KIND_META.item;
  }

  (Array.isArray(s.memories) ? s.memories : []).forEach(function (m) {
    if (!canUseMemory(m)) return;
    const key = 'memory:' + String(m.id);
    const kind = (m.kind === 'person' || m.kind === 'place' || m.kind === 'prefer') ? m.kind : 'prefer';
    const node = {
      key: key,
      type: 'memory',
      kind: kind,
      title: normStr(m.name),
      sub: normStr(m.detail),
      refId: String(m.id),
      visibility: 'family',
      demo: !!m.demo,
      linkCount: 0,
      raw: { id: String(m.id), name: normStr(m.name), kind: kind, detail: normStr(m.detail) },
    };
    nodes.set(key, node);
    memoryNodes.push(node);
  });

  (Array.isArray(s.tasks) ? s.tasks : []).forEach(function (t) {
    if (!canUseTask(t)) return;
    const key = 'task:' + String(t.id);
    if (nodes.has(key)) return;
    const title = normStr(t.title);
    const location = normStr(t.location);
    const vis = normStr(t.visibility) || 'family';
    const updatedMs = toMs(t.updatedAt) || toMs(t.dueAt) || 0;
    const state = normStr(t.state) || 'pending';
    const ownerId = normStr(t.ownerId);
    // only_me 任务若非本人创建，来源标签隐藏具体标题，防止标签侧信道泄露
    const maskedSrc = vis === 'only_me' && ownerId && ownerId !== meId ? '仅自己可见的任务' : title;
    nodes.set(key, {
      key: key,
      type: 'task',
      kind: 'task',
      title: title,
      sub: location,
      refId: String(t.id),
      visibility: vis,
      state: state,
      dueAt: toMs(t.dueAt),
      location: location,
      linkCount: 0,
      raw: { id: String(t.id), title: title, location: location, state: state },
    });
    taskList.push({ key: key, t: t, title: title, srcTitle: maskedSrc, updatedMs: updatedMs });
  });

  (Array.isArray(s.items) ? s.items : []).forEach(function (it) {
    if (!canUseItem(it)) return;
    const key = 'item:' + String(it.id);
    if (nodes.has(key)) return;
    const sensitive = isSensitiveItem(it);
    const cat = normStr(it.category);
    const location = normStr(it.location);
    const space = normStr(it.space);
    const displayTitle = sensitive ? (cat || '家记') : (normStr(it.title) || cat || '家记');
    const expMs = toMs(it.expireAt);
    const node = {
      key: key,
      type: 'item',
      kind: 'item',
      title: displayTitle,
      sub: space || location,
      refId: String(it.id),
      visibility: normStr(it.visibility) || 'family',
      category: cat,
      location: location,
      space: space,
      expireAt: it.expireAt || null,
      linkCount: 0,
      raw: { id: String(it.id), category: cat, location: location, space: space },
    };
    nodes.set(key, node);
    itemList.push({
      key: key,
      it: it,
      matchTitle: normStr(it.title),
      title: displayTitle,
      sensitive: sensitive,
      expired: !!(expMs && expMs < now),
    });
  });

  // ---------------- 边贡献收集与无向合并 ----------------
  const pairMap = new Map();

  function addContrib(ka, kb, kind, w, label, srcTitle, at, flags) {
    if (!ka || !kb || ka === kb || !nodes.has(ka) || !nodes.has(kb)) return;
    const aKey = ka < kb ? ka : kb;
    const bKey = ka < kb ? kb : ka;
    const id = aKey + '|' + bKey;
    let e = pairMap.get(id);
    if (!e) {
      e = {
        id: id,
        aKey: aKey,
        bKey: bKey,
        sumW: 0,
        kindWeights: {},
        labels: {},
        srcMap: new Map(),
        lastAt: 0,
        staleDone: false,
        expired: false,
      };
      pairMap.set(id, e);
    }
    e.sumW += w;
    e.kindWeights[kind] = (e.kindWeights[kind] || 0) + w;
    if (!e.labels[kind]) e.labels[kind] = label;
    if (srcTitle && !e.srcMap.has(srcTitle)) e.srcMap.set(srcTitle, at || 0);
    if (at && at > e.lastAt) e.lastAt = at;
    if (flags) {
      if (flags.staleDone) e.staleDone = true;
      if (flags.expired) e.expired = true;
    }
  }

  function taskFlags(entry) {
    const t = entry.t;
    const stale = t.state === 'done' && (now - (entry.updatedMs || 0)) > 30 * DAY;
    return { staleDone: stale };
  }

  // 人物 / 偏好记忆与成员索引
  const personMemories = memoryNodes.filter(function (n) { return n.kind === 'person'; });
  const preferOrPerson = memoryNodes.filter(function (n) { return n.kind === 'person' || n.kind === 'prefer'; });
  const placeMemories = memoryNodes.filter(function (n) { return n.kind === 'place'; });

  function personNodeForMember(m) {
    if (!m) return null;
    const found = personMemories.filter(function (n) { return isMemberAliasMatch(n.title, m); });
    return found.length ? found[0] : null;
  }

  // 1) assignee：task.assigneeId == member.id → person 记忆 ↔ task（+2）
  taskList.forEach(function (entry) {
    const aid = normStr(entry.t.assigneeId);
    if (!aid) return;
    const m = members.filter(function (mm) { return normStr(mm.id) === aid; })[0];
    if (!m) return;
    const pNode = personNodeForMember(m);
    if (pNode) {
      addContrib(pNode.key, entry.key, 'assignee', 2, '负责 · ' + normStr(m.name), entry.srcTitle, entry.updatedMs, taskFlags(entry));
    }
  });

  // 同时支持无 assigneeId 但 task.assignee 姓名精确等于成员名的兜底（仅 +2 归属到成员别名）
  taskList.forEach(function (entry) {
    if (normStr(entry.t.assigneeId)) return;
    const aname = normStr(entry.t.assignee);
    if (!aname) return;
    const m = members.filter(function (mm) { return normStr(mm.name) === aname; })[0];
    if (!m) return;
    const pNode = personNodeForMember(m);
    if (pNode) {
      addContrib(pNode.key, entry.key, 'assignee', 2, '负责 · ' + aname, entry.srcTitle, entry.updatedMs, taskFlags(entry));
    }
  });

  // 2) belong ①：item.belongTo == member.id → item ↔ 同名 person 记忆（+2）
  itemList.forEach(function (ientry) {
    const bt = normStr(ientry.it.belongTo);
    if (!bt || bt === 'family') return;
    const m = members.filter(function (mm) { return normStr(mm.id) === bt; })[0];
    if (!m) return;
    const pNode = personNodeForMember(m);
    if (pNode) {
      addContrib(pNode.key, ientry.key, 'belong', 2, '归属 · ' + normStr(m.name), '', toMs(ientry.it.updatedAt), { expired: ientry.expired });
    }
  });

  // 3) alias（物品侧）：person 记忆命中成员姓名/别名，且 item.title 包含成员别名 → item ↔ person 记忆（+2）
  personMemories.forEach(function (pNode) {
    members.forEach(function (m) {
      if (!isMemberAliasMatch(pNode.title, m)) return;
      const aliases = Array.isArray(m.aliases)
        ? m.aliases
        : (typeof m.aliases === 'string' ? m.aliases.split(/[,，、\s]+/) : []);
      const aliasList = aliases.map(normStr).filter(function (a) { return a.length >= 2; });
      itemList.forEach(function (ientry) {
        const rawTitle = normStr(ientry.it.title);
        if (!rawTitle) return;
        const hit = aliasList.some(function (al) { return rawTitle.indexOf(al) >= 0; });
        if (hit) {
          addContrib(pNode.key, ientry.key, 'alias', 2, '成员绑定 · ' + (aliases[0] || m.name), '', toMs(ientry.it.updatedAt), { expired: ientry.expired });
        }
      });
    });
  });

  // 2) belong ②：记忆两两名称互相包含且较短长度 ≥2（+2）
  for (let i = 0; i < memoryNodes.length; i++) {
    for (let j = i + 1; j < memoryNodes.length; j++) {
      const a = memoryNodes[i], b = memoryNodes[j];
      const na = a.title, nb = b.title;
      if (Math.min(na.length, nb.length) < 2) continue;
      if (na.indexOf(nb) >= 0 || nb.indexOf(na) >= 0) {
        addContrib(a.key, b.key, 'belong', 2, '名称归属', '', 0, null);
      }
    }
  }

  // 4) cooccur + 7) samePlace 基础：任务文本共现与地点命中
  const placeTaskHits = new Map(); // placeKey -> Map(taskKey -> entry)
  taskList.forEach(function (entry) {
    const t = entry.t;
    const text = (normStr(t.title) + ' ' + normStr(t.rawText)).trim();
    const loc = normStr(t.location);
    const matchedPeople = preferOrPerson.filter(function (p) {
      return p.title.length >= 2 && text.indexOf(p.title) >= 0;
    });
    const matchedPlaces = placeMemories.filter(function (l) {
      if (l.title.length < 2 || !loc) return false;
      return loc.indexOf(l.title) >= 0 || loc.length >= 2 && l.title.indexOf(loc) >= 0;
    });

    matchedPlaces.forEach(function (l) {
      if (!placeTaskHits.has(l.key)) placeTaskHits.set(l.key, new Map());
      placeTaskHits.get(l.key).set(entry.key, entry);
    });

    matchedPeople.forEach(function (p) {
      matchedPlaces.forEach(function (l) {
        addContrib(p.key, l.key, 'cooccur', 1, '共现', entry.srcTitle, entry.updatedMs, taskFlags(entry));
      });
      addContrib(p.key, entry.key, 'cooccur', 1, '共现', entry.srcTitle, entry.updatedMs, taskFlags(entry));
    });
  });

  // 7) samePlace：同一地点被 ≥2 条不同 task 命中 → place ↔ task（+1，星型不两两全连）
  placeTaskHits.forEach(function (taskMap, pKey) {
    if (taskMap.size < 2) return;
    taskMap.forEach(function (entry) {
      addContrib(pKey, entry.key, 'samePlace', 1, '同地点', entry.srcTitle, entry.updatedMs, taskFlags(entry));
    });
  });

  // 5) located：item.location / item.space 与 place 记忆名互相包含（子串 ≥2）（+1）
  itemList.forEach(function (ientry) {
    const it = ientry.it;
    const loc = normStr(it.location);
    const sp = normStr(it.space);
    placeMemories.forEach(function (l) {
      const pn = l.title;
      if (pn.length < 2) return;
      const hitLoc = loc && (loc.indexOf(pn) >= 0 || (loc.length >= 2 && pn.indexOf(loc) >= 0));
      const hitSp = sp && (sp.indexOf(pn) >= 0 || (sp.length >= 2 && pn.indexOf(sp) >= 0));
      if (hitLoc || hitSp) {
        addContrib(l.key, ientry.key, 'located', 1, '位置 · ' + (loc || sp || pn), '', toMs(it.updatedAt), { expired: ientry.expired });
      }
    });
  });

  // 6) due：task.dueAt 与 item.expireAt 相差 ≤3 天，且名称命中或共享位置/空间（+1）
  taskList.forEach(function (entry) {
    const tMs = toMs(entry.t.dueAt);
    if (!tMs) return;
    itemList.forEach(function (ientry) {
      const iMs = toMs(ientry.it.expireAt);
      if (!iMs || Math.abs(tMs - iMs) > 3 * DAY) return;
      const loc = normStr(entry.t.location);
      const iLoc = normStr(ientry.it.location);
      const iSp = normStr(ientry.it.space);
      const titleHit = ientry.matchTitle.length >= 2 && entry.title.indexOf(ientry.matchTitle) >= 0;
      const locHit = !!(iSp && (entry.title.indexOf(iSp) >= 0 || loc.indexOf(iSp) >= 0 || iLoc === iSp)) || !!(loc && iLoc && loc === iLoc);
      if (titleHit || locHit) {
        addContrib(entry.key, ientry.key, 'due', 1, '到期/日程相近', entry.srcTitle, Math.max(entry.updatedMs, tMs), taskFlags(entry));
      }
    });
  });

  // ---------------- 汇总输出 ----------------
  const allEdges = [];
  pairMap.forEach(function (e) {
    let bestKind = KIND_PRIORITY[0];
    let bestW = -1;
    KIND_PRIORITY.forEach(function (k) {
      const w = e.kindWeights[k] || 0;
      if (w > bestW) { bestW = w; bestKind = k; }
    });
    let factor = 1;
    if (e.staleDone) factor *= 0.5;
    if (e.expired) factor *= 0.5;
    const weight = Math.max(1, Math.round(e.sumW * factor));
    const strong = weight >= 2;
    const sources = Array.from(e.srcMap.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .map(function (x) { return x[0]; })
      .slice(0, 3);
    const lastAt = e.lastAt || 0;
    const daysSince = lastAt > 0 ? Math.max(0, (now - lastAt) / DAY) : 0;
    const recency = 1 / (1 + daysSince / 14);
    const score = Math.round((weight * 0.7 + recency * 0.3) * 10000) / 10000;
    const kindLabel = EDGE_KIND_LABEL[bestKind] || bestKind;
    allEdges.push({
      id: e.id,
      aKey: e.aKey,
      bKey: e.bKey,
      weight: weight,
      kind: bestKind,
      kinds: Object.keys(e.kindWeights).filter(function (k) { return e.kindWeights[k] > 0; }),
      kindLabel: kindLabel,
      strong: strong,
      label: e.labels[bestKind] || kindLabel,
      sources: sources,
      lastAt: lastAt,
      score: score,
    });
  });

  allEdges.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (b.weight !== a.weight) return b.weight - a.weight;
    return b.lastAt - a.lastAt;
  });

  const linkCounts = {};
  allEdges.forEach(function (e) {
    const na = nodes.get(e.aKey), nb = nodes.get(e.bKey);
    if (na && na.type === 'memory') na.linkCount += 1;
    if (nb && nb.type === 'memory') nb.linkCount += 1;
    linkCounts[e.aKey] = (linkCounts[e.aKey] || 0) + 1;
    linkCounts[e.bKey] = (linkCounts[e.bKey] || 0) + 1;
  });

  function toRelRow(e) {
    const na = nodes.get(e.aKey) || {};
    const nb = nodes.get(e.bKey) || {};
    const ma = nodeMeta(na), mb = nodeMeta(nb);
    return {
      id: e.id,
      aKey: e.aKey,
      bKey: e.bKey,
      aLabel: na.title || '',
      bLabel: nb.title || '',
      aKind: na.kind || '',
      bKind: nb.kind || '',
      aType: na.type || '',
      bType: nb.type || '',
      aKindLabel: ma.label,
      bKindLabel: mb.label,
      kindColorA: ma.color,
      kindColorB: mb.color,
      kind: e.kind,
      kindLabel: e.kindLabel,
      kindEdgeLabel: e.label,
      weight: e.weight,
      weightText: e.kindLabel + ' · ' + e.weight,
      strong: e.strong,
      srcText: e.sources.length ? '来源：' + e.sources.slice(0, 2).join(' / ') : e.label,
      score: e.score,
    };
  }

  const relRows = allEdges.filter(function (e) { return e.strong; }).slice(0, 20).map(toRelRow);
  const weakRows = allEdges.filter(function (e) { return !e.strong; }).slice(0, 20).map(toRelRow);

  const sortedMemories = memoryNodes.slice().sort(function (a, b) {
    if ((b.linkCount || 0) !== (a.linkCount || 0)) return (b.linkCount || 0) - (a.linkCount || 0);
    return a.title.localeCompare(b.title);
  });

  const memoryRows = sortedMemories.map(function (n) {
    const meta = KIND_META[n.kind] || KIND_META.prefer;
    return {
      id: n.refId,
      key: n.key,
      name: n.title,
      detail: n.sub,
      kind: n.kind,
      kindLabel: meta.label,
      kindClass: meta.cls,
      linkCount: n.linkCount || 0,
      demo: !!n.demo,
    };
  });

  const unlinked = sortedMemories.filter(function (n) { return !n.linkCount; }).map(function (n) {
    const meta = KIND_META[n.kind] || KIND_META.prefer;
    return { key: n.key, id: n.refId, name: n.title, kind: n.kind, kindLabel: meta.label };
  });

  const relTotal = relRows.length;
  const defaultTab = (memoryNodes.length >= 15 && relTotal >= 10) ? 'rel' : 'mem';

  return {
    nodes: nodes,
    edges: allEdges,
    memoryRows: memoryRows,
    relRows: relRows,
    weakRows: weakRows,
    unlinked: unlinked,
    relTotal: relTotal,
    defaultTab: defaultTab,
  };
}

// 供一跳抽屉使用的邻域查询（按权重/最近时间排序，最多 max 条，默认 6）
function neighborsOf(graph, key, max) {
  const limit = typeof max === 'number' ? max : 6;
  if (!graph || !graph.edges || !graph.nodes) return [];
  const out = [];
  graph.edges.forEach(function (e) {
    let otherKey = '';
    if (e.aKey === key) otherKey = e.bKey;
    else if (e.bKey === key) otherKey = e.aKey;
    else return;
    const node = graph.nodes.get(otherKey);
    if (node) out.push({ key: otherKey, node: node, edge: e, weight: e.weight, score: e.score });
  });
  out.sort(function (a, b) {
    if (b.weight !== a.weight) return b.weight - a.weight;
    return b.edge.lastAt - a.edge.lastAt;
  });
  return out.slice(0, limit);
}

// 一跳抽屉白名单数据：只输出节点展示标题、分类、位置/空间与关系标签，绝不带 value / note
function buildDrawer(graph, key) {
  const node = graph && graph.nodes ? graph.nodes.get(key) : null;
  if (!node) return null;
  const isMemKind = node.kind === 'person' || node.kind === 'place' || node.kind === 'prefer';
  const meta = isMemKind ? KIND_META[node.kind] : (KIND_META[node.type] || KIND_META.item);
  const nb = neighborsOf(graph, key, 6);
  const rels = [], tasks = [], items = [];
  nb.forEach(function (x) {
    const n = x.node;
    const wText = x.edge.kindLabel + ' · ' + x.weight;
    if (n.type === 'memory') {
      rels.push({
        key: n.key,
        title: n.title,
        kindLabel: (KIND_META[n.kind] || KIND_META.prefer).label,
        weightText: wText,
        edgeLabel: x.edge.label,
      });
    } else if (n.type === 'task') {
      tasks.push({ key: n.key, id: n.refId, title: n.title, location: n.sub || '', weightText: wText });
    } else if (n.type === 'item') {
      items.push({
        key: n.key,
        title: n.title,
        category: n.category || '',
        location: n.location || '',
        space: n.space || '',
        weightText: wText,
        expanded: false,
      });
    }
  });
  return {
    key: node.key,
    title: node.title,
    sub: node.sub || '',
    typeLabel: meta.label,
    type: node.type,
    totalLinks: node.linkCount || nb.length,
    canOpenTask: node.type === 'task',
    selfTaskId: node.type === 'task' ? node.refId : '',
    selfItem: node.type === 'item' ? {
      title: node.title,
      category: node.category || '',
      location: node.location || '',
      space: node.space || '',
    } : null,
    rels: rels,
    tasks: tasks,
    items: items,
  };
}

module.exports = {
  loadSources: loadSources,
  computeGraph: computeGraph,
  neighborsOf: neighborsOf,
  buildDrawer: buildDrawer,
  KIND_META: KIND_META,
  EDGE_KIND_LABEL: EDGE_KIND_LABEL,
};
