// 家序 · AI 结构化解析（本地规则引擎，非真实模型调用）
// 设计原则：只输出草稿；时间/负责人不确定时标记 needsConfirm；失败时保留原话。
// 支持：中文数字时间（七点半/三点/十点十五）、无锚点默认今天、成员别名、第一人称负责人兜底、
//       否定句识别、三层地点识别、多时间候选、置信度打分、外部引擎注入（ctx.engine）。

const RULES = require('./rules');
const amountEngine = require('./amount');

const WEEKDAYS = RULES.WEEKDAYS;

// 正式模式没有默认成员：人名只从用户实际配置的成员里匹配。
// 演示模式由 collect.js 注入 demo 成员，示例话术仍可正常解析。
// 若保留硬编码人设，正式模式即使成员为空也会解析出「朵朵/冯舒雅」，造成示例身份泄漏。
const DEFAULT_MEMBERS = [];

// 视图分类关键词。
// wait_other：明确在等外部结果（等退款/审核/到账…）。
// follow_up：需要主动跟进或回复（跟进/问问/问一下/催…）。
// 词表用「子串包含」匹配，故「问一下」需单列——「问问」匹配不到它。
const VIEW_HINTS = [
  { key: 'wait_other', words: ['等', '退款', '审核', '回复', '到账', '发我', '寄来', '没到', '还没', '未到'] },
  { key: 'follow_up', words: ['跟进', '下次看', '回头', '问问', '问一下', '问下', '再看看', '催'] },
];

const CN_NUM = {
  '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
};

// 地点候选尾部动作词：截到这里之前的内容才可能是地址。
const TRAIL_VERBS = /(拿|取|接|送|买|办|交|看|找|吃|喝|玩|上课|下课|写|做|开|见|等|聊|问|谈|签|搬|修|洗|睡|体检|缴费|回来|回|上班|下班).*$/;

// 置信度权重：四个字段各自贡献，合计 1.0。
const CONF_WEIGHT = { dueAt: 0.4, location: 0.2, assignee: 0.2, title: 0.2 };

// 中文数字转数字，支持 0-99（十 / 十五 / 二十三 / 二十 / 两）。
function cn2num(input) {
  if (input === undefined || input === null) return NaN;
  const s = String(input).trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s.indexOf('十') === -1) {
    return s.length === 1 && CN_NUM[s] !== undefined ? CN_NUM[s] : NaN;
  }
  const idx = s.indexOf('十');
  const left = s.slice(0, idx);
  const right = s.slice(idx + 1);
  const tens = left ? CN_NUM[left] : 1;
  const ones = right ? CN_NUM[right] : 0;
  if (tens === undefined || ones === undefined) return NaN;
  return tens * 10 + ones;
}

// 空草稿骨架，同时作为外部引擎返回值的默认值来源。
function baseDraft(text) {
  return {
    title: '', note: '', location: '', assignee: '', visibility: 'core_family',
    viewType: 'todo', repeat: '', dueAt: 0, dueText: '', expired: false,
    needsConfirm: [], isTrip: false, rawText: text,
    negated: false, negationWord: '', altTimes: [], confidence: 0,
    // 金额：只做识别并写入 draft，保存时只存本机；标题与备注同步剥离数字，避免随云端同步。
    amount: 0, amountAmbiguous: false,
    // 目的地天气：tripDate 独立于 dueAt（dueAt 可能是订票截止日）；
    // tripWeatherOff 为用户纠错开关，编辑入口可关闭该条天气而不改事务本身。
    trip: null, tripDate: 0, tripWeatherOff: false,
    // 地点推断：显式抽取写入 location；推断结果写独立字段，绝不进 confidence。
    locationInferred: false, locationCandidates: [],
    // 重要日子（NLP 识别纪念日/忌日）：非空即归档为 kind='birthday' 的重要日子；
    // sinceYear 为原话里给出的起始年份（如「2018年5月20日 结婚纪念日」），用于「第 N 周年」。
    eventType: '', sinceYear: 0,
  };
}

// 用骨架补齐外部引擎返回值，原话永远以调用方传入为准。
function fillDraft(d, text) {
  const base = baseDraft(text);
  const out = {};
  Object.keys(base).forEach(function (k) {
    out[k] = (d[k] === undefined || d[k] === null) ? base[k] : d[k];
  });
  out.rawText = text;
  return out;
}

// 金额后处理：识别金额写入 draft.amount，并从标题/备注剥离数字（金额只存本机）。
// 放在 parseText 出口统一处理，本地规则与外部引擎两条路径都覆盖。
function applyAmount(draft, text) {
  if (!draft) return draft;
  var am = amountEngine.extractAmount(text || draft.title || '');
  if (!am.amount) return draft;
  draft.amount = am.amount;
  draft.amountAmbiguous = !!am.ambiguous;
  if (draft.title) {
    var t = amountEngine.stripAmount(draft.title);
    if (t) draft.title = t;
  }
  if (draft.note) draft.note = amountEngine.stripAmount(draft.note);
  return draft;
}

// 将一句话解析为结构化草稿。ctx = { members?, me?, now?, engine? }
// ctx.engine 为可替换引擎（未来接云函数 LLM）：签名为 (text, ctx) => draft。
function parseText(raw, ctx) {
  const text = String(raw || '').trim();
  if (ctx && typeof ctx.engine === 'function') {
    let ext = null;
    try { ext = ctx.engine(text, ctx); } catch (e) { ext = null; }
    if (ext && ext.title) return applyAmount(fillDraft(ext, text), text);
  }

  const members = (ctx && ctx.members) ? ctx.members : DEFAULT_MEMBERS;
  const me = (ctx && ctx.me) ? ctx.me : null;
  const draft = baseDraft(text);
  if (!text) return draft;

  // 停顿改口：去掉「不对」「我是说」「改成」之前的修正段（保留「不是」以免误伤否定句）。
  let normalized = text;
  const revokeMatch = normalized.match(/(.*?)(?:不对|我是说|改成|改成是)(.+)$/);
  if (revokeMatch) normalized = revokeMatch[2].trim();

  // 否定 / 完成态识别：只做标记，不在解析层拦截。
  const negWord = detectNegation(normalized);
  if (negWord) {
    draft.negated = true;
    draft.negationWord = negWord;
  }

  // 行程识别（招牌能力）
  const trip = parseTrip(normalized, ctx && ctx.now);
  if (trip) {
    draft.isTrip = true;
    draft.title = trip.title;
    draft.location = trip.location;
    draft.dueAt = trip.dueAt;
    draft.dueText = trip.dueText;
    draft.note = trip.note;
    draft.trip = trip.trip;
    draft.tripDate = trip.tripDate;
    draft.altTimes = trip.altTimes;
    // 出行日无法确定时明确交回用户，而不是用订票截止日冒充出行日。
    if (trip.needsTripConfirm) draft.needsConfirm.push('出行日待确认，天气提醒暂不可用');
  } else {
    const pt = parseTime(normalized, ctx && ctx.now);
    draft.dueAt = pt.dueAt;
    draft.dueText = pt.text;
    draft.expired = pt.expired;
    draft.altTimes = pt.altTimes;
    draft.title = cleanTitle(normalized, pt.strip, members);
    draft.location = matchLocation(normalized);
  }

  // 负责人（别名匹配 + 第一人称兜底）
  draft.assignee = matchAssignee(normalized, members, me);

  // 重复规则
  // 周期词表覆盖家庭高频场景：每周/每天/每月/每季度/每学期/每半年/定期。
  if (/每周|每个周|天天|每天|每月|每季度|每学期|每半年|定期/.test(normalized)) {
    const rm = normalized.match(/每(周[一二三四五六日天]|月|季度|学期|半年|天)/);
    draft.repeat = rm ? '每' + rm[1] : '重复';
  }

  // 重要日子 NLP 识别：明确日期 + 纪念日/忌日关键词 → 归入家庭档案「重要日子」，
  // 默认仅自己、每年提醒（纪念日提前 3 天，忌日当天）。没有日期时不归类，避免生成无日期纪念日。
  if (draft.dueAt) {
    if (/忌日|祭日|忌辰/.test(normalized)) draft.eventType = 'memorial';
    else if (/纪念日|纪念周年|周年纪念/.test(normalized)) draft.eventType = 'anniversary';
  }
  if (draft.eventType) {
    draft.repeat = '每年';
    draft.visibility = 'only_me';
    const ym = normalized.match(/(?:^|[^\d])(\d{4})\s*年/);
    if (ym) {
      const yy = parseInt(ym[1], 10);
      if (yy >= 1900 && yy <= 2100) draft.sinceYear = yy;
    }
    // 去掉「每年」「2018年」等时间前缀残留，标题只留纪念日/忌日名称。
    draft.title = String(draft.title || '')
      .replace(/^\s*每年(?:的)?\s*/, '')
      .replace(/^\s*\d{4}\s*年\s*/, '')
      .trim();
    if (!draft.title) draft.title = draft.eventType === 'memorial' ? '忌日' : '纪念日';
    if (draft.dueText) draft.dueText = '每年' + draft.dueText.replace(/^每年/, '');
  }

  // 视图分类
  for (let i = 0; i < VIEW_HINTS.length; i++) {
    const h = VIEW_HINTS[i];
    for (let j = 0; j < h.words.length; j++) {
      if (normalized.indexOf(h.words[j]) !== -1) { draft.viewType = h.key; break; }
    }
    if (draft.viewType !== 'todo') break;
  }

  // 交接判定：把事情明确交给另一个家庭成员执行 → 属于「等对方」。
  // 仅在句中出现「让/叫/给/由 + 已知成员名」且带交接类动词时生效；
  // 负责人是「我」时不生效（自己做的事仍是待我处理）。
  // 该规则优先于关键词分类：关键词表无法表达「谁该接」这层语义。
  if (draft.viewType === 'todo' && draft.assignee) {
    var handover = detectHandover(normalized, draft.assignee, members, me);
    if (handover) draft.viewType = 'wait_other';
  }

  // 隐私：涉及身体/健康默认仅自己
  if (/生理期|忌口|病历|体检报告|血压|血糖/.test(normalized)) draft.visibility = 'only_me';

  // 置信度：缺项越多分越低，供 UI 决定是否整体提示核对。
  draft.confidence = scoreConfidence(draft);

  // 关键字段缺失标记
  if (!draft.assignee) draft.needsConfirm.push('负责人');
  if (!draft.dueAt) {
    // 模糊时间（改天/有空/找个时间）不默认成今天，直接把选择权交回用户。
    draft.needsConfirm.push(matchVagueTime(normalized) ? '时间表达无法确定，请手动选择' : '时间');
  } else if (draft.expired) draft.needsConfirm.push('时间已过，确认为今天？');
  // 行程多锚点已有「出行日待确认」这条更有行动价值的提示，不再叠加「识别到N个时间」。
  if (draft.altTimes.length > 0 && !draft.needsConfirm.some(function (x) {
    return x.indexOf('出行日待确认') === 0;
  })) draft.needsConfirm.push('识别到 ' + (draft.altTimes.length + 1) + ' 个时间');
  if (draft.negated) {
    draft.needsConfirm.push(isDoneWord(negWord) ? '疑似已完成语义' : '疑似否定/取消语义');
  }
  if (draft.confidence < 0.5 && draft.needsConfirm.length === 0) {
    draft.needsConfirm.push('解析把握较低，请核对');
  }
  return applyAmount(draft, text);
}

// 否定 / 完成态检测。返回命中的词，未命中返回空串。
function detectNegation(text) {
  let t = String(text || '');
  // 先整体剔除「语义仍是要执行」的短语，避免「别忘了」被当成否定。
  RULES.NEGATION_EXCLUDE.forEach(function (w) { t = t.split(w).join(''); });
  for (let i = 0; i < RULES.NEGATION_WORDS.length; i++) {
    if (t.indexOf(RULES.NEGATION_WORDS[i]) !== -1) return RULES.NEGATION_WORDS[i];
  }
  for (let j = 0; j < RULES.DONE_WORDS.length; j++) {
    if (t.indexOf(RULES.DONE_WORDS[j]) !== -1) return RULES.DONE_WORDS[j];
  }
  return '';
}

function isDoneWord(word) {
  if (!word) return false;
  return RULES.DONE_WORDS.indexOf(word) !== -1;
}

// 是否包含无法落成具体日期的模糊时间表达（改天/有空/找个时间…）
function matchVagueTime(text) {
  const t = String(text || '');
  for (let i = 0; i < RULES.VAGUE_TIME.length; i++) {
    if (t.indexOf(RULES.VAGUE_TIME[i]) !== -1) return RULES.VAGUE_TIME[i];
  }
  return '';
}

function scoreConfidence(draft) {
  let s = 0;
  if (draft.dueAt) s += CONF_WEIGHT.dueAt;
  // 推断地点不计入置信度：否则「接孩子放学」从 0.6 虚高到 0.8，
  // 会让 shouldRefine(<0.8) 不再触发 LLM 纠错，并掩盖低置信核对提示。
  if (draft.location && !draft.locationInferred) s += CONF_WEIGHT.location;
  if (draft.assignee) s += CONF_WEIGHT.assignee;
  if (draft.title && draft.title.replace(/\s/g, '').length >= 2) s += CONF_WEIGHT.title;
  return Math.round(s * 100) / 100;
}

// ---- 日期计算工具（parseTime / parseTimeHint 共用）----
function at9(d) {
  const x = new Date(d.getTime());
  x.setHours(9, 0, 0, 0);
  return x.getTime();
}

// 本周一 00:00（中文习惯：周一为一周之首）
function mondayOf(now) {
  const d = new Date(now.getTime());
  d.setHours(0, 0, 0, 0);
  const wd = d.getDay();
  d.setDate(d.getDate() + (wd === 0 ? -6 : 1 - wd));
  return d;
}

// 周几汉字 -> 1..7（周一=1，周日=7）；非法返回 0
function weekdayIndex(ch) {
  const v = WEEKDAYS['周' + ch];
  if (v === undefined) return 0;
  return v === 0 ? 7 : v;
}

function lastDayOfMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}

// 生成「相对当前月偏移 monthOffset 个月、第 dom 天」的日期；非法日期（如 2/30）返回 null
function buildMonthDay(now, monthOffset, dom) {
  if (!(dom >= 1 && dom <= 31)) return null;
  const d = new Date(now.getFullYear(), now.getMonth() + (monthOffset || 0), dom);
  if (d.getDate() !== dom) return null;
  return d;
}

// 月末：offset=0 当前月，1 下个月
function monthEnd(now, offset) {
  const y = now.getFullYear();
  const m = now.getMonth() + (offset || 0);
  return new Date(y, m, lastDayOfMonth(y, m));
}

// 解析时间。返回 { dueAt, text, strip, hasClock, expired, altTimes }
// strip 为需要从标题中剥离的原句子串；无日期锚点时默认锚定今天，已过则标 expired（不顺延）。
function parseTime(text, now) {
  now = now || new Date();
  const day = 86400000;
  let dateAnchor = 0;
  let dateLabel = '';
  let dueAt = 0;
  let hasClock = false;
  let expired = false;
  const strip = [];
  const altTimes = [];

  // ---- 日期锚点：按特异性从高到低匹配，命中即停 ----
  const todayStart = new Date(now.getTime());
  todayStart.setHours(0, 0, 0, 0);
  let anchor = null; // { ts, label, stripText, past }

  // 1) 下周X / 下星期X（跨周，必须早于「周X」匹配，否则会被当成本周）
  const mNextWeekday = text.match(/下(?:个)?(?:周|星期)([一二三四五六日天])/);
  if (mNextWeekday) {
    const idx = weekdayIndex(mNextWeekday[1]);
    if (idx) {
      const d = new Date(mondayOf(now).getTime() + (7 + idx - 1) * day);
      anchor = { ts: at9(d), label: '下周' + mNextWeekday[1], stripText: mNextWeekday[0] };
    }
  }

  // 2) 下周（无周几）→ 下周一
  if (!anchor) {
    const mNextWeek = text.match(/下(?:个)?(?:周|星期)(?![一二三四五六日天])/);
    if (mNextWeek) {
      const d = new Date(mondayOf(now).getTime() + 7 * day);
      anchor = { ts: at9(d), label: '下周', stripText: mNextWeek[0] };
    }
  }

  // 3) 本周X / 这周X / 这个星期X（允许落在过去，标 expired 交用户确认）
  if (!anchor) {
    const mThisWeekday = text.match(/(?:本|这)(?:个)?(?:周|星期)([一二三四五六日天])/);
    if (mThisWeekday) {
      const idx = weekdayIndex(mThisWeekday[1]);
      if (idx) {
        const d = new Date(mondayOf(now).getTime() + (idx - 1) * day);
        anchor = {
          ts: at9(d), label: '本周' + mThisWeekday[1], stripText: mThisWeekday[0],
          past: d.getTime() < todayStart.getTime(),
        };
      }
    }
  }

  // 4) 周X / 星期X：原有行为，取最近的将来
  if (!anchor) {
    const wk = text.match(/(?:周|星期)[一二三四五六日天]/);
    if (wk) {
      const target = WEEKDAYS[wk[0]];
      const cur = now.getDay();
      let delta = (target - cur + 7) % 7;
      if (delta === 0) delta = 7;
      const base = new Date(now.getTime() + delta * day);
      anchor = { ts: at9(base), label: wk[0], stripText: wk[0] };
    }
  }

  // 5) 相对天数
  if (!anchor) {
    const rel = text.match(/(大后天|今天|明天|后天)/);
    if (rel) {
      const offset = { '今天': 0, '明天': 1, '后天': 2, '大后天': 3 }[rel[1]];
      const base = new Date(now.getTime() + offset * day);
      anchor = { ts: at9(base), label: rel[1], stripText: rel[1] };
    }
  }

  // 5.5) 每月X号 / 每月末：周期锚点优先于裸「N号」与一次性「月底」，避免被当成本月某天而丢失锚点
  if (!anchor) {
    const mMonthlyDay = text.match(/每(?:个)?月\s*([零〇一二三四五六七八九十两\d]{1,3})\s*[号日]/);
    if (mMonthlyDay) {
      const dom = cn2num(mMonthlyDay[1]);
      if (dom >= 1 && dom <= 31) {
        const mday = function (offset) {
          const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
          const dim = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
          return new Date(first.getFullYear(), first.getMonth(), Math.min(dom, dim));
        };
        let d = mday(0);
        // 本月该日已过 → 取下一月（月末回退到当月最后一天，锚点仍由规则保留原始日）
        if (d.getTime() < todayStart.getTime()) d = mday(1);
        anchor = { ts: at9(d), label: '每月' + dom + '号', stripText: mMonthlyDay[0] };
      }
    }
  }
  if (!anchor) {
    const mMonthlyEnd = text.match(/每(?:个)?月\s*[末底]/);
    if (mMonthlyEnd) {
      const d = monthEnd(now, 0);
      anchor = { ts: at9(d), label: '每月末', stripText: mMonthlyEnd[0] };
    }
  }

  // 6) 下个月X号（必须早于「下个月底」与「月底」）
  if (!anchor) {
    const mNextMonthDay = text.match(/下个?月(?:份)?\s*([零〇一二三四五六七八九十两\d]{1,3})\s*[号日]/);
    if (mNextMonthDay) {
      const dom = cn2num(mNextMonthDay[1]);
      const d = buildMonthDay(now, 1, dom);
      if (d) anchor = { ts: at9(d), label: '下月' + dom + '号', stripText: mNextMonthDay[0] };
    }
  }

  // 7) 下个月底 / 这个月底 / 月底
  if (!anchor) {
    const mMonthEnd = text.match(/(下个?月(?:份)?|本个?月|这个?月)?\s*月?\s*[底末]/);
    if (mMonthEnd) {
      const isNext = /^下/.test(mMonthEnd[1] || '');
      const d = monthEnd(now, isNext ? 1 : 0);
      anchor = { ts: at9(d), label: isNext ? '下月底' : '月底', stripText: mMonthEnd[0] };
    }
  }

  // 8) 月初（可能已过，标 expired）
  if (!anchor) {
    const mMonthStart = text.match(/(?:本个?月|这个?月)?\s*月\s*初/);
    if (mMonthStart) {
      const d = new Date(now.getFullYear(), now.getMonth(), 1);
      anchor = {
        ts: at9(d), label: '月初', stripText: mMonthStart[0],
        past: d.getTime() < todayStart.getTime(),
      };
    }
  }

  // 8.5) 显式月日（如「5月20日」「5月20号」）：今年未过取今年，已过取明年。
  // 放在「每月X号 / 下个月X号 / 月底」之后，避免吞掉周期短语里的「月X号」片段。
  // 前置「每年」不参与匹配（仍由重复规则决定），「2018年」留给重要日子提取起始年份。
  if (!anchor) {
    const mMonthDay = text.match(/(?:(\d{4})\s*年\s*)?([零〇一二三四五六七八九十两\d]{1,3})\s*月\s*([零〇一二三四五六七八九十两\d]{1,3})\s*[日号]/);
    if (mMonthDay) {
      const mm = cn2num(mMonthDay[2]);
      const dd = cn2num(mMonthDay[3]);
      const dim = (mm >= 1 && mm <= 12) ? new Date(now.getFullYear(), mm, 0).getDate() : 0;
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= dim) {
        let d = new Date(now.getFullYear(), mm - 1, dd);
        if (d.getTime() < todayStart.getTime()) d = new Date(now.getFullYear() + 1, mm - 1, dd);
        anchor = { ts: at9(d), label: '', stripText: mMonthDay[0] };
      }
    }
  }

  // 9) N 个月后 / N 个星期后 / N 天后
  if (!anchor) {
    const mAfterMonth = text.match(/([零〇一二三四五六七八九十两\d]{1,3})\s*个月[之以]?后/);
    if (mAfterMonth) {
      const n = cn2num(mAfterMonth[1]);
      const d = buildMonthDay(now, n, now.getDate());
      if (d) anchor = { ts: at9(d), label: n + '个月后', stripText: mAfterMonth[0] };
    }
  }
  if (!anchor) {
    const mAfterWeek = text.match(/([零〇一二三四五六七八九十两\d]{1,3})\s*个?(?:星期|周)[之以]?后/);
    if (mAfterWeek) {
      const n = cn2num(mAfterWeek[1]);
      if (n >= 1 && n <= 52) {
        const d = new Date(now.getTime() + n * 7 * day);
        anchor = { ts: at9(d), label: n + '周后', stripText: mAfterWeek[0] };
      }
    }
  }
  if (!anchor) {
    const mAfterDay = text.match(/([零〇一二三四五六七八九十两\d]{1,3})\s*天[之以]?后/);
    if (mAfterDay) {
      const n = cn2num(mAfterDay[1]);
      if (n >= 1 && n <= 366) {
        const d = new Date(now.getTime() + n * day);
        anchor = { ts: at9(d), label: n + '天后', stripText: mAfterDay[0] };
      }
    }
  }

  if (anchor) {
    dateAnchor = anchor.ts;
    dateLabel = anchor.label;
    if (anchor.stripText) strip.push(anchor.stripText);
    if (anchor.past) expired = true;
  }

  // 时段词（可能与时刻分离，如「晚上……七点半」）
  let period = '';
  for (let i = 0; i < RULES.PERIOD_WORDS.length; i++) {
    if (text.indexOf(RULES.PERIOD_WORDS[i]) !== -1) { period = RULES.PERIOD_WORDS[i]; break; }
  }

  // 时刻：中文或阿拉伯数字 + 点/冒号 + 分/半/刻；收集全部候选，取最早的一个为主时间。
  const clockRe = /([零〇一二三四五六七八九十两\d]{1,3})\s*[点:：]\s*([零〇一二三四五六七八九十两\d]{1,3}|半|一刻|三刻)?\s*分?/g;
  const raws = [];
  let cm;
  while ((cm = clockRe.exec(text)) !== null) {
    raws.push(cm);
    if (raws.length >= 5) break;
  }

  const candidates = [];
  raws.forEach(function (m) {
    let h = cn2num(m[1]);
    let min = 0;
    const tok = m[2];
    if (tok === '半') min = 30;
    else if (tok === '一刻') min = 15;
    else if (tok === '三刻') min = 45;
    else if (tok) min = cn2num(tok);
    if (isNaN(min)) min = 0;
    if (isNaN(h)) return;
    if ((period === '下午' || period === '晚上' || period === '中午' || period === '傍晚') && h < 12) h += 12;
    if ((period === '上午' || period === '早上' || period === '凌晨') && h === 12) h = 0;
    if (h > 23 || min > 59) return;
    const base = dateAnchor ? new Date(dateAnchor) : new Date(now.getTime());
    base.setHours(h, min, 0, 0);
    candidates.push({ ts: base.getTime(), raw: m[0] });
  });

  if (candidates.length) {
    const first = candidates[0];
    dueAt = first.ts;
    hasClock = true;
    candidates.forEach(function (c) { strip.push(c.raw); });
    if (period) strip.push(period);
    if (!dateAnchor) {
      dateLabel = '今天';
      if (dueAt <= now.getTime()) expired = true;
    }
    // 其余候选按展示文本回填，供草稿页提示「识别到多个时间」。
    for (let k = 1; k < candidates.length; k++) {
      altTimes.push(formatDue(candidates[k].ts, true, dateLabel));
    }
  }

  if (!dueAt && dateAnchor) dueAt = dateAnchor;

  return {
    dueAt: dueAt,
    text: dueAt ? formatDue(dueAt, hasClock, dateLabel) : '',
    strip: strip,
    hasClock: hasClock,
    expired: expired,
    altTimes: altTimes,
  };
}

// 时段默认钟点：仅用于把只给时段的表达落到合理时刻，不视为已识别具体钟点。
const HINT_PERIOD_HOUR = { '凌晨': 5, '早上': 8, '上午': 9, '中午': 12, '下午': 14, '傍晚': 18, '晚上': 20 };

/**
 * 解析模型返回的结构化时间提示（timeHint），由本地计算时间戳。
 * 设计目的：语义理解交给模型，日期计算留在本地 —— 既覆盖「下周三/下个月十号」这类长尾，
 * 又不允许模型直接给出时间戳（防幻觉）。任何字段非法即整体拒绝，宁可不出时间也不猜。
 * @param {object} hint { kind, offset?, weekday?, week?, day?, monthOffset?, days?, weeks?, months?, at?, period? }
 * @param {Date} now
 * @returns {object|null} { dueAt, dueText, hasClock, expired, label } 或 null
 */
function parseTimeHint(hint, now) {
  now = now || new Date();
  // 容错：模型偶尔把 hint 序列化成字符串返回。
  if (typeof hint === 'string') {
    try { hint = JSON.parse(hint); } catch (e) { return null; }
  }
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const kind = String(hint.kind || '').trim();
  if (!kind || kind === 'none') return null;

  const day = 86400000;
  const int = function (v, min, max) {
    if (v === undefined || v === null || v === '') return null;
    const n = parseInt(v, 10);
    if (isNaN(n) || n < min || n > max) return null;
    return n;
  };

  let date = null;
  let label = '';

  if (kind === 'day') {
    const off = int(hint.offset, 0, 366);
    if (off === null) return null;
    date = new Date(now.getTime() + off * day);
    label = ['今天', '明天', '后天', '大后天'][off] || '';
  } else if (kind === 'weekday') {
    const wd = int(hint.weekday, 1, 7);
    const wk = int(hint.week === undefined || hint.week === null ? 0 : hint.week, 0, 1);
    if (wd === null || wk === null) return null;
    date = new Date(mondayOf(now).getTime() + (wk * 7 + wd - 1) * day);
    const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    label = (wk === 1 ? '下周' : '') + names[wd - 1].slice(1);
  } else if (kind === 'month_day') {
    const dom = int(hint.day, 1, 31);
    const mo = int(hint.monthOffset === undefined || hint.monthOffset === null ? 0 : hint.monthOffset, 0, 1);
    if (dom === null || mo === null) return null;
    date = buildMonthDay(now, mo, dom);
    if (!date) return null;
    label = (mo === 1 ? '下月' : '') + dom + '号';
  } else if (kind === 'month_end') {
    const mo = int(hint.monthOffset === undefined || hint.monthOffset === null ? 0 : hint.monthOffset, 0, 1);
    if (mo === null) return null;
    date = monthEnd(now, mo);
    label = mo === 1 ? '下月底' : '月底';
  } else if (kind === 'offset_days') {
    const n = int(hint.days, 1, 366);
    if (n === null) return null;
    date = new Date(now.getTime() + n * day);
    label = n + '天后';
  } else if (kind === 'offset_weeks') {
    const n = int(hint.weeks, 1, 52);
    if (n === null) return null;
    date = new Date(now.getTime() + n * 7 * day);
    label = n + '周后';
  } else if (kind === 'offset_months') {
    const n = int(hint.months, 1, 24);
    if (n === null) return null;
    date = buildMonthDay(now, n, now.getDate());
    if (!date) return null;
    label = n + '个月后';
  } else {
    // 未知 kind 一律拒绝，不猜。
    return null;
  }

  // 时刻：at 优先（视为明确钟点）；否则用时段默认钟点，但不标记 hasClock（展示只到日期）。
  let hasClock = false;
  let hh = 9;
  let mm = 0;
  const at = String(hint.at || '').trim();
  const atMatch = at.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (atMatch) {
    hh = parseInt(atMatch[1], 10);
    mm = parseInt(atMatch[2], 10);
    hasClock = true;
  } else if (hint.period && HINT_PERIOD_HOUR[hint.period] !== undefined) {
    hh = HINT_PERIOD_HOUR[hint.period];
  }

  const out = new Date(date.getTime());
  out.setHours(hh, mm, 0, 0);
  const dueAt = out.getTime();

  const startToday = new Date(now.getTime());
  startToday.setHours(0, 0, 0, 0);
  const isPastDay = dueAt < startToday.getTime();
  const isPastClockToday = hasClock && dueAt < now.getTime();

  return {
    dueAt: dueAt,
    dueText: formatDue(dueAt, hasClock, label),
    hasClock: hasClock,
    expired: isPastDay || isPastClockToday,
    label: label,
  };
}

// 格式化到期展示。hasClock 为假时只显示日期，避免「仅日期却显示 09:00」的误导。
function formatDue(ts, hasClock, label) {
  if (!ts) return '';
  const d = new Date(ts);
  const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
  const timePart = hasClock ? ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : '';
  const suffix = label ? '（' + label + '）' : '';
  return md + timePart + suffix;
}

// 目的地城市清洗：机场/车站/酒店等后缀不能原样传给 GeoAPI（实测「虹桥机场」0 命中）。
const CITY_SUFFIX_RE = /.{0,2}(?:机场|航站楼|火车站|高铁站|车站|酒店|宾馆|校区|仓库|码头|口岸)$/;
function stripCitySuffix(name) {
  const s = String(name || '').trim().replace(/[，,。、\s]+$/, '');
  const out = s.replace(CITY_SUFFIX_RE, '').replace(/[东南西北中]站$/, '');
  if (out && out !== s) return out;
  return s.replace(/(?:机场|航站楼|火车站|高铁站|车站|酒店|宾馆|校区|仓库|码头|口岸|[东南西北中]站)$/, '') || s;
}

// 日期锚点原文：用于识别「一句话多个时间」。长词优先，被长词包含的短词不计。
const DATE_TOKEN_RE = /(下个?周[一二三四五六日天]|本周[一二三四五六日天]|这[个]?周[一二三四五六日天]|下周|\d{1,2}月\d{1,2}[日号]|下个?月|大后天|今天|明天|后天|\d+天后|\d+周后|月底|月初|\d{1,2}[日号]|周[一二三四五六日天])/g;
function dateTokens(text) {
  const all = String(text || '').match(DATE_TOKEN_RE) || [];
  const out = [];
  all.forEach(function (t) {
    if (!out.some(function (x) { return x.indexOf(t) !== -1; })) out.push(t);
  });
  return out;
}

function dayStart(ts) {
  if (!ts) return 0;
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 「订/买/截止 + 前」表示锚点是办理截止日，不是出行日。
const TRIP_DEADLINE_RE = /(?:订|买|购票|抢票|预订|预定|截止|报名|预约)/;
function isDeadlineAnchored(text) {
  return TRIP_DEADLINE_RE.test(text) && /(?:前|之前|截止)/.test(text);
}

function parseTrip(text, now) {
  // 两种形态：「从A到B的航班」与省略出发地的「后天飞广州」。
  // kind 扩到机票/车票，使订票句也能进入行程分支，再由截止日判定闸决定是否启用天气。
  const kind = '(航班|飞机|机票|高铁|火车|车票|车次)';
  const fromTo = text.match(new RegExp('从\\s*([^\\s，,去回到]{2,12})\\s*(?:到|回|去|飞)\\s*([^\\s，,的航班高铁火车票]{2,12})\\s*的?\\s*' + kind));
  // 「飞广州」本身就是航班语义，允许省略 kind；「去/到广州」仍需机票/车次词，避免把出差误判为行程。
  const toOnly = !fromTo
    ? (text.match(new RegExp('飞\\s*([^\\s，,的航班高铁火车票]{2,12})\\s*(?:的?\\s*' + kind + ')?'))
      || text.match(new RegExp('(?:去|到|前往)\\s*([^\\s，,的航班高铁火车票]{2,12})\\s*的?\\s*' + kind)))
    : null;
  const m = fromTo || toOnly;
  if (!m) return null;

  const from = fromTo ? fromTo[1] : '';
  const to = fromTo ? fromTo[2] : m[1];
  const kindText = fromTo ? fromTo[3] : (m[2] || '航班');
  const pt = parseTime(text, now);
  const tokens = dateTokens(text);
  const multiTime = tokens.length > 1 || (pt.altTimes && pt.altTimes.length > 0);
  const needsTripConfirm = multiTime || isDeadlineAnchored(text) || !pt.dueAt;

  return {
    title: (from ? from + ' → ' : '') + to + ' ' + kindText,
    location: from ? from + '出发' : '',
    dueAt: pt.dueAt,
    dueText: pt.text,
    note: needsTripConfirm
      ? '已识别行程，但出行日未确定；确认后才会提示目的地天气'
      : '已从一句话自动识别为行程；请核对航班号与时间',
    trip: {
      from: stripCitySuffix(from),
      to: stripCitySuffix(to),
      kind: kindText,
      toId: '',
      toAdm1: '',
    },
    // 只有单一时间锚点且不是办理截止日时，才把它当作出行日。
    tripDate: needsTripConfirm ? 0 : dayStart(pt.dueAt),
    altTimes: needsTripConfirm
      ? (tokens.length ? tokens : (pt.altTimes || []))
      : (pt.altTimes || []),
    needsTripConfirm: needsTripConfirm,
  };
}

// 地点识别：三层优先级 —— 显式「地点X」 > 动词+后缀词库 > 动词+名词。
function matchLocation(text) {
  const explicit = text.match(/地点\s*([^\s，,。、]{1,20})/);
  if (explicit) return explicit[1];

  const verbRe = /(去|到|在|从)\s*([^\s，,。、的]{1,12})/g;
  const strong = [];
  const weak = [];
  let v;
  while ((v = verbRe.exec(text)) !== null) {
    const full = v[1] + v[2];
    // 状态短语（在家/在路上/在这）不是地址，直接跳过。
    if (startsWithAny(full, RULES.LOC_BLOCK)) continue;
    if (startsWithAny(v[2], RULES.LOC_BLOCK)) continue;
    let name = v[2].replace(TRAIL_VERBS, '');
    if (!name) continue;
    if (name.length === 1 && name !== '家') continue;
    if (name.length > 10) name = name.slice(0, 10);
    if (hasLocSuffix(name)) strong.push(name);
    else weak.push(name);
  }
  return strong[0] || weak[0] || '';
}

function startsWithAny(str, list) {
  for (let i = 0; i < list.length; i++) {
    if (str.indexOf(list[i]) === 0) return true;
  }
  return false;
}

function hasLocSuffix(name) {
  for (let i = 0; i < RULES.LOC_SUFFIX.length; i++) {
    const s = RULES.LOC_SUFFIX[i];
    if (name.length >= s.length && name.slice(-s.length) === s) return true;
  }
  return false;
}

// 标题清洗：剥离时间表达、地点前缀、显式指派前缀，保留动作主体。
function cleanTitle(normalized, strip, members) {
  let t = normalized;
  t = t.replace(/地点\s*[^\s，,。]+/, '');
  (strip || []).filter(Boolean)
    .slice()
    .sort(function (a, b) { return b.length - a.length; })
    .forEach(function (s) { t = t.split(s).join(' '); });

  const names = (members || DEFAULT_MEMBERS).reduce(function (arr, m) {
    return arr.concat([m.name]).concat(m.aliases || []);
  }, []);
  names.forEach(function (n) {
    if (!n) return;
    t = t.split('让' + n).join(' ').split('叫' + n).join(' ').split('由' + n).join(' ');
  });

  t = t.replace(/[，,。]+/g, ' ').replace(/\s+/g, ' ').trim();
  // 时间剥离后可能留下孤立的「每」（如「每周四下午4点半」strip 掉时间后剩「每」）。
  t = t.replace(/(^|\s)每(?=\s|$)/g, '$1').replace(/\s+/g, ' ').trim();
  // 指派短语如「让爷爷接」拆掉成员名后会残留孤立的「接」。
  // 仅清理末尾独立的接/送/陪/带，不影响「买药」「去接」等正常动作标题。
  if (t.length > 1) t = t.replace(/\s+(?:接|送|陪|带)(?:一下)?$/, '').trim();
  if (t.length > 22) t = t.slice(0, 22).trim();
  return t || normalized.slice(0, 22);
}

// 负责人识别：显式指派优先，其次第一人称动作兜底到「我」。
function matchAssignee(normalized, members, me) {
  const list = members || DEFAULT_MEMBERS;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const candidates = [m.name].concat(m.aliases || []);
    for (let j = 0; j < candidates.length; j++) {
      const n = candidates[j];
      if (!n) continue;
      // 「带/陪/跟/和 + 某人 + 去」表示我陪对方去，不能把对方当成负责人。
      const goIdx = normalized.indexOf(n + '去');
      const companion = goIdx > 0 && /[带陪跟和同]$/.test(normalized.slice(0, goIdx));
      if (normalized.indexOf('让' + n) !== -1 || normalized.indexOf('叫' + n) !== -1 ||
          normalized.indexOf('给' + n) !== -1 || normalized.indexOf('由' + n) !== -1 ||
          normalized.indexOf(n + '接') !== -1 || (goIdx !== -1 && !companion)) {
        return m.name;
      }
    }
  }
  if (me && /(需要|得|要)(去)?接|我(去|来)?接/.test(normalized)) return me.name;
  // 「带/陪某人去」的动作发出者是我，兜底到「我」而不是被带的人。
  if (me && /(带|陪)[^\s，,]{1,8}去/.test(normalized)) return me.name;
  return '';
}

// 交接判定：把事项明确交给另一位家庭成员执行 → 归入「等对方」。
// 触发条件同时满足：① 出现「让/叫/给/由 + 指派对象」；② 句中带交接类动作；
// ③ 指派对象不是「我」。避免把「我自己去接」误判成等别人。
function detectHandover(text, assignee, members, me) {
  if (!assignee) return false;
  if (me && assignee === me.name) return false;
  if (!/(接|送|带|拿|办|交|去|处理|跟进|回复|搞定|接手)/.test(text)) return false;
  const list = members || DEFAULT_MEMBERS;
  let names = [assignee];
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === assignee) names = names.concat(list[i].aliases || []);
  }
  for (let j = 0; j < names.length; j++) {
    const n = names[j];
    if (!n) continue;
    if (text.indexOf('让' + n) !== -1 || text.indexOf('叫' + n) !== -1 ||
        text.indexOf('给' + n) !== -1 || text.indexOf('由' + n) !== -1) return true;
  }
  return false;
}

function pad(v) { return v < 10 ? '0' + v : String(v); }

// ---- 地点语义推断（统一出口，供采集页在规则/LLM 两条链路之后调用）----
// 约束：①行程短路；②显式地点优先；③推断只写独立字段与 needsConfirm，不改 confidence；
//      ④候选上限 2；⑤学校类推断把 visibility 从 family 降为 core_family。
function hitAny(text, words) {
  for (let i = 0; i < words.length; i++) {
    if (text.indexOf(words[i]) !== -1) return true;
  }
  return false;
}

function isSchoolPlace(name) {
  const n = String(name || '');
  for (let i = 0; i < RULES.SCHOOL_PLACE.length; i++) {
    if (n.indexOf(RULES.SCHOOL_PLACE[i]) !== -1) return true;
  }
  return false;
}

/**
 * 地点语义推断：从家庭地点库为「原话未写地点」或「只写泛称地点」的草稿补全。
 * @param {object} draft 草稿（会被原地补充 location/locationInferred/locationCandidates/needsConfirm）
 * @param {object} ctx   { places?:[{name,detail}], members?:[{name,location?}], tasks?:[{location}] }
 * @returns {object} 同一个 draft 引用；任何异常都原样返回，绝不抛错。
 */
function inferLocation(draft, ctx) {
  if (!draft || draft.isTrip) return draft;
  const text = String(draft.rawText || '');
  if (!text) return draft;
  if (!draft.needsConfirm) draft.needsConfirm = [];
  // 幂等：先清旧地点标记，统一出口（规则/LLM 两条链路）每轮都重建，避免 LLM merge 后标记丢失。
  draft.needsConfirm = draft.needsConfirm.filter(function (x) { return x.indexOf('地点') !== 0; });

  const c = ctx || {};
  const places = Array.isArray(c.places) ? c.places : [];
  const members = Array.isArray(c.members) ? c.members : [];
  const tasks = Array.isArray(c.tasks) ? c.tasks : [];
  if (!places.length && !members.length && !tasks.length) return draft;

  const existing = String(draft.location || '');
  // 已有明确地点：保留。若它来自推断则补回标记（LLM refine 二次经过本出口时标记被清过）。
  if (existing && RULES.GENERIC_PLACE.indexOf(existing) === -1) {
    if (draft.locationInferred) draft.needsConfirm.push('地点为推断：' + existing);
    if (isSchoolPlace(existing) && draft.visibility === 'family') draft.visibility = 'core_family';
    return draft;
  }

  // 命中动作语义规则（接/送/体检/取件…），取第一条。
  let rule = null;
  for (let i = 0; i < RULES.ACTION_PLACE_MAP.length; i++) {
    if (hitAny(text, RULES.ACTION_PLACE_MAP[i].words)) { rule = RULES.ACTION_PLACE_MAP[i]; break; }
  }
  if (!rule) return draft;

  // 原文提到的人名（用于把「朵朵学校」从多个学校里挑出来）；「孩子」是泛称，不锁定。
  const persons = [];
  members.forEach(function (m) {
    if (m && m.name && text.indexOf(m.name) !== -1) persons.push(m.name);
  });

  // 候选池：记忆地点 + 成员关联地点 + 历史事务地点。
  const pool = [];
  places.forEach(function (p) {
    if (p && p.name) pool.push({ name: String(p.name), detail: String(p.detail || ''), person: '' });
  });
  members.forEach(function (m) {
    if (!m) return;
    const loc = m.location || m.place || '';
    if (loc) pool.push({ name: String(loc), detail: (m.name || '') + '关联地点', person: String(m.name || '') });
  });
  tasks.forEach(function (t) {
    if (t && t.location) pool.push({ name: String(t.location), detail: '历史事务地点', person: '' });
  });

  // 按 placeTag / kinds 后缀过滤候选。
  let matched = pool.filter(function (p) {
    const hay = p.name + ' ' + p.detail;
    if (hay.indexOf(rule.placeTag) !== -1) return true;
    for (let k = 0; k < rule.kinds.length; k++) {
      if (p.name.indexOf(rule.kinds[k]) !== -1 || p.detail.indexOf(rule.kinds[k]) !== -1) return true;
    }
    return false;
  });

  // 去重（按地点名）。
  const seen = {};
  matched = matched.filter(function (p) {
    if (seen[p.name]) return false;
    seen[p.name] = 1;
    return true;
  });
  if (!matched.length) return draft;

  // 指定人名时，优先带该人标签的候选。
  if (persons.length) {
    const byPerson = matched.filter(function (p) {
      for (let i = 0; i < persons.length; i++) {
        if ((p.detail || '').indexOf(persons[i]) !== -1 || p.person === persons[i]) return true;
      }
      return false;
    });
    if (byPerson.length) matched = byPerson;
  }

  matched = matched.slice(0, 2);
  draft.locationInferred = true;
  if (matched.length === 1) {
    draft.location = matched[0].name;
    draft.locationCandidates = [];
    draft.needsConfirm.push('地点为推断：' + matched[0].name);
  } else {
    // 多候选：location 保持原值（空或泛称），由 UI 呈现候选 chip 让用户选。
    draft.locationCandidates = matched.map(function (p) {
      return { name: p.name, detail: p.detail };
    });
    draft.needsConfirm.push('地点有多个候选，请选择');
  }

  // 学校类推断：从 family 降为 core_family（儿童信息保护）。
  if (isSchoolPlace(matched[0].name) && draft.visibility === 'family') {
    draft.visibility = 'core_family';
  }
  return draft;
}

module.exports = {
  parseText,
  parseTime,
  parseTimeHint,
  formatDue,
  cn2num,
  detectNegation,
  parseTrip,
  stripCitySuffix,
  matchVagueTime,
  scoreConfidence,
  inferLocation,
};
