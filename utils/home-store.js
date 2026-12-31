// 家序 · 家记数据层（纯记录：物品/信息放在哪里）
// 与 tasks 体系隔离：不调用 parseText、不写 tasks 表、不依赖 requireIdentity 的家庭硬门槛。
// 权限由 RLS 决定：私密=owner 可读，共享=家庭成员可读；前端不传 owner_id。
// 私密记录 family_id 可为空——无家庭也能用；仅当用户主动共享时才要求家庭上下文。
// 写入顺序（批量整理）：日志先写 → 记录表 → 旧位置索引；任一步失败按 batchId 回滚日志。

const { cloud } = require('./cloud');

const fkeys = require('./family-keys');
const rc = require('./recycle-util');
const FAMILY_KEY = fkeys.FAMILY_KEY;
const ERR = {
  NO_SESSION: { code: 'NO_SESSION', message: '请先登录后再使用家记' },
  NO_FAMILY: { code: 'NO_FAMILY', message: '共享给家人需要先创建或加入家庭' },
  INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
  INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写名称和位置' },
  NOT_FOUND: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '没有保存成功，这条记录可能已被删除或无权修改' },
  EXPIRED: rc.EXPIRED_ERR,
  FORBIDDEN: { code: 'FORBIDDEN', message: '仅记录人可处理这条记录' },
};

const VISIBILITY = ['only_me', 'core_family', 'family'];
const SPACES = ['玄关', '客厅', '卧室', '书房', '厨房', '卫生间', '阳台', '储物间', '其他'];

// ---------- 录入推荐词库（仅常量与词表，不含任何条目内容） ----------
const TITLE_PRESETS = [
  '冬季手套','手套','围巾','帽子','口罩','羽绒服','大衣','毛衣','袜子','鞋子',
  '证件照','身份证','户口本','护照','医保卡','社保卡','驾驶证','营业执照',
  '常用药','感冒药','创可贴','体温计','血压计','维生素',
  '充电器','数据线','充电宝','耳机','鼠标','键盘','U盘','硬盘',
  '工具箱','螺丝刀','剪刀','胶带','雨伞','手电筒','电池','钥匙',
];
const CATEGORY_PRESETS = ['衣物','证件','账号','票据','药品','工具','书籍','数码','食品','文件','清洁','儿童','户外','其他'];
const VOCAB_KEY = 'jiashi_jiacang_custom_vocab_v1';
const CATEGORY_RULES = {
  '衣物': ['冬季手套','手套','围巾','帽子','口罩','羽绒服','大衣','毛衣','袜子','鞋子','衣服','裤子'],
  '证件': ['证件照','证件','身份证','户口本','护照','医保卡','社保卡','驾驶证','营业执照','合同'],
  '药品': ['常用药','感冒药','创可贴','体温计','血压计','维生素','医用','药品'],
  '数码': ['充电器','数据线','充电宝','耳机','鼠标','键盘','U盘','硬盘','手机','电脑','平板','电池'],
  '工具': ['工具箱','螺丝刀','剪刀','胶带','钳子','扳手','工具','手电筒','钥匙'],
  '书籍': ['绘本','杂志','字典','书本','书籍'],
  '食品': ['零食','茶叶','咖啡','调料','食品'],
  '清洁': ['洗衣液','洗洁精','拖把','扫把','纸巾','清洁'],
  '儿童': ['玩具','奶粉','尿不湿','儿童','奶瓶'],
  '户外': ['帐篷','登山','钓鱼','露营','雨伞','户外'],
  '文件': ['文件','档案','票据','账单','说明书'],
};

// ---------- 信息类双模板（V1）：分类驱动 + 敏感值分级存储 + 产品红线 ----------
// 决策口径见《家藏信息类双模板实施方案》：同表双模板（type/value/expire_at）。
const INFO_CATEGORIES = ['证件', '账号', '票据', '文件', '卡券', '合同', '健康'];
const SENSITIVE_CATEGORIES = ['账号'];
const SECRET_KEY = 'jiashi_jiacang_secret_values_v1';
const VALUE_REDLINE = ['支付密码', '银行卡密码', '交易密码', '取款密码', '查询密码', 'cvv'];

function isInfoCategory(c) { return INFO_CATEGORIES.indexOf(norm(c)) >= 0; }
function isSensitiveCategory(c) { return SENSITIVE_CATEGORIES.indexOf(norm(c)) >= 0; }
// 产品级红线（决策 5）：支付/银行密码不支持记录，命中即拒绝保存
function checkValueRedline(raw) {
  const v = norm(raw).toLowerCase();
  if (!v) return null;
  for (let i = 0; i < VALUE_REDLINE.length; i++) {
    if (v.indexOf(VALUE_REDLINE[i]) >= 0) {
      return { code: 'VALUE_REDLINE', message: '为安全起见，不支持记录支付密码、银行卡密码' };
    }
  }
  return null;
}

// ---------- 平台 / 发卡方（issuer）----------
// 与「类型/分类」正交：分类决定怎么记（模板/默认提前量），平台决定是哪家的（检索/辨认/去重）。
// 只做「常用预置（按标题关键词）+ 自定义输入 + 最近用过置顶」；不维护平台主表、不存 logo、不进分类枚举。
const ISSUER_KEY = 'jiashi_jiacang_recent_issuers_v1';
const ISSUER_MAX = 20;
const ISSUER_RECENT_MAX = 6;
const ISSUER_PRESET_RULES = [
  { test: /加油/, list: ['中石化', '中石油', '壳牌', '道达尔'] },
  { test: /充电/, list: ['特来电', '星星充电', '国网e充电', '蔚来', '小桔'] },
  { test: /礼品卡|购物卡|超市卡/, list: ['京东E卡', '天猫超市', '盒马', '星巴克'] },
  { test: /会员|视频|音乐|云盘|网盘/, list: ['腾讯视频', '爱奇艺', '优酷', '芒果TV', 'iCloud', '百度网盘', '夸克'] },
  { test: /保险|保单|车险|交强险/, list: ['人保', '平安', '太平洋'] },
  { test: /合同|租房/, list: ['自如', '链家'] },
];
const ISSUER_DEFAULT_PRESETS = ['中石化', '特来电', '京东E卡', '腾讯视频', '盒马'];
const ISSUER_NO_PRESET_CATS = ['证件', '账号', '票据', '文件', '合同', '健康'];
function readRecentIssuers() {
  try {
    const v = wx.getStorageSync(ISSUER_KEY);
    if (Array.isArray(v)) {
      return v.map(function (x) { return norm(x); }).filter(Boolean).slice(0, ISSUER_RECENT_MAX);
    }
  } catch (e) {}
  return [];
}
function touchIssuer(name) {
  const v = norm(name).slice(0, ISSUER_MAX);
  if (!v) return '';
  const list = readRecentIssuers().filter(function (x) { return x !== v; });
  list.unshift(v);
  try { wx.setStorageSync(ISSUER_KEY, list.slice(0, ISSUER_RECENT_MAX)); } catch (e) {}
  return v;
}
function issuerPresets(title, category) {
  const t = norm(title) + ' ' + norm(category);
  for (let i = 0; i < ISSUER_PRESET_RULES.length; i++) {
    if (ISSUER_PRESET_RULES[i].test.test(t)) return ISSUER_PRESET_RULES[i].list.slice();
  }
  const c = norm(category);
  if (ISSUER_NO_PRESET_CATS.indexOf(c) >= 0) return [];
  return ISSUER_DEFAULT_PRESETS.slice();
}
function issuerOptions(title, category) {
  const out = [];
  readRecentIssuers().concat(issuerPresets(title, category)).forEach(function (x) {
    const v = norm(x);
    if (v && out.indexOf(v) < 0) out.push(v);
  });
  return out.slice(0, 8);
}
// ---------- 平台账号（account）：会员 / 卡券 / 平台注册账号的登录名 ----------
// 与「平台」（issuer）正交：平台回答「哪家」，平台账号回答「登哪个号」。
// 只记登录名（手机号 / 邮箱 / 微信号 / 宽带账号等），不记密码 / 验证码；手机号展示默认脱敏，点开查看完整值。
// 落库：home_items.account（text，默认 ''），脱离露出条件时清空不落库。
const ACCOUNT_MAX = 40;
const ACCOUNT_TITLE_RE = /会员|VIP|卡|账[号户]|帐号|账户/i;
const ACCOUNT_ACCOUNT_RE = /账[号户]|帐号|账户/;
const ACCOUNT_TAG_LABEL = { phone: '手机号', email: '邮箱' };
// 登录提示规则：平台命中给一行浅色说明（只是说明不是约束，未命中不占位）
const ACCOUNT_HINT_RULES = [
  { test: /腾讯视频/, text: '腾讯视频：常用微信 / QQ / 手机号登录；这里只记账号名，不记密码。' },
  { test: /ETC/i, text: 'ETC：常用手机号 / 发行方 APP 账号登录；卡号填在内容值。' },
  { test: /iCloud|Apple/i, text: 'iCloud：Apple ID，通常是邮箱或手机号；这里只记账号名，不记密码。' },
  { test: /特来电|星星充电|国网|e充电|小桔|蔚来|充电/, text: '充电平台：常用手机号登录；充电卡号 / 券码填在内容值。' },
  { test: /中石化|中石油|壳牌|道达尔|加油/, text: '加油卡：常用手机号 / 易捷加油账号登录；卡号填在内容值。' },
  { test: /百度网盘|夸克|阿里云盘|网盘|云盘/, text: '网盘：常用手机号 / 邮箱 / 用户名登录；这里只记账号名，不记密码。' },
  { test: /网易云|QQ音乐|酷狗|音乐/, text: '音乐会员：常用手机号 / 邮箱登录；这里只记账号名，不记密码。' },
  { test: /爱奇艺|优酷|芒果|哔哩|B站/i, text: '视频会员：常用手机号登录；这里只记账号名，不记密码。' },
  { test: /京东|淘宝|天猫|拼多多|盒马|山姆|美团|饿了么|会员/, text: '会员：常用手机号 / 用户名登录；会员卡号填在内容值。' },
  { test: /电信|移动|联通|宽带/, text: '宽带：平台账号记宽带登录名，密码填内容值（默认仅本机）。' },
];
function checkAccountRedline(raw) {
  const v = norm(raw).toLowerCase();
  if (!v) return null;
  if (/密码|口令|验证码|cvv|私钥|助记词/.test(v)) {
    return { code: 'ACCOUNT_REDLINE', message: '这里只记账号名，不支持记录密码 / 验证码' };
  }
  return null;
}
// 露出条件（信息模式）：
//   分类卡券 → 一定露出；分类账号且（填了平台 或 标题含 账号/账户）→ 露出；分类未定时按标题关键词预判
function accountApplicable(p) {
  if (!p) return false;
  if ((p.type || 'info') !== 'info') return false;
  const cat = norm(p.category);
  const title = norm(p.title);
  const iss = norm(p.issuer);
  if (cat === '卡券') return true;
  if (cat === '账号') return !!iss || ACCOUNT_ACCOUNT_RE.test(title);
  if (!cat) return !!title && ACCOUNT_TITLE_RE.test(title);
  return false;
}
// 账号形态：phone（11 位 1 开头，去空格横线后）/ email / ''（其余不标不打码）
function accountType(raw) {
  const s = norm(raw);
  if (!s) return '';
  const digits = s.replace(/[\s-]/g, '');
  if (/^1\d{10}$/.test(digits)) return 'phone';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return 'email';
  return '';
}
function accountTag(raw) {
  return ACCOUNT_TAG_LABEL[accountType(raw)] || '';
}
// 手机号展示脱敏：138****5678；邮箱 / 微信号 / 宽带账号等原样返回
function maskAccount(raw) {
  const s = norm(raw);
  if (!s) return '';
  if (accountType(s) === 'phone') {
    const digits = s.replace(/[\s-]/g, '');
    return digits.slice(0, 3) + '****' + digits.slice(7);
  }
  return s;
}
function accountKey(raw) {
  return norm(raw).toLowerCase().replace(/[\s-]/g, '');
}
function accountHint(issuer) {
  const s = norm(issuer);
  if (!s) return '';
  for (let i = 0; i < ACCOUNT_HINT_RULES.length; i++) {
    if (ACCOUNT_HINT_RULES[i].test.test(s)) return ACCOUNT_HINT_RULES[i].text;
  }
  return '';
}
// 「最近用过」：当前模式下我自己填过的账号，按更新时间倒序去重，最多 3 个；界面脱敏、点击回填完整值
function recentAccounts(items, meId, max) {
  const lim = max || 3;
  const out = [];
  const seen = {};
  const list = (Array.isArray(items) ? items : []).filter(function (it) {
    if (!it || it.type !== 'info') return false;
    const acc = norm(it.account);
    if (!acc) return false;
    if (meId && String(it.ownerId || '') !== String(meId)) return false;
    return true;
  }).sort(function (a, b) {
    return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
  });
  for (let i = 0; i < list.length && out.length < lim; i++) {
    const raw = norm(list[i].account);
    const k = accountKey(raw);
    if (!k || seen[k]) continue;
    seen[k] = 1;
    out.push({ raw: raw, masked: maskAccount(raw) });
  }
  return out;
}
// 软必填：卡券 / 合同 及会员、保单、加油卡等标题建议填平台（不拦截，只在表单与列表提示「未填平台」）
const ISSUER_REQUIRED_CATS = ['卡券', '合同'];
const ISSUER_REQUIRED_TITLE = /会员|保单|车险|交强险|礼品卡|加油卡|充电卡|储值卡/;
function issuerRequired(category, title) {
  if (ISSUER_REQUIRED_CATS.indexOf(norm(category)) >= 0) return true;
  const t = norm(title);
  return !!t && ISSUER_REQUIRED_TITLE.test(t);
}
// 云库尚未执行迁移脚本时（列不存在）降级：缺哪列去哪个字段重试，不阻断保存。
// issuer（migrate_home_issuer.sql）+ 到期提醒/场景四列（migrate_archive_p1.sql）。
function isMissingIssuerColumn(err) {
  const msg = String((err && (err.message || err.msg)) || err || '');
  return /issuer/i.test(msg) && /column|字段|列|schema|does not exist|不存在|PGRST204/i.test(msg);
}
const HOME_OPTIONAL_COLS = ['issuer', 'remind_before', 'remind_to', 'remind_off', 'scene', 'account'];
function missingHomeCol(err, row) {
  if (!err || !row) return '';
  const msg = String(err.message || err.msg || err.details || err.hint || err || '');
  if (!/column|字段|列|schema|does not exist|不存在|PGRST204/i.test(msg)) return '';
  for (let i = 0; i < HOME_OPTIONAL_COLS.length; i++) {
    const c = HOME_OPTIONAL_COLS[i];
    if (Object.prototype.hasOwnProperty.call(row, c) && new RegExp(c, 'i').test(msg)) return c;
  }
  return (Object.prototype.hasOwnProperty.call(row, 'issuer') && isMissingIssuerColumn(err)) ? 'issuer' : '';
}
function insertHomeRow(row, allowRetry, guard) {
  const g = guard === undefined ? 5 : guard;
  return cloud.database.from('home_items').insert(row).select().then(function (r) {
    if (r && r.error && allowRetry && g > 0) {
      const col = missingHomeCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return insertHomeRow(row2, true, g - 1);
      }
    }
    return r;
  }).catch(function (e) { return fail(e); });
}
function updateHomeRow(row, id, allowRetry, guard) {
  const g = guard === undefined ? 5 : guard;
  return cloud.database.from('home_items').update(row).eq('id', Number(id)).select().then(function (r) {
    if (r && r.error && allowRetry && g > 0) {
      const col = missingHomeCol(r.error, row);
      if (col) {
        const row2 = Object.assign({}, row);
        delete row2[col];
        return updateHomeRow(row2, id, true, g - 1);
      }
    }
    return r;
  }).catch(function (e) { return fail(e); });
}
// 敏感值本地存储（决策 3/9）：默认只存本机；「共享给家人」显式开启后才上云
function readSecrets() {
  try {
    const v = wx.getStorageSync(SECRET_KEY);
    if (v && typeof v === 'object') return v;
  } catch (e) {}
  return {};
}
function getSecretValue(id) { return readSecrets()[String(id)] || ''; }
function setSecretValue(id, val) {
  const m = readSecrets();
  const v = norm(val);
  if (v) m[String(id)] = v; else delete m[String(id)];
  try { wx.setStorageSync(SECRET_KEY, m); } catch (e) {}
  return v;
}
// 有效期被动展示（原则：展示是信息，不推送不置顶）
function expireLabel(expireAt, now) {
  if (!expireAt) return null;
  const t = new Date(expireAt + 'T23:59:59').getTime();
  if (isNaN(t)) return null;
  const today = now ? new Date(now) : new Date();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const days = Math.round((t - base) / (24 * 3600 * 1000));
  if (days < 0) return { label: '已过期 ' + (-days) + ' 天', level: 'expired', days: days };
  if (days < 7) return { label: '剩 ' + days + ' 天', level: 'danger', days: days };
  if (days < 30) return { label: '剩 ' + days + ' 天', level: 'warn', days: days };
  return { label: '剩 ' + days + ' 天', level: '', days: days };
}
// 批量整理范围（决策 4）：私密 + 物品类（整理语义是挪位置，信息类不参与）
// 注意：rowToItem 只输出 visibility，private 是列表展示层派生字段，故两种口径都要认
function organizableItems(items) {
  return (items || []).filter(function (it) {
    const isPrivate = it && (it.private === true || it.visibility === 'only_me');
    return isPrivate && (it.type || 'item') !== 'info';
  });
}

function readVocab() {
  try {
    const v = wx.getStorageSync(VOCAB_KEY);
    if (v && typeof v === 'object') {
      return {
        spaces: Array.isArray(v.spaces) ? v.spaces : [],
        categories: Array.isArray(v.categories) ? v.categories : [],
      };
    }
  } catch (e) {}
  return { spaces: [], categories: [] };
}
function writeVocab(v) {
  try { wx.setStorageSync(VOCAB_KEY, v); } catch (e) {}
}
function allSpaces() {
  const extra = readVocab().spaces.filter(function (x) { return SPACES.indexOf(x) < 0; });
  return SPACES.concat(extra);
}
function allCategories() {
  const extra = readVocab().categories.filter(function (x) { return CATEGORY_PRESETS.indexOf(x) < 0; });
  return CATEGORY_PRESETS.concat(extra);
}
function addCustomVocab(type, raw) {
  const saved = norm(raw).slice(0, 12);
  if (!saved) return { data: null, error: { code: 'INVALID_VOCAB', message: '请输入名称' } };
  const v = readVocab();
  const key = type === 'space' ? 'spaces' : 'categories';
  const base = type === 'space' ? SPACES : CATEGORY_PRESETS;
  if (base.indexOf(saved) >= 0 || v[key].indexOf(saved) >= 0) {
    return { data: allList(type), error: null, exists: true, savedName: saved };
  }
  v[key] = v[key].concat([saved]).slice(-30);
  writeVocab(v);
  return { data: allList(type), error: null, exists: false, savedName: saved };
}
function allList(type) { return type === 'space' ? allSpaces() : allCategories(); }

// ---------- 最近使用优先（需求 #15）：保存时记录 MRU，下次录入 chip 置顶 ----------
const RECENT_KEY = 'jiashi_jiacang_recent_tags_v1';
function readRecentTags() {
  try {
    const v = wx.getStorageSync(RECENT_KEY);
    if (v && typeof v === 'object') {
      return {
        spaces: Array.isArray(v.spaces) ? v.spaces : [],
        categories: Array.isArray(v.categories) ? v.categories : [],
        lastType: v.lastType === 'info' ? 'info' : 'item',
      };
    }
  } catch (e) {}
  return { spaces: [], categories: [], lastType: 'item' };
}
function touchRecentTags(space, category, type) {
  const r = readRecentTags();
  ['spaces', 'categories'].forEach(function (key) {
    const val = norm(key === 'spaces' ? space : category);
    if (!val) return;
    r[key] = [val].concat(r[key].filter(function (x) { return x !== val; })).slice(0, 30);
  });
  if (type === 'info' || type === 'item') r.lastType = type;
  try { wx.setStorageSync(RECENT_KEY, r); } catch (e) {}
  return r;
}
// 只写 lastType：切换模式即记忆，不必等保存（修复 D）
function setLastType(type) {
  const r = readRecentTags();
  if (type === 'info' || type === 'item') r.lastType = type;
  try { wx.setStorageSync(RECENT_KEY, r); } catch (e) {}
  return r.lastType;
}
// 纯函数：recent 中仍存在于 list 的项按 MRU 顺序置前，其余保持原顺序（不产生幽灵项）
function orderByRecent(list, recent) {
  const rest = Array.isArray(list) ? list.slice() : [];
  const out = [];
  (Array.isArray(recent) ? recent : []).forEach(function (x) {
    const i = rest.indexOf(x);
    if (i >= 0) { out.push(x); rest.splice(i, 1); }
  });
  return out.concat(rest);
}
// 词表 ∪ 条目实际使用的空间：兜底 30 上限淘汰与换设备词表丢失导致的「孤儿空间」。
// 纯函数，不读存储，便于定向测试。
function withUsedSpaces(list, items) {
  const seen = {};
  const out = [];
  (Array.isArray(list) ? list : []).forEach(function (x) {
    if (x && !seen[x]) { seen[x] = true; out.push(x); }
  });
  (Array.isArray(items) ? items : []).forEach(function (it) {
    const s = it && it.space;
    if (s && !seen[s]) { seen[s] = true; out.push(s); }
  });
  return out;
}

// ---------- 物品图标：emoji 白名单推导（仅 Emoji ≤ 11.0，避免老机型豆腐块；见实施方案 §2.2） ----------
// 匹配口径：最长词优先（下方按长度降序排列），标题含多物品时取第一个命中；三级兜底 词表→分类→首字色块
// 2026-12-17 v1.1：词表扩至约 140；替换 2 个 Emoji 12.0 违规字符（🩺→💉、🩹→💊）；新增同义词展开
const ICON_RULES_BASE = [
  // 证件 / 票据
  ['证件照', '📇'], ['营业执照', '💳'], ['身份证', '💳'], ['户口本', '💳'], ['护照', '💳'],
  ['医保卡', '💳'], ['社保卡', '💳'], ['驾驶证', '💳'], ['港澳通行证', '💳'], ['结婚证', '💳'],
  ['出生证明', '💳'], ['房产证', '💳'], ['毕业证', '💳'], ['银行卡', '💳'], ['门禁卡', '💳'],
  ['行驶证', '💳'], ['票据', '🧾'], ['发票', '🧾'], ['合同', '📄'], ['证件', '💳'],
  // 衣物 / 穿戴
  ['冬季手套', '🧤'], ['手套', '🧤'], ['围巾', '🧣'], ['帽子', '🧢'], ['羽绒服', '🧥'],
  ['大衣', '🧥'], ['棉袄', '🧥'], ['毛衣', '🧥'], ['袜子', '🧦'], ['鞋子', '👟'],
  ['运动鞋', '👟'], ['拖鞋', '👟'], ['衣服', '👕'], ['裤子', '👖'], ['内衣', '👕'],
  ['睡衣', '👕'], ['领带', '👔'], ['腰带', '👔'], ['口罩', '😷'], ['雨伞', '☂'],
  ['雨衣', '☂'], ['眼镜', '👓'], ['手表', '⌚'], ['钱包', '👛'], ['钥匙', '🔑'],
  // 医药 / 健康
  ['体温计', '🌡'], ['血压计', '💉'], ['创可贴', '💊'], ['常用药', '💊'], ['感冒药', '💊'],
  ['维生素', '💊'], ['药盒', '💊'], ['药瓶', '💊'], ['退烧药', '💊'], ['消炎药', '💊'],
  ['眼药水', '💊'], ['喷雾', '💊'], ['纱布', '💊'], ['消毒液', '🧴'], ['医用', '💊'], ['药品', '💊'],
  // 数码 / 电器
  ['充电宝', '🔌'], ['充电器', '🔌'], ['数据线', '🔌'], ['充电线', '🔌'], ['耳机', '🎧'],
  ['鼠标', '🖱'], ['键盘', '⌨'], ['U盘', '💾'], ['硬盘', '💾'], ['手机', '📱'],
  ['手机壳', '📱'], ['电脑', '💻'], ['平板', '💻'], ['笔记本', '💻'], ['显示器', '🖥'],
  ['路由器', '📶'], ['音箱', '🔊'], ['摄像头', '📷'], ['相机', '📷'], ['投影仪', '📽'],
  ['游戏机', '🎮'], ['手柄', '🎮'], ['电池', '🔋'], ['手电筒', '🔦'],
  // 工具
  ['工具箱', '🧰'], ['螺丝刀', '🔧'], ['钳子', '🔧'], ['扳手', '🔧'], ['剪刀', '✂'],
  ['胶带', '📎'], ['针线盒', '🧵'], ['卷尺', '📏'], ['美工刀', '🔪'], ['锤子', '🔨'],
  ['打火机', '🔥'], ['工具', '🧰'],
  // 书籍 / 文件
  ['绘本', '📚'], ['杂志', '📚'], ['字典', '📚'], ['书本', '📚'], ['书籍', '📚'],
  ['本子', '📓'], ['练习册', '📖'], ['地图', '🗺'], ['画册', '🖼'], ['文件', '📄'],
  ['档案', '📄'], ['账单', '📄'], ['说明书', '📄'], ['照片', '🖼'], ['简历', '📄'],
  ['证书', '🏆'], ['奖状', '🏆'],
  // 食品 / 厨房
  ['茶叶', '🍵'], ['零食', '🍪'], ['咖啡', '☕'], ['调料', '🧂'], ['大米', '🍚'],
  ['面粉', '🌾'], ['食用油', '🍶'], ['酱油', '🍶'], ['糖', '🍬'], ['牛奶', '🥛'],
  ['水杯', '🥤'], ['保温杯', '🥤'], ['食品', '🍪'],
  // 清洁 / 日化
  ['洗衣液', '🧴'], ['洗洁精', '🧴'], ['洗衣粉', '🧴'], ['拖把', '🧹'], ['扫把', '🧹'],
  ['纸巾', '🧻'], ['抹布', '🧽'], ['垃圾袋', '🗑'], ['垃圾桶', '🗑'], ['吸尘器', '🧹'],
  ['牙刷', '💧'], ['牙膏', '🧴'], ['毛巾', '🧻'], ['洗发水', '🧴'], ['清洁', '🧹'],
  // 儿童 / 母婴
  ['玩具', '🧸'], ['奶粉', '🍼'], ['尿不湿', '👶'], ['奶瓶', '🍼'], ['辅食', '🥣'],
  ['湿巾', '🧻'], ['婴儿车', '🚼'], ['安全座椅', '🚗'], ['积木', '🧱'], ['拼图', '🧩'],
  ['画笔', '🖌'], ['乐器', '🎸'], ['儿童', '🧸'],
  // 户外 / 运动
  ['帐篷', '⛺'], ['登山', '⛺'], ['钓鱼', '🎣'], ['露营', '⛺'], ['睡袋', '🛏'],
  ['登山杖', '🥾'], ['背包', '🎒'], ['水壶', '🥤'], ['防晒霜', '🧴'], ['折叠椅', '🏕'],
  ['望远镜', '🔭'], ['户外', '⛺'],
  // 绿植
  ['花盆', '🌱'], ['绿植', '🌱'], ['种子', '🌱'],
];

// 同义词：别名展开进主词表（共享标准词的 emoji），不新增独立返回路径 —— 保持「最长词优先」单一口径
const ICON_SYNONYMS = [
  ['票据', '收据', '报销单'], ['大衣', '外套', '风衣'], ['数据线', 'usb线'],
  ['书籍', '读物', '课本'], ['药品', '药剂', '药片'], ['工具', '用具'],
  ['雨伞', '伞'], ['手机', '电话机'], ['电脑', '计算机'], ['耳机', '耳麦'],
  ['钱包', '钱夹'], ['手表', '腕表'], ['钥匙', '门钥匙'], ['剪刀', '剪子'],
  ['胶带', '透明胶'], ['眼镜', '镜框'],
];
const ICON_RULES = (function () {
  const base = ICON_RULES_BASE.slice();
  const emojiOf = {};
  base.forEach(function (r) { emojiOf[r[0]] = r[1]; });
  ICON_SYNONYMS.forEach(function (g) {
    const emoji = emojiOf[g[0]];
    if (!emoji) return;
    g.slice(1).forEach(function (alias) {
      if (emojiOf[alias] === undefined) { base.push([alias, emoji]); emojiOf[alias] = emoji; }
    });
  });
  return base.sort(function (a, b) { return b[0].length - a[0].length; });
})();
const ICON_BY_CATEGORY = {
  '衣物': '👕', '证件': '💳', '账号': '🔐', '票据': '🧾', '药品': '💊', '工具': '🧰',
  '书籍': '📚', '数码': '💻', '食品': '🍪', '文件': '📄', '清洁': '🧹', '儿童': '🧸',
  '户外': '⛺',
};
const ICON_DEFAULT = '📦';

// 硬编码允许集（Emoji ≤ 11.0）：守卫的唯一真相来源。候选词 67 个已筛查 0 高危，8 个 12.0+ 已剔除。
const EMOJI_ALLOWED = [
  '📇','💳','📄','🧤','🌡','💉','💊','🔌','🔦','🧰','🔧','🧣','🧢','🧥','🧦',
  '👟','👕','👖','😷','🎧','🖱','⌨','💾','📱','💻','✂','📎','☂','🔋','🔑',
  '🧸','📚','🍵','🍪','☕','🧂','⛺','🎣','🧴','🧹','🧻','🏷',
  '🔐','🧾','🍼','👶','💍','🎓','🚗','🏠','👔','👣','🖥','📶','🔊','📷','📽',
  '🎮','💧','🔨','📏','🔪','🧵','📓','🗺','🍚','🌾','🍶','🍬','🥛','🥤','🗑',
  '🥣','🚼','🧱','🧩','🖌','🎸','🛏','🥾','🎒','🏕','🔭','🏆','👛','👓','⌚',
  '🔥','🌱','🖼','📖','🧽','📦',
  // 2026-12-18：空间图标改方案 C（首字色块），不再占用 emoji 白名单；🛏 上方保留供物品词表用
];
const ICON_WHITELIST = {};
EMOJI_ALLOWED.forEach(function (e) { ICON_WHITELIST[e] = true; });

// 方案 A 配色：6 组柔和浅底青绿主色系，全部 ≥ 4.5:1 达 WCAG AA
const ICON_COLORS = [
  ['#e8f7f4', '#0b6c5f'], ['#e8f0fe', '#1a56a8'], ['#fff3e0', '#b35c00'],
  ['#f3e8ff', '#6b21a8'], ['#e8f7ee', '#00894f'], ['#fdecee', '#b4232e'],
];
function iconColorIndex(text) {
  const s = norm(text) || '物';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % ICON_COLORS.length;
}

function iconFor(title, category) {
  const t = norm(title);
  if (t) {
    for (let i = 0; i < ICON_RULES.length; i++) {
      if (t.indexOf(ICON_RULES[i][0]) >= 0) return ICON_RULES[i][1];
    }
  }
  const c = norm(category);
  if (c && ICON_BY_CATEGORY[c]) return ICON_BY_CATEGORY[c];
  return ICON_DEFAULT;
}

// 统一渲染契约：命中 emoji 走 emoji；未命中走首字色块（hash 取完整标题，首字仅作显示）
function iconView(title, category) {
  const emoji = iconFor(title, category);
  if (emoji !== ICON_DEFAULT) return { type: 'emoji', emoji: emoji };
  const t = norm(title);
  const c = norm(category);
  const pair = ICON_COLORS[iconColorIndex(t || c || '物')];
  return { type: 'initial', char: (t || c || '物').charAt(0), bg: pair[0], fg: pair[1] };
}

// 空间图标（2026-12-18 方案 C）：首字色块 + 9 色专属固定配色，彻底解决「emoji 词不达意」与「hash 撞色」
// 9 个空间各占一色，互不重复；自定义空间含关键词沿用对应色，纯自定义走 hash 兜底
const SPACE_COLOR_MAP = {
  '玄关': ['#e8f7f4', '#0b6c5f'], '客厅': ['#e8f0fe', '#1a56a8'], '卧室': ['#f3e8ff', '#6b21a8'],
  '书房': ['#e8f7ee', '#00894f'], '厨房': ['#fff3e0', '#b35c00'], '卫生间': ['#fdecee', '#b4232e'],
  '阳台': ['#d9f2e6', '#0b6b45'], '储物间': ['#e8f0fe', '#1e40af'], '其他': ['#f0eae4', '#7a5c45'],
};
function spaceIconView(name) {
  const s = norm(name) || '其他';
  if (SPACE_COLOR_MAP[s]) {
    const pair0 = SPACE_COLOR_MAP[s];
    return { type: 'initial', char: s.charAt(0), bg: pair0[0], fg: pair0[1] };
  }
  // 自定义空间：名称含内置空间关键词则沿用其专属配色（最长词优先）
  const keys = Object.keys(SPACE_COLOR_MAP).sort(function (a, b) { return b.length - a.length; });
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] !== '其他' && s.indexOf(keys[i]) >= 0) {
      const p = SPACE_COLOR_MAP[keys[i]];
      return { type: 'initial', char: s.charAt(0), bg: p[0], fg: p[1] };
    }
  }
  const pair = ICON_COLORS[iconColorIndex(s)];
  return { type: 'initial', char: s.charAt(0), bg: pair[0], fg: pair[1] };
}

// ---------- 智能推荐：标题为空时的 5 个「贴切本人」候选（纯函数，零云端依赖） ----------
// 信号：①个人历史(owner 加权) ②季节月份 ③家庭构成(members 入参) ④证件族内补全
// R1 同名排除：30 天内录过的不推；更早录过的仍可推（大概率已消耗/遗失，值得再录）
const SEASON_WORDS = {
  winter: ['冬季手套', '围巾', '羽绒服', '口罩', '帽子'],
  spring: ['雨伞', '口罩', '鞋子', '毛衣'],
  summer: ['雨伞', '充电器', '充电宝', '常用药'],
  autumn: ['大衣', '保温杯', '围巾', '常用药'],
};
const TITLE_FAMILIES = [
  ['身份证', '户口本', '护照', '医保卡', '社保卡', '驾驶证', '证件照'],
  ['充电器', '数据线', '充电宝'],
  ['冬季手套', '围巾', '帽子', '口罩'],
  ['感冒药', '创可贴', '体温计', '常用药'],
];
const CHILD_WORDS = ['玩具', '绘本', '尿不湿', '奶瓶'];
const ELDER_WORDS = ['血压计', '常用药', '体温计'];
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

// ---------- 信息模式个性化推荐（L1-L4 分层 + 画像信号） ----------
// 设计见《家序_家藏信息推荐与生日提醒_最终方案》§5-§7。
// 覆盖率基线：L1=10(人人有) L2=7(多数家庭) L3=4(条件持有) L4=1(小众)。
// 营业执照按用户决策降 L4，仅在「企业主」画像命中时进入推荐。
const INFO_LEVEL_BASE = { L1: 10, L2: 7, L3: 4, L4: 1 };
const INFO_FAMILIES = [
  ['身份证号', '社保卡号', '医保卡号', '护照号', '驾驶证号'],
  ['WiFi 名称', 'WiFi 密码', '宽带账号', '常用邮箱'],
  ['视频会员', '电商会员', '音乐会员'],
  ['加油卡', 'ETC 卡', '充电卡', '车牌号'],
  ['出生证明', '疫苗本', '体检卡'],
  ['营业执照号', '统一社会信用代码', '对公账户'],
];
// 画像标签 → 命中的词条（命中即 +5）
const INFO_PROFILE_HINTS = {
  hasChild: ['出生证明', '疫苗本', '健身卡'],
  hasCar: ['驾驶证号', '车牌号', '加油卡', 'ETC 卡', '充电卡'],
  hasHouse: ['房产证', '购房合同'],
  health: ['体检卡', '医保卡号', '健身卡'],
  business: ['营业执照号', '统一社会信用代码', '对公账户', '礼品卡'],
};
// 从家记物品标题反推画像（B 打底，零录入）：命中任一关键词即置位
const PROFILE_ITEM_HINTS = {
  hasCar: ['车钥匙', '行驶证', '驾驶证', '加油卡', 'ETC'],
  hasChild: ['奶瓶', '绘本', '尿不湿', '出生证明', '疫苗本', '玩具'],
  hasElder: ['血压计', '常用药', '体温计', '体检卡'],
  hasHouse: ['房产证', '购房合同', '租房合同'],
  health: ['体检卡', '常用药', '血压计', '健身卡'],
  business: ['营业执照', '公章', '发票章'],
};

// 反推画像：B(物品反推) + A(成员标签) 两路信号合并
function inferProfile(items, members) {
  const profile = { hasChild: false, hasCar: false, hasElder: false, hasHouse: false, health: false, business: false };
  (Array.isArray(items) ? items : []).forEach(function (it) {
    const title = norm(it && it.title);
    if (!title) return;
    Object.keys(PROFILE_ITEM_HINTS).forEach(function (k) {
      if (PROFILE_ITEM_HINTS[k].some(function (w) { return title.indexOf(w) >= 0; })) profile[k] = true;
    });
  });
  (Array.isArray(members) ? members : []).forEach(function (m) {
    if (!m) return;
    const tags = Array.isArray(m.tags) ? m.tags : [];
    const role = norm(m.role);
    if (role === '孩子' || tags.indexOf('孩子') >= 0) profile.hasChild = true;
    if (tags.indexOf('老人') >= 0 || role.indexOf('老人') >= 0) profile.hasElder = true;
    if (tags.indexOf('车主') >= 0) profile.hasCar = true;
    if (tags.indexOf('企业主') >= 0) profile.business = true;
  });
  return profile;
}

function suggestDefaultTitles(items, ctx) {
  const opts = ctx || {};
  const presetOverride = Array.isArray(opts.presetTitles) ? opts.presetTitles : null;
  const typeFilter = opts.typeFilter; // 'info' / 'item' / 空：信息模式只统计信息类历史
  const its = (Array.isArray(items) ? items : []).filter(function (it) {
    if (!typeFilter) return true;
    const t = it && it.type === 'info' ? 'info' : 'item';
    return t === typeFilter;
  });
  const month = opts.month || (new Date().getMonth() + 1);
  const members = Array.isArray(opts.members) ? opts.members : [];
  const season = (month === 12 || month <= 2) ? 'winter' : (month <= 5 ? 'spring' : (month <= 8 ? 'summer' : 'autumn'));
  const seasonWords = SEASON_WORDS[season] || [];
  const now = Date.now();
  const recorded = {};
  const fresh = {};
  its.forEach(function (it) {
    const t = norm(it && it.title).toLowerCase();
    if (!t) return;
    (recorded[t] = recorded[t] || []).push(it);
    const when = Date.parse(it.updatedAt || it.createdAt || '');
    if (when && now - when <= RECENT_MS) fresh[t] = true;
  });
  const hasChild = members.some(function (m) { return m && m.role === '孩子'; });
  const hasElder = members.some(function (m) { return m && m.role && m.role.indexOf('老') >= 0; });
  // 信息模式画像（仅 presetOverride 存在时计算，物品模式零开销）
  // 画像信号取全量家记（含物品）：车钥匙/奶瓶等物品反推有车/有娃；未传时退回 its。
  const isInfoPool = !!presetOverride;
  const profileItems = Array.isArray(opts.profileItems) ? opts.profileItems : its;
  const profile = isInfoPool ? inferProfile(profileItems, members) : null;
  const seen = {};
  const candidates = [];
  const pool = presetOverride || TITLE_PRESETS.concat(seasonWords, CHILD_WORDS);
  pool.forEach(function (entry) {
    // 兼容：字符串 = 物品模式/老测试；{text,level} = 信息模式分层词
    const w = typeof entry === 'string' ? entry : (entry && entry.text);
    if (!w || seen[w]) return;
    seen[w] = true;
    candidates.push(typeof entry === 'string' ? { text: w } : { text: w, level: entry.level });
  });
  const scored = [];
  candidates.forEach(function (c, order) {
    const w = c.text;
    const k = norm(w).toLowerCase();
    if (fresh[k]) return; // R1：30 天内已录不推
    let s = 0;
    (recorded[k] || []).forEach(function (it) {
      s += isInfoPool ? 3 : 2; // 历史频次：信息模式上调到 +3/次
      if (it.canEdit === true) s += isInfoPool ? 4 : 2; // isMe 视角：信息模式 +4
    });
    if (seasonWords.indexOf(w) >= 0) s += 4;
    else if (Object.keys(SEASON_WORDS).some(function (ss) { return SEASON_WORDS[ss] !== seasonWords && SEASON_WORDS[ss].indexOf(w) >= 0; })) s -= 2; // 非当季降权
    TITLE_FAMILIES.forEach(function (g) {
      if (g.indexOf(w) >= 0 && g.some(function (m) { return m !== w && recorded[m]; })) s += 5;
    });
    if (hasChild && CHILD_WORDS.indexOf(w) >= 0) s += 3;
    if (hasElder && ELDER_WORDS.indexOf(w) >= 0) s += 3;
    if (isInfoPool) {
      // 覆盖率基线：L1=10 L2=7 L3=4 L4=1
      s += INFO_LEVEL_BASE[c.level] !== undefined ? INFO_LEVEL_BASE[c.level] : 0;
      // 画像匹配 +10/项：个性化优先于通用覆盖率。
      // 若按方案初稿 +5，L4(1)+5=6 仍低于 L1(10)，企业主永远看不到营业执照，
      // 「不同人看到不一样」不成立；+10 使画像命中的小众词可越过 L1 进入前 5。
      Object.keys(INFO_PROFILE_HINTS).forEach(function (p) {
        if (profile[p] && INFO_PROFILE_HINTS[p].indexOf(w) >= 0) s += 10;
      });
      // 信息词族同族补全 +5
      INFO_FAMILIES.forEach(function (g) {
        if (g.indexOf(w) >= 0 && g.some(function (m) { return m !== w && recorded[m]; })) s += 5;
      });
    }
    scored.push({ text: w, icon: iconFor(w, ''), score: s, order: order });
  });
  scored.sort(function (a, b) { return (b.score - a.score) || (a.order - b.order); });
  return scored.slice(0, Math.max(1, opts.limit || 5));
}

// 联想：只吃「当前条目」数组 + 常量，绝不读取旧位置索引，也不落盘
function suggestTitles(input, items, limit) {
  const q = norm(input).toLowerCase();
  const max = limit || 5;
  if (!q) return [];
  const out = [];
  const seen = {};
  (items || []).forEach(function (it) {
    const t = norm(it && it.title);
    const k = t.toLowerCase();
    if (!t || seen[k] || k.indexOf(q) < 0) return;
    seen[k] = 1;
    out.push({ text: t, source: 'history', itemId: it.id, item: it });
  });
  TITLE_PRESETS.forEach(function (t) {
    const k = t.toLowerCase();
    if (seen[k] || k.indexOf(q) < 0) return;
    seen[k] = 1;
    out.push({ text: t, source: 'preset', itemId: null, item: null });
  });
  return out.slice(0, max);
}
function suggestLocations(input, items, limit) {
  const q = norm(input).toLowerCase();
  const max = limit || 5;
  if (!q) return [];
  const out = [];
  const seen = {};
  (items || []).forEach(function (it) {
    const loc = norm(it && it.location);
    const k = loc.toLowerCase();
    if (!loc || seen[k] || k.indexOf(q) < 0) return;
    seen[k] = 1;
    out.push({ text: loc, space: norm(it && it.space) });
  });
  return out.slice(0, max);
}
// 可选 type 参数：同名隔离，避免物品「证件」与信息「证件」互判为同一条（修复 H）
// 不传 type 时保持旧行为，兼容既有调用与测试
function findSameTitle(title, items, type, issuer, account) {
  const t = norm(title);
  if (!t) return null;
  let pool = (items || []).filter(function (it) { return norm(it && it.title) === t; });
  if (type === 'info' || type === 'item') {
    const sameType = pool.filter(function (it) { return (it && it.type === 'info' ? 'info' : 'item') === type; });
    // 仅当同类型确有命中时按类型收窄；老数据无 type 字段时回退全量，避免漏判
    if (sameType.length) pool = sameType;
  }
  // 平台维度（仅信息类）：填了平台就只与同平台的算同名，不同平台（中石化/中石油加油卡）各自独立
  if (type === 'info') {
    const iss = norm(issuer);
    if (iss) {
      const sameIss = pool.filter(function (it) { return norm(it && it.issuer) === iss; });
      if (!sameIss.length) return null;
      pool = sameIss;
    }
    // 账号维度（仅信息类）：两边都填了账号才比较（归一化忽略空格/横线/大小写）；不同账号各自独立，
    // 任意一边没填账号仍算同名（老记录补账号不会漏掉提醒）；不同账号不算同名
    const acc = accountKey(account);
    if (acc) {
      const sameAcc = pool.filter(function (it) {
        const a = accountKey(it && it.account);
        return !a || a === acc;
      });
      if (!sameAcc.length) return null;
      pool = sameAcc;
    }
  }
  if (!pool.length) return null;
  return pool.filter(function (it) { return it.canEdit; })[0] || pool[0];
}
function guessSpace(text, spaces) {
  const t = norm(text);
  if (!t) return '';
  const pool = (spaces || allSpaces()).filter(function (x) { return x && x !== '其他'; });
  let best = '';
  pool.forEach(function (x) { if (t.indexOf(x) >= 0 && x.length > best.length) best = x; });
  return best;
}
function guessCategory(title) {
  const t = norm(title);
  if (!t) return '';
  let best = '', bestLen = 0;
  Object.keys(CATEGORY_RULES).forEach(function (cat) {
    CATEGORY_RULES[cat].forEach(function (word) {
      if (t.indexOf(word) >= 0 && word.length > bestLen) { best = cat; bestLen = word.length; }
    });
  });
  return best;
}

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
function visLabel(v) { return v === 'only_me' ? '仅自己可见' : '家人可见'; }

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
  return fkeys.readCtx();
}
function newBatchId() {
  return 'jc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ---------- 行映射 ----------
// ---------- 变更历史（V1：事件级日志 + 可见性同步 + 级联清理） ----------
const HIST_FIELD_LABEL = {
  title: '名称', location: '位置', space: '空间', category: '分类',
  note: '备注', visibility: '可见性', photoKey: '照片', issuer: '平台',
};
const HIST_FIELDS = ['title', 'location', 'space', 'category', 'note', 'issuer'];
const HIST_LIMIT = 20;

// 把一次 update 的 patch 与旧行 diff，生成一条事件级摘要；返回 null 表示无变化
function diffSummary(oldRow, newRow, patch) {
  if (!oldRow) return null;
  const parts = [];
  HIST_FIELDS.forEach(function (k) {
    if (patch[k] === undefined) return;
    const before = norm(oldRow[k]);
    const after = norm(patch[k]);
    if (before !== after) {
      parts.push(HIST_LABEL[k] + '：' + (before || '空') + ' → ' + (after || '空'));
    }
  });
  if (patch.visibility !== undefined) {
    const bv = oldRow.visibility || 'only_me';
    const av = patch.visibility;
    if (bv !== av) parts.push('可见性：' + visLabel(bv) + ' → ' + visLabel(av));
  }
  if (patch.belongTo !== undefined) {
    const b = norm(oldRow.belong_to);
    const a = norm(patch.belongTo);
    if (b !== a) {
      parts.push('归属：' + (patch.belongFromName || b || '自己') + ' → ' + (patch.belongToName || a || '自己'));
    }
  }
  // 安全红线 1：敏感值（本机私密模式）永不进历史明文，只记「内容已修改」。
  // 有效值口径：云端行值 ‖ 本地 secret（敏感值云端恒空，需从本地取旧值比对）
  // 遗漏点②修正：非敏感共享值例外，记「旧 → 新」供家人对质（共享值已过 checkValueRedline，无密码词）。
  // 判定口径：新值敏感 = patch.secretLocal === true（含共享转私密，防新密码泄入历史）；
  //          旧值敏感 = 云端值为空且本机存在密文（secretLocal 恒存空串，本机有值即敏感）。
  if (patch.value !== undefined) {
    const localOld = norm(getSecretValue(oldRow.id));
    const before = norm(oldRow.value) || localOld;
    const after = norm(patch.value);
    if (before !== after) {
      const oldIsSecret = !norm(oldRow.value) && !!localOld;
      const newIsSecret = patch.secretLocal === true;
      if (oldIsSecret || newIsSecret) {
        parts.push('内容已修改');
      } else {
        parts.push('内容：' + (before || '空').slice(0, 60) + ' → ' + (after || '空').slice(0, 60));
      }
    }
  }
  // 平台账号：历史共享可见，只记脱敏后的值（手机号 138****5678，邮箱/微信号原样）
  if (patch.account !== undefined) {
    const before = norm(oldRow.account);
    const after = norm(patch.account);
    if (before !== after) {
      parts.push('平台账号：' + (before ? maskAccount(before) : '空') + ' → ' + (after ? maskAccount(after) : '空'));
    }
  }
  // 到期日：提醒关键字段，改错会错过续期，记「旧 → 新」（日期明文非敏感）
  if (patch.expireAt !== undefined) {
    const b = String(norm(oldRow.expire_at) || '').slice(0, 10);
    const a = String(norm(patch.expireAt) || '').slice(0, 10);
    if (b !== a) parts.push('到期日：' + (b || '空') + ' → ' + (a || '空'));
  }
  // 照片：证据类内容，只记事件不记存储键明文
  if (patch.photoKey !== undefined) {
    const b = norm(oldRow.photo_key);
    const a = norm(patch.photoKey);
    if (b !== a) parts.push(!a ? '照片已移除' : (!b ? '照片已添加' : '照片已更换'));
  }
  if (!parts.length) return null;
  return parts.join('；');
}
const HIST_LABEL = HIST_FIELD_LABEL;

function historyRow(item, action, summary, actor, patch, detail) {
  const visibility = (patch && patch.visibility !== undefined) ? patch.visibility : (item.visibility || 'only_me');
  const fam = (visibility !== 'only_me') ? (item.family_id || null) : null;
  return {
    item_id: Number(item.id), owner_id: item.owner_id || '',
    family_id: fam ? Number(fam) : null,
    visibility: visibility, action: action,
    field: (detail && detail.field) || null,
    from_value: (detail && detail.from_value) || null,
    to_value: summary || null,
    actor_name: actor || '', created_at: nowIso(),
  };
}

// 历史保留上限：每条家藏只留最近 50 条事件（展示 20 条，留缓冲）；insert 成功后异步清理最旧的。
// 只用 select/eq/delete 组合（云库封装无 limit/offset/lt），靠客户端排序算出待删行。
const HIST_KEEP = 50;
function trimHistory(itemId) {
  return cloud.database.from('home_item_history').select('id').eq('item_id', Number(itemId)).then(function (r) {
    if (r && r.error) return { data: null, error: r.error };
    const rows = (r && Array.isArray(r.data)) ? r.data : [];
    if (rows.length <= HIST_KEEP) return { data: { trimmed: 0 }, error: null };
    rows.sort(function (a, b) { return Number(b.id) - Number(a.id); });
    const stale = rows.slice(HIST_KEEP);
    return Promise.all(stale.map(function (row) {
      return cloud.database.from('home_item_history').delete().eq('id', Number(row.id));
    })).then(function (drs) {
      const failed = drs.filter(function (d) { return d && d.error; }).length;
      if (failed) return { data: { trimmed: stale.length - failed }, warning: '部分旧历史未清理' };
      return { data: { trimmed: stale.length }, error: null };
    });
  });
}

function rowToItem(row, me) {
  return {
    id: row.id,
    title: row.title || '',
    type: row.type === 'info' ? 'info' : 'item',
    value: row.value || '',
    expireAt: row.expire_at || null,
    // 家庭档案 P1：到期提醒三件套 + 场景标记（borrow=借阅卡卡面）
    remindBefore: (row.remind_before === null || row.remind_before === undefined) ? null : Number(row.remind_before),
    remindTo: row.remind_to || 'owner',
    remindOff: !!row.remind_off,
    scene: row.scene || '',
    location: row.location || '',
    space: row.space || '',
    category: row.category || '',
    issuer: row.type === 'info' ? (row.issuer || '') : '',
    account: row.type === 'info' ? (row.account || '') : '',
    note: row.note || '',
    photoKey: row.photo_key || '',
    belongTo: row.belong_to || '',
    visibility: row.visibility || 'only_me',
    verifiedAt: row.verified_at || null,
    viewCount: Number(row.view_count || 0),
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    familyId: row.family_id || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    deletedAt: Number(row.deleted_at) || 0,
    updatedBy: row.updated_by || '',
    updatedByName: row.updated_by_name || row.owner_name || '',
    // 只有创建者可改（RLS update/delete = owner_id = auth.uid()），前端据此隐藏操作按钮
    canEdit: me ? String(row.owner_id || '') === String(me) : false,
  };
}
function itemToRow(payload, ctx) {
  const visibility = VISIBILITY.indexOf(payload.visibility) >= 0 ? payload.visibility : 'only_me';
  const shared = visibility !== 'only_me';
  // 红线校验对标题/值全量生效（防敏感词从任意字段绕入）
  const red = checkValueRedline(payload.value) || checkValueRedline(payload.title);
  if (red) return { error: red };
  const row = {
    title: norm(payload.title),
    location: norm(payload.location),
    space: norm(payload.space) || '其他',
    category: norm(payload.category),
    issuer: payload.type === 'info' ? norm(payload.issuer).slice(0, ISSUER_MAX) : '',
    note: norm(payload.note),
    belong_to: norm(payload.belongTo).slice(0, 64),
    visibility: visibility,
    updated_at: nowIso(),
    type: payload.type === 'info' ? 'info' : 'item',
  };
  if (payload.type === 'info') {
    // 敏感且未显式共享：云端 value 置空，值只写本地 secret（决策 3/9）
    row.value = payload.secretLocal ? '' : (norm(payload.value) || '');
    // 平台账号：红线校验 + 仅露出条件满足时落库（切走分类 / 物品不留下隐形字段）
    const accRed = checkAccountRedline(payload.account);
    if (accRed) return { error: accRed };
    row.account = accountApplicable({ type: 'info', category: row.category, title: row.title, issuer: row.issuer })
      ? norm(payload.account).slice(0, ACCOUNT_MAX) : '';
  }
  if (payload.expireAt) row.expire_at = payload.expireAt;
  // 家庭档案 P1：提醒字段（NULL=未开提醒；0=当天）与借阅卡场景标记，仅信息类写入
  if (payload.type === 'info') {
    if (payload.scene) row.scene = norm(payload.scene).slice(0, 20);
    if (payload.remindBefore !== undefined) {
      const rb = payload.remindBefore;
      row.remind_before = (rb === null || rb === '' || rb === undefined || isNaN(Number(rb))) ? null : Math.max(0, Math.round(Number(rb)));
    }
    if (payload.remindTo !== undefined) row.remind_to = (payload.remindTo === 'family' || (payload.remindTo && payload.remindTo !== 'owner')) ? String(payload.remindTo).slice(0, 64) : 'owner';
    row.remind_off = !!payload.remindOff;
  }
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

// ---------- 回收站二期：级联与彻底删除辅助 ----------
function cascadeRemoveTasks(id) {
  try {
    const archiveLink = require('./archive-link');
    const taskStore = require('./cloud-store').createTaskStore();
    return archiveLink.removeDerivedBySource(taskStore, String(id), ['return', 'expire']).then(function () {
      return { table: 'archive_tasks', error: null };
    }, function () { return { table: 'archive_tasks', error: null }; });
  } catch (e) { return Promise.resolve({ table: 'archive_tasks', error: null }); }
}

// 彻底删除单行：物理删 home_items → 清该条本机密文 + 历史 / 移动 / 旧位置三表
function purgeHomeRow(id) {
  return safe(cloud.database.from('home_items').delete().eq('id', Number(id)).select().then(function (r) {
    if (r.error) return { data: null, error: r.error };
    const removed = Array.isArray(r.data) ? r.data : [];
    if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
    setSecretValue(Number(id), '');
    const cleanups = ['home_item_history', 'home_item_moves', 'home_item_old_locations'].map(function (t) {
      return safe(cloud.database.from(t).delete().eq('item_id', Number(id)).select().then(function (cr) {
        return { table: t, error: cr && cr.error ? cr.error : null };
      }));
    });
    return Promise.all(cleanups).then(function (rs) {
      const out = { data: { purged: removed.length }, error: null };
      const failed = rs.filter(function (x) { return x && x.error; }).map(function (x) { return x.table; });
      if (failed.length) out.warning = '记录已彻底删除，但部分历史未清理：' + failed.join('、');
      return out;
    });
  }));
}

// 旧硬删（软删列缺失时降级）：物理删行 + 清本机密文 + 三表历史 + 级联删派生待办
function hardRemoveHome(id) {
  return safe(cloud.database.from('home_items').delete()
    .eq('id', Number(id))
    .select()
    .then(function (r) {
      if (r.error) return { data: null, error: r.error };
      const removed = Array.isArray(r.data) ? r.data : [];
      if (!removed.length) return { data: null, error: ERR.NOT_FOUND };
      setSecretValue(Number(id), '');
      const cleanups = ['home_item_history', 'home_item_moves', 'home_item_old_locations'].map(function (t) {
        return safe(cloud.database.from(t).delete().eq('item_id', Number(id)).select().then(function (cr) {
          return { table: t, error: cr && cr.error ? cr.error : null };
        }));
      });
      cleanups.push(cascadeRemoveTasks(id));
      return Promise.all(cleanups).then(function (rs) {
        const out = { data: { removed: removed.length, soft: false }, error: null };
        const failed = rs.filter(function (x) { return x && x.error; }).map(function (x) { return x.table; });
        if (failed.length) out.warning = '记录已删除，但部分历史未清理：' + failed.join('、');
        return out;
      });
    }));
}

function createStore() {
  return require('./chat-sync').wrapStore({
    // 不带 familyId：RLS 全量可见集（本人私密 + 所属各家共享），供跨家只读搜索/镜像使用。
    // 带 familyId：当前家视图 = 当前家共享（family_id = familyId）+ 本人私密（family_id IS NULL）。
    // 权限始终由 RLS 承担，客户端过滤只做展示分组，不作为安全手段。
    list(options) {
      const o = (options && typeof options === 'object') ? options
        : (options !== undefined && options !== null ? { familyId: options } : {});
      const fid = o.familyId;
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items')
          .select('*')
          .order('created_at', { ascending: false })
          .then(function (r) {
            if (r.error) return { data: null, error: r.error };
            let items = (r.data || []).filter(function (row) { return !rc.isDeleted(row); }).map(function (row) { return rowToItem(row, me); });
            if (fid !== undefined && fid !== null && String(fid) !== '') {
              items = items.filter(function (it) {
                return !it.familyId || String(it.familyId) === String(fid);
              });
            }
            return { data: items, error: null };
          }));
      });
    },

    create(payload) {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        if (!payload || !norm(payload.title) || (payload.type !== 'info' && !norm(payload.location))) {
          return { data: null, error: ERR.INVALID_PAYLOAD };
        }
        const ctxFull = { session: ctx.session, family: getFamilyContext() };
        const built = itemToRow(payload, ctxFull);
        if (built.error) return { data: null, error: built.error };
        return safe(insertHomeRow(built.row, true).then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const created = Array.isArray(r.data) ? r.data[0] : null;
          if (!created) return { data: null, error: ERR.NOT_FOUND };
          const actor = ctx.session.user.name || '';
          // 敏感+本地模式（决策 3/9）：值只存本机 secret，云端行 value 为空
          if (payload.type === 'info' && payload.secretLocal && norm(payload.value)) {
            setSecretValue(created.id, payload.value);
          }
          const hrow = historyRow(created, 'create', '创建了这条记录', actor, {});
          return safe(cloud.database.from('home_item_history').insert(hrow).then(function (hr) {
            const out = { data: rowToItem(created, ctx.session.user.id), error: null };
            if (hr && hr.error) out.warning = '已记下，但历史记录可能不完整';
            // 断点②补齐：创建即带提醒参数 → 与 update 同口径派生到期待办。
            // expireDesired 内部校验 type/expireAt/remindBefore/remindOff，不满足时为 no-op；
            // safe 包裹 + 函数内延迟 require，防测试环境与循环依赖被击穿；await + 告警口径与 update 一致。
            const remindGiven = payload.remindBefore !== undefined || payload.remindTo !== undefined
              || payload.remindOff !== undefined;
            if (payload.type === 'info' && remindGiven) {
              const archiveLink = require('./archive-link');
              const taskStore = require('./cloud-store').createTaskStore();
              return safe(archiveLink.syncExpireTask(taskStore, rowToItem(created, ctx.session.user.id), {
                meId: created.owner_id || '',
                meName: created.owner_name || (ctx.session.user && ctx.session.user.name) || '',
                members: payload.remindMembers || undefined,
              }).then(function (sr) {
                if (sr && sr.error) out.warning = (out.warning ? out.warning + '；' : '') + '到期提醒待办未同步，请稍后在到期提醒页重试';
                return out;
              }));
            }
            return out;
          }));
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
        if (patch.issuer !== undefined) row.issuer = norm(patch.issuer).slice(0, ISSUER_MAX);
        if (patch.account !== undefined) {
          const accRed = checkAccountRedline(patch.account);
          if (accRed) return { data: null, error: accRed };
          row.account = norm(patch.account).slice(0, ACCOUNT_MAX);
        }
        if (patch.note !== undefined) row.note = norm(patch.note);
        if (patch.type !== undefined) row.type = patch.type === 'info' ? 'info' : 'item';
        if (patch.expireAt !== undefined) row.expire_at = patch.expireAt || null;
        if (patch.scene !== undefined) row.scene = norm(patch.scene).slice(0, 20) || null;
        if (patch.remindBefore !== undefined) {
          const rb = patch.remindBefore;
          row.remind_before = (rb === null || rb === '' || rb === undefined || isNaN(Number(rb))) ? null : Math.max(0, Math.round(Number(rb)));
        }
        if (patch.remindTo !== undefined) {
          row.remind_to = (patch.remindTo === 'family' || (patch.remindTo && patch.remindTo !== 'owner')) ? String(patch.remindTo).slice(0, 64) : 'owner';
        }
        if (patch.remindOff !== undefined) row.remind_off = !!patch.remindOff;
        if (patch.value !== undefined) {
          const red = checkValueRedline(patch.value);
          if (red) return { data: null, error: red };
          row.value = patch.secretLocal ? '' : norm(patch.value);
        }
        if (patch.photoKey !== undefined) row.photo_key = patch.photoKey || null;
        if (patch.belongTo !== undefined) row.belong_to = norm(patch.belongTo).slice(0, 64);
        if (patch.visibility !== undefined) {
          const v = VISIBILITY.indexOf(patch.visibility) >= 0 ? patch.visibility : 'only_me';
          row.visibility = v;
          if (v !== 'only_me') {
            const fam = getFamilyContext();
            if (!fam || !fam.familyId) return { data: null, error: ERR.NO_FAMILY };
            row.family_id = Number(fam.familyId);
          } else {
            // INV-4：可见范围降为私有后，提醒对象只能是 owner
            row.remind_to = 'owner';
          }
        }
        if (patch.verifiedAt !== undefined) row.verified_at = patch.verifiedAt;
        row.updated_by = ctx.session.user.id || '';
        row.updated_by_name = ctx.session.user.name || '';
        const actor = ctx.session.user.name || '';
        const wantDemote = patch.visibility === 'only_me';

        // 先取旧行（用于 diff 与可见性判定）；读失败不阻断主更新，仅跳过日志
        return safe(cloud.database.from('home_items').select('*').eq('id', Number(id)).then(function (oldRes) {
          const oldRow = oldRes && !oldRes.error && Array.isArray(oldRes.data) ? oldRes.data[0] : null;
          // 平台账号：露出条件失效（改分类 / 清空平台 / 转物品）时自动清空，不留隐形字段
          if (oldRow) {
            const effType = row.type !== undefined ? row.type : oldRow.type;
            const effCat = row.category !== undefined ? row.category : oldRow.category;
            const effTitle = row.title !== undefined ? row.title : oldRow.title;
            const effIss = row.issuer !== undefined ? row.issuer : oldRow.issuer;
            const effAcc = row.account !== undefined ? row.account : oldRow.account;
            const applicable = accountApplicable({
              type: effType === 'info' ? 'info' : 'item', category: effCat, title: effTitle, issuer: effIss,
            });
            if (!applicable) {
              if (norm(effAcc)) { row.account = ''; patch.account = ''; }
            } else if (row.account !== undefined) {
              row.account = norm(row.account).slice(0, ACCOUNT_MAX);
            }
          }
          return safe(updateHomeRow(row, Number(id), true).then(function (r) {
              if (r.error) return { data: null, error: r.error };
              const affected = Array.isArray(r.data) ? r.data : [];
              if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
              const saved = affected[0];
              const out = { data: rowToItem(saved, ctx.session.user.id), error: null };
              const extra = [];

              // 家庭档案 P1：到期提醒联动（到期日续期 → 替换派生待办；提醒字段变化 → 同步/关闭）
              // 可见性变化也要重算：降为 only_me 时 remind_to 回退 owner（INV-4），派生待办需同步收口
              const remindTouched = patch.expireAt !== undefined || patch.remindBefore !== undefined
                || patch.remindTo !== undefined || patch.remindOff !== undefined || patch.visibility !== undefined;
              if (remindTouched && saved && saved.type === 'info') {
                extra.push(safe((function () {
                  const archiveLink = require('./archive-link');
                  const taskStore = require('./cloud-store').createTaskStore();
                  return archiveLink.syncExpireTask(taskStore, rowToItem(saved, ctx.session.user.id), {
                    meId: saved.owner_id || '',
                    meName: saved.owner_name || (ctx.session.user && ctx.session.user.name) || '',
                    members: patch.remindMembers || undefined,
                  });
                })().then(function (sr) { return { remindError: sr && sr.error ? sr.error : null }; })));
              }

              // 事件级日志先算：value 的 diff 依赖本地 secret 旧值，必须在 secret 同步之前取
              const summary = diffSummary(oldRow, saved, patch);
              // 本地 secret 同步：本地模式写入新值；转上云（未开 secretLocal）时清除本机残留
              if (patch.value !== undefined) {
                setSecretValue(Number(id), patch.secretLocal ? norm(patch.value) : '');
              }

              // 可见性降级：把该条目全部历史同步降为 only_me（P0）
              if (wantDemote && oldRow && oldRow.visibility !== 'only_me') {
                extra.push(safe(cloud.database.from('home_item_history')
                  .update({ visibility: 'only_me', family_id: null })
                  .eq('item_id', Number(id))
                  .then(function (dr) { return { demoteError: dr && dr.error ? dr.error : null }; })));
              }
              if (summary) {
                const belongDetail = (oldRow && patch.belongTo !== undefined && norm(oldRow.belong_to) !== norm(patch.belongTo))
                  ? { field: 'belong_to', from_value: patch.belongFromName || norm(oldRow.belong_to) || '自己' }
                  : null;
                const hrow = historyRow(saved, 'edit', summary, actor, patch, belongDetail);
                extra.push(safe(cloud.database.from('home_item_history').insert(hrow).then(function (hr) {
                  return { logError: hr && hr.error ? hr.error : null };
                })));
                // 历史保留上限：insert 成功后异步清理（失败不阻断主流程，仅 warning）
                extra.push(safe(trimHistory(Number(id)).then(function (tr) {
                  return tr && tr.warning ? { trimWarning: tr.warning } : tr;
                })));
              }
              // 单条编辑改位置：补写旧位置索引（batch_id 留空，与批量整理区分；可见性沿用旧行，绝不因改共享而提升旧位置可见范围）
              if (oldRow && patch.location !== undefined && norm(oldRow.location) && norm(oldRow.location) !== norm(patch.location)) {
                const oldVis = (oldRow.visibility === 'only_me' || saved.visibility === 'only_me')
                  ? 'only_me'
                  : (VISIBILITY.indexOf(oldRow.visibility) >= 0 ? oldRow.visibility : 'only_me');
                const oldLocRow = {
                  item_id: Number(id),
                  old_location: norm(oldRow.location),
                  old_space: norm(oldRow.space),
                  visibility: oldVis,
                  created_at: nowIso(),
                };
                if (oldVis !== 'only_me' && saved.family_id) oldLocRow.family_id = Number(saved.family_id);
                extra.push(safe(cloud.database.from('home_item_old_locations').insert(oldLocRow).then(function (lr) {
                  return { oldLocError: lr && lr.error ? lr.error : null };
                })));
              }
              if (!extra.length) return out;
              return Promise.all(extra).then(function (rs) {
                const warnings = [];
                rs.forEach(function (x) {
                  if (x && x.demoteError) warnings.push('历史可见性同步未完成，请重试');
                  if (x && x.logError) warnings.push('历史记录可能不完整');
                  if (x && x.oldLocError) warnings.push('旧位置索引未更新，搜旧位置可能找不到');
                  if (x && x.remindError) warnings.push('到期提醒待办未同步，请稍后在到期提醒页重试');
                });
                if (warnings.length) out.warning = warnings.join('；');
                return out;
              });
            }));
        }));
      });
    },

    // 同名「更新」专用：只写白名单字段，锁定 visibility/family_id/owner_id
    updateLocked(id, patch) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      const safePatch = {};
      ['title', 'location', 'space', 'category', 'issuer', 'account', 'note', 'photoKey', 'type', 'value', 'expireAt', 'secretLocal', 'belongTo', 'belongFromName', 'belongToName', 'scene', 'remindBefore', 'remindTo', 'remindOff'].forEach(function (k) {
        if (patch && patch[k] !== undefined) safePatch[k] = patch[k];
      });
      return this.update(id, safePatch);
    },

    // 软删：写 deleted_at，保留历史 / 旧位置 / 本机密文（回收站二期 Q3）；
    // 名下派生待办（还书 / 到期）同步移入回收站并写 meta.reason=deleted，供恢复时级联还原。
    remove(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const ts = Date.now();
        return safe(cloud.database.from('home_items')
          .update({ deleted_at: ts, updated_at: nowIso() })
          .eq('id', Number(id))
          .select()
          .then(function (r) {
            if (r.error) {
              // 软删列缺失降级：回旧硬删（删行 + 清历史 + 清本机密文 + 级联删待办），保持删除可用
              if (rc.isMissingColError(r.error)) return hardRemoveHome(id);
              return { data: null, error: r.error };
            }
            const affected = Array.isArray(r.data) ? r.data : [];
            if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
            return cascadeRemoveTasks(id).then(function (t) {
              const out = { data: { removed: affected.length, soft: true, deletedAt: ts }, error: null };
              if (t && t.error) out.warning = '记录已移入回收站，但相关提醒待办未同步移入';
              return out;
            });
          }));
      });
    },

    // 回收站列表：30 天内软删记录，按 deleted_at 倒序
    listDeleted() {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items').select('*').order('created_at', { ascending: false }).then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const cutoff = rc.recycleCutoff();
          const rows = (r.data || []).filter(function (row) {
            const d = rc.deletedAtOf(row);
            return d > 0 && d >= cutoff;
          }).sort(function (a, b) { return rc.deletedAtOf(b) - rc.deletedAtOf(a); });
          return { data: rows.map(function (row) { return rowToItem(row, me); }), error: null };
        }));
      });
    },

    // 恢复：校验过期 → 清 deleted_at；派生待办级联恢复由 recycle-store 统一编排
    restore(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items').select('*').eq('id', Number(id)).then(function (r0) {
          if (r0.error) return { data: null, error: r0.error };
          const row = (r0.data || [])[0];
          if (!row) return { data: null, error: ERR.NOT_FOUND };
          if (me && String(row.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
          const d = rc.deletedAtOf(row);
          if (!d) return { data: null, error: ERR.NOT_FOUND };
          if (d < rc.recycleCutoff()) return { data: null, error: ERR.EXPIRED };
          return safe(cloud.database.from('home_items')
            .update({ deleted_at: 0, updated_at: nowIso() })
            .eq('id', Number(id))
            .select()
            .then(function (r) {
              if (r.error) return { data: null, error: r.error };
              const affected = Array.isArray(r.data) ? r.data : [];
              if (!affected.length) return { data: null, error: ERR.NOT_FOUND };
              return { data: { restored: affected.length }, error: null };
            }));
        }));
      });
    },

    // 彻底删除：仅软删行可彻底删；物理删云行 → 清本机密文 + 历史 / 移动 / 旧位置三表
    purge(id) {
      if (!id) return Promise.resolve({ data: null, error: ERR.INVALID_ID });
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items').select('*').eq('id', Number(id)).then(function (r0) {
          if (r0.error) return { data: null, error: r0.error };
          const row = (r0.data || [])[0];
          if (!row || !rc.isDeleted(row)) return { data: null, error: ERR.NOT_FOUND };
          if (me && String(row.owner_id || '') !== String(me)) return { data: null, error: ERR.FORBIDDEN };
          return purgeHomeRow(id);
        }));
      });
    },

    // 过期清理：best-effort 物理删 deleted_at < 30 天截止线的软删行，并清本机与历史
    purgeExpired() {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        const me = ctx.session && ctx.session.user ? ctx.session.user.id : '';
        return safe(cloud.database.from('home_items').select('*').then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const cutoff = rc.recycleCutoff();
          const expired = (r.data || []).filter(function (row) {
            const d = rc.deletedAtOf(row);
            if (me && String(row.owner_id || '') !== String(me)) return false;
            return d > 0 && d < cutoff;
          });
          let purged = 0;
          return expired.reduce(function (p, row) {
            return p.then(function () {
              return purgeHomeRow(row.id).then(function (pr) {
                if (pr && !pr.error && pr.data && pr.data.purged) purged += pr.data.purged;
              });
            });
          }, Promise.resolve()).then(function () {
            return { data: { purged: purged }, error: null };
          });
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

    // 变更历史：home_item_history（事件级）+ home_item_moves（位置整理）合并，倒序，最多 20 条
    // 两条查询独立，任一失败只记录 warning，另一路仍展示（历史面板只读，非关键路径）
    listHistory(itemId) {
      return requireSession().then(function (ctx) {
        if (ctx.error) return { data: null, error: ctx.error };
        let q = cloud.database.from('home_item_history').select('*');
        if (itemId) q = q.eq('item_id', Number(itemId));
        return safe(q.order('created_at', { ascending: false }).then(function (r) {
          if (r.error) return { data: null, error: r.error };
          const edits = (r.data || []).map(function (row) {
            return {
              id: 'h' + row.id, kind: row.action || 'edit',
              text: row.to_value || '', actorName: row.actor_name || '',
              createdAt: row.created_at || null,
              visibility: row.visibility || 'only_me',
            };
          });
          return safe(cloud.database.from('home_item_moves')
            .select('*').order('created_at', { ascending: false }).then(function (mr) {
              const warnings = [];
              let moves = [];
              if (mr && mr.error) {
                warnings.push('位置整理记录暂不可用');
              } else {
                moves = (mr.data || []).filter(function (row) {
                  return !itemId || Number(row.item_id) === Number(itemId);
                }).map(function (row) {
                  return {
                    id: 'm' + row.id, kind: 'move',
                    text: '位置：' + (row.from_location || '空') + ' → ' + (row.to_location || '空'),
                    actorName: '', createdAt: row.created_at || null,
                    visibility: row.visibility || 'only_me',
                  };
                });
              }
              const all = edits.concat(moves).sort(function (a, b) {
                return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
              }).slice(0, HIST_LIMIT);
              const out = { data: all, error: null };
              if (warnings.length) out.warning = warnings.join('；');
              return out;
            }));
        }));
      });
    },

    // 搜索：名称/平台/位置/空间/分类/备注 + 旧位置；命中旧位置时打标。
    // 纯客户端过滤，不进本地缓存（私密不落本地，P0 决策）。
    search(keyword, items, oldRows) {
      const kw = norm(keyword).toLowerCase();
      if (!kw) return { data: items || [], error: null };
      const olds = oldRows || [];
      const hit = (text) => String(text || '').toLowerCase().indexOf(kw) >= 0;
      const result = [];
      (items || []).forEach(function (it) {
        const base = hit(it.title) || hit(it.location) || hit(it.space) || hit(it.category) || hit(it.note) || hit(it.issuer);
        // 值命中：仅用于筛出条目，结果永不回显原文（安全红线 2）
        const valueHit = !base && hit(it.value);
        const own = base || valueHit;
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
          if (valueHit) out.matchedValue = true;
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
  }, 'homeItem');
}

module.exports = {
  createStore,
  SPACES: SPACES.slice(),
  VISIBILITY: VISIBILITY.slice(),
  TITLE_PRESETS: TITLE_PRESETS.slice(),
  CATEGORY_PRESETS: CATEGORY_PRESETS.slice(),
  allSpaces, allCategories, addCustomVocab, readVocab,
  suggestTitles, suggestLocations, findSameTitle, guessSpace, guessCategory,
  withUsedSpaces, iconFor, iconView, spaceIconView, suggestDefaultTitles,
  readRecentTags, touchRecentTags, setLastType, orderByRecent,
  _iconRules: ICON_RULES, _iconByCategory: ICON_BY_CATEGORY,
  _iconWhitelist: Object.keys(ICON_WHITELIST), _iconAllowed: EMOJI_ALLOWED.slice(),
  _iconColors: ICON_COLORS, _iconSynonyms: ICON_SYNONYMS, _spaceColorMap: SPACE_COLOR_MAP,
  _seasonWords: SEASON_WORDS,
  _diffSummary: diffSummary, _visibilityLabel: visLabel,
  isInfoCategory, isSensitiveCategory, checkValueRedline, expireLabel, organizableItems,
  getSecretValue, setSecretValue,
  issuerPresets, issuerOptions, touchIssuer, readRecentIssuers, issuerRequired, ISSUER_MAX,
  ACCOUNT_MAX, accountApplicable, accountType, accountTag, maskAccount, accountKey, accountHint,
  recentAccounts, checkAccountRedline,
  _missingHomeCol: missingHomeCol,
  INFO_CATEGORIES, SENSITIVE_CATEGORIES,
  inferProfile, INFO_LEVEL_BASE, INFO_FAMILIES, INFO_PROFILE_HINTS,
  _rowToItem: rowToItem,
  _itemToRow: itemToRow,
  _norm: norm,
};
