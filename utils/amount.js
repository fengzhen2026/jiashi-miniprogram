// utils/amount.js —— 金额识别与剥离（纯函数，无 wx / 无副作用）
// 用途：录入时识别「还房贷 8500 / 信用卡 8500元 / ¥8,500」的金额数字，
//       并把数字从标题、备注里剥离（金额只存本机，不进入云端的 title / note / logs）。
// 约定：
//   - 强单位（¥ / 元 / 块 / 万 / 千 / k）必定识别；
//   - 裸数字：数字 ≥ 100 且不接时间量词/序数，或句中出现钱相关词时才识别；
//   - 多个金额时全部返回并置 ambiguous=true，由调用方交人工确认，不静默取第一个。
// 中文数字金额（八千五、三百）暂不识别，保持 P1 范围。

var STRONG_MONEY_WORDS = /还款|还贷|还(?!有)|房贷|车贷|贷款|借款|信用卡|账单|花呗|白条|房租|学费|水电|燃气|话费|充值|余额|额度|缴费|交费|付款|支付|转账|报销|工资|红包|定金|订金|押金|保费|月供|分期/;

// 数字后紧跟这些量词时不是金额（「10号」「3天」「2次」「5个」）
var UNIT_AFTER = /^(?:号|日|月份|月|年|天|周|次|个|点|分|秒|小时|分钟|岁|楼|层|路|条|件|瓶|盒|袋|包|斤|克|米|公里|折|期|页|本|张|台|辆|套|双|位|人|份|杯|碗|片|粒|颗|只|棵|朵|支|根|箱|排|名|种|款|版|章|节|课|首|集|局|场|轮|届|倍)/;
var PREFIX_BEFORE = /(?:第|周|星期|每|共|约|大概|左右|前|后)$/;

function toNumber(numStr, unit) {
  var n = parseFloat(String(numStr).replace(/,/g, ''));
  if (isNaN(n)) return 0;
  if (unit === '万' || unit === '万元') n *= 10000;
  else if (unit === '千' || unit === '千元' || unit === 'k' || unit === 'K') n *= 1000;
  return Math.round(n * 100) / 100;
}

// 在文本中定位金额片段，返回 [{start, end, amount, raw}]，按出现顺序。
function findAmountSpans(text) {
  var s = String(text || '');
  var spans = [];
  function push(m, amount, offset) {
    if (!amount) return;
    spans.push({ start: offset, end: offset + m.length, amount: amount, raw: m });
  }

  // 1) ¥8,500 / ¥8.5k
  var re1 = /[¥￥]\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千|k|K)?/g;
  var m;
  while ((m = re1.exec(s))) { push(m[0], toNumber(m[1], m[2]), m.index); }

  // 2) 8.5k / 1.2万元 / 3千块
  var re2 = /(\d[\d,]*(?:\.\d+)?)\s*(万元|万|千元|千|k|K)\s*(?:元|块钱|块)?/g;
  while ((m = re2.exec(s))) { push(m[0], toNumber(m[1], m[2]), m.index); }

  // 3) 8500元 / 8500块 / 8500块钱
  var re3 = /(\d[\d,]*(?:\.\d+)?)\s*(?:元|块钱|块)(?![\d])/g;
  while ((m = re3.exec(s))) { push(m[0], toNumber(m[1], ''), m.index); }

  // 4) 裸数字（≥100 或含钱相关词，且不是时间/数量）
  var hasMoneyWord = STRONG_MONEY_WORDS.test(s);
  var re4 = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g;
  while ((m = re4.exec(s))) {
    var start = m.index;
    var end = start + m[0].length;
    // 已落在强匹配里跳过
    var covered = false;
    for (var i = 0; i < spans.length; i++) {
      if (start >= spans[i].start && end <= spans[i].end) { covered = true; break; }
    }
    if (covered) continue;
    var after = s.slice(end, end + 4);
    var before = s.slice(Math.max(0, start - 4), start);
    if (UNIT_AFTER.test(after)) continue;
    if (PREFIX_BEFORE.test(before)) continue;
    var num = toNumber(m[0], '');
    if (num < 100 && !hasMoneyWord) continue;
    spans.push({ start: start, end: end, amount: num, raw: m[0] });
  }

  spans.sort(function (a, b) { return a.start - b.start; });
  // 去重（同位置只保留更宽的）
  var out = [];
  for (var j = 0; j < spans.length; j++) {
    if (out.length && spans[j].start < out[out.length - 1].end) continue;
    out.push(spans[j]);
  }
  return out;
}

// 识别金额：返回 { amount, all, ambiguous, stripped }
//   amount: 唯一金额；多金额时取第一个并置 ambiguous，无金额为 0
//   stripped: 移除金额片段后的文本
function extractAmount(text) {
  var s = String(text || '');
  var spans = findAmountSpans(s);
  if (!spans.length) return { amount: 0, all: [], ambiguous: false, stripped: s };
  var out = '', last = 0;
  for (var i = 0; i < spans.length; i++) {
    out += s.slice(last, spans[i].start);
    last = spans[i].end;
  }
  out += s.slice(last);
  out = out.replace(/\s+/g, ' ').replace(/^[，,。\s]+|[，,。\s]+$/g, '').trim();
  var all = spans.map(function (x) { return x.amount; });
  return { amount: all[0], all: all, ambiguous: all.length > 1, stripped: out };
}

// 只剥离金额（不改数字以外内容），用于备注 / 回执脱敏
function stripAmount(text) {
  return extractAmount(text).stripped;
}

// 文本中是否含金额
function hasAmount(text) {
  return findAmountSpans(text).length > 0;
}

// 千分位格式化：8500 → 8,500；8500.5 → 8,500.5
function formatNumber(n) {
  var v = Number(n) || 0;
  var parts = (Math.round(v * 100) / 100).toString().split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

// ¥8,500
function formatAmount(n) {
  return '¥' + formatNumber(n);
}

module.exports = {
  extractAmount: extractAmount,
  stripAmount: stripAmount,
  hasAmount: hasAmount,
  findAmountSpans: findAmountSpans,
  formatNumber: formatNumber,
  formatAmount: formatAmount
};
