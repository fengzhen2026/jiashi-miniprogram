// 家记页面：纯记录物品/信息放在哪里。非待办，无负责人、无截止。
// 交互：搜索（含旧位置）、按空间浏览、录入（默认私密）、批量整理、整批撤销。
const home = require('../../utils/home-store');
const fkeys = require('../../utils/family-keys');
const nameKit = require('../../utils/family-name-kit');
const quota = require('../../utils/quota');
const p2Client = require('../../utils/p2-client');

const VIS_LABEL = { only_me: '🔒 仅自己', core_family: '家人可见', family: '家人可见' };
// 切家说明条：仅「所属家庭 ≥2 且本会话切过家」出现，用户关闭后本机不再打扰
const PRIVATE_NOTICE_DISMISSED_KEY = 'jiashi_private_notice_dismissed_v1';
const SESSION_START_EPOCH = fkeys.currentEpoch();
// 明文查看/复制二次确认的「已确认」标记（本机一次确认后不再打扰）
const REVEAL_ACK_KEY = 'jiashi_jiacang_reveal_ack_v1';
// 人员盘点引导条（专业版文案）：归属筛选选中具体成员时出现，× 关闭后本机不再打扰
const INV_HINT_DISMISSED_KEY = 'jiashi_jiacang_inv_hint_dismissed_v1';

// 归属标注（不参与权限）：空/记录人本人 → 无冗余徽标；'family' → 全家共用；成员 ID → 显示名快照
function isSelfBelong(id, meId) { return !id || id === 'self' || (!!meId && id === meId); }
function belongLabelOf(it, nameMap) {
  const b = it.belongTo || '';
  if (b === 'family') return '全家共用';
  if (isSelfBelong(b, it.ownerId)) return '';
  return (nameMap && nameMap[b]) ? (nameMap[b] + '的') : '已离开成员';
}

// 信息模式默认推荐词（与 home-store 的物品预设词池分离，避免信息模式推「冬季手套」）
// L1-L4 分层：按中国城市家庭覆盖率排序；营业执照按用户决策降 L4（仅企业主画像命中才推）。
// 结构 [{text,level,cat}] —— home-store.suggestDefaultTitles 兼容字符串与对象两种格式。
// cat 为信息词显式分类（均为 home.isInfoCategory 真值）：避免 guessCategory 把「WiFi 密码」漏判为空（secretLocal=false 明文上云）
// 或把「手机号」误判为物品「数码」。WiFi 名称非敏感，归「文件」（不触发 secretLocal 本地保护）。
const INFO_TITLE_PRESETS = [
  // L1 人人有（85%+）
  { text: '身份证号', level: 'L1', cat: '证件' }, { text: 'WiFi 名称', level: 'L1', cat: '文件' },
  { text: 'WiFi 密码', level: 'L1', cat: '账号' }, { text: '社保卡号', level: 'L1', cat: '证件' },
  { text: '医保卡号', level: 'L1', cat: '证件' }, { text: '手机号', level: 'L1', cat: '账号' },
  // L2 多数家庭（50-70%）
  { text: '驾驶证号', level: 'L2', cat: '证件' }, { text: '常用邮箱', level: 'L2', cat: '账号' },
  { text: '宽带账号', level: 'L2', cat: '账号' }, { text: '车牌号', level: 'L2', cat: '证件' },
  { text: '视频会员', level: 'L2', cat: '卡券' }, { text: '超市购物卡', level: 'L2', cat: '卡券' },
  { text: '公交卡', level: 'L2', cat: '卡券' }, { text: '电商会员', level: 'L2', cat: '卡券' },
  // L3 条件持有（20-50%，画像命中加权）
  { text: '房产证', level: 'L3', cat: '证件' }, { text: '护照号', level: 'L3', cat: '证件' },
  { text: '出生证明', level: 'L3', cat: '证件' }, { text: '疫苗本', level: 'L3', cat: '证件' },
  { text: '加油卡', level: 'L3', cat: '卡券' }, { text: 'ETC 卡', level: 'L3', cat: '卡券' },
  { text: '充电卡', level: 'L3', cat: '卡券' }, { text: '健身卡', level: 'L3', cat: '卡券' },
  { text: '体检卡', level: 'L3', cat: '卡券' },
  // L4 小众（<10%，仅企业主/赠送画像命中）
  { text: '营业执照号', level: 'L4', cat: '证件' }, { text: '统一社会信用代码', level: 'L4', cat: '证件' },
  { text: '对公账户', level: 'L4', cat: '账号' }, { text: '礼品卡', level: 'L4', cat: '卡券' },
];
const INFO_CAT_MAP = INFO_TITLE_PRESETS.reduce(function (m, p) { m[p.text] = p.cat; return m; }, {});
function infoCatFor(text) { return INFO_CAT_MAP[home._norm(text)] || ''; }

// ---------- 分类三分组（显式定义，不靠 CATEGORY_PRESETS 数组差集推算） ----------
// 物品专属 10 + 共享 3（证件/文件/票据，跟随当前页签不跳变）+ 信息专属 4 = 全集 17，无重复无遗漏
const CAT_ITEM_ONLY = ['衣物', '药品', '工具', '书籍', '数码', '食品', '清洁', '儿童', '户外', '其他'];
const CAT_SHARED = ['证件', '文件', '票据'];
const CAT_INFO_ONLY = ['账号', '卡券', '合同', '健康'];
// 物品页签固定 chip 基底（13 个，其他放最后；MRU 仅在此基础上重排）
const ITEM_CAT_BASE = ['衣物', '药品', '工具', '书籍', '数码', '食品', '清洁', '儿童', '户外', '证件', '文件', '票据', '其他'];
const CAT_ALL_PRESET = CAT_ITEM_ONLY.concat(CAT_SHARED, CAT_INFO_ONLY);
function isKnownPresetCat(c) { return CAT_ALL_PRESET.indexOf(home._norm(c)) >= 0; }
function isCatAllowedInMode(cat, mode) {
  const c = home._norm(cat);
  if (!c) return true;
  if (mode === 'info') return home.INFO_CATEGORIES.indexOf(c) >= 0;
  // 物品：13 个预设白名单 + 非 17 预设的用户自定义分类；排除纯信息分类（账号/卡券/合同/健康）
  return ITEM_CAT_BASE.indexOf(c) >= 0 || !isKnownPresetCat(c);
}
// 仅拦截「另一模式的明确预设分类」（手输分类造成的跨模板脏组合），自定义分类不拦截
function isWrongModePresetCat(cat, mode) {
  const c = home._norm(cat);
  return mode === 'info' ? CAT_ITEM_ONLY.indexOf(c) >= 0 : CAT_INFO_ONLY.indexOf(c) >= 0;
}
// 密码/口令类标题硬兜底：即使未选分类或未点推荐词，默认也仅本机保存
// 敏感标题硬兜底：密码/口令 + 额度类（额度|信用卡|白条|花呗|余额|信贷）强制仅存本机，除非用户显式勾选共享
function isSecretTitle(t) { return /密码|口令/.test(home._norm(t)) || quota.isQuotaTitle(home._norm(t)); }
// 信息模式专属分类推断：不走物品 CATEGORY_RULES，避免「合同→证件」「票据→文件」「手机号→数码」错配
function guessInfoCategory(title) {
  const t = home._norm(title);
  if (!t) return '';
  const exact = infoCatFor(t);
  if (exact) return exact;
  if (/密码|口令|账号|宽带|邮箱/.test(t)) return '账号';
  if (/合同|协议/.test(t)) return '合同';
  if (/票据|发票|收据|保单/.test(t)) return '票据';
  if (/身份证|护照|社保|医保|驾驶证|行驶证|户口|出生|疫苗|营业执照|信用代码|车牌|证件/.test(t)) return '证件';
  if (/会员|购物卡|公交卡|加油卡|充电卡|健身卡|体检卡|礼品卡|ETC|卡$/.test(t)) return '卡券';
  if (/体检|病历|处方|就诊|健康/.test(t)) return '健康';
  if (/wifi|名称|档案|说明书|文件/i.test(t)) return '文件';
  return '';
}
function guessCategoryForMode(title, mode) {
  return mode === 'info' ? guessInfoCategory(title) : (itemCatFor(title) || home.guessCategory(title));
}

// 内容值占位：按分类给具体示例，帮助用户理解填什么（修复 F）
const VALUE_PLACEHOLDER_BY_CAT = {
  '证件': '如：1101011990XXXX1234',
  '账号': '如：WiFi 密码 / 宽带账号',
  '票据': '如：P2026-889 / 保单号',
  '文件': '如：合同编号 / 档案号',
  '卡券': '如：会员卡号 / 加油卡号 / 余额',
  '合同': '如：合同编号 / 签约方',
  '健康': '如：体检卡号 / 档案号',
};
function valuePlaceholder(category, sensitive) {
  const c = home._norm(category);
  if (c && VALUE_PLACEHOLDER_BY_CAT[c]) return VALUE_PLACEHOLDER_BY_CAT[c];
  return sensitive ? '如：WiFi 密码 / 宽带账号' : '如：保单号 / 车牌号 / 证件号';
}
// 敏感/共享派生唯一计算源：
// 1) 共享开关隐藏（非 info 或非敏感且无本地锁）时 secretShared 强制为 false，杜绝隐藏勾选残留
// 2) 本地私密保护锁 localSecretLock：值在本地保护态（分类敏感/密码标题/编辑本地 secret 值）一旦非空即上锁，
//    改分类或改标题不解锁，且保留共享开关可见；只有用户显式勾选共享或清空内容值才解除
function computeSecretFields(st) {
  const cat = home._norm(st.category);
  const title = home._norm(st.title);
  const hasVal = !!home._norm(st.value);
  const isInfo = st.formMode === 'info';
  const lockActive = !!st.localSecretLock && hasVal;
  const catSens = home.isSensitiveCategory(cat);
  const baseSens = catSens || isSecretTitle(title);
  const switchVisible = isInfo && (baseSens || lockActive);
  const shared = switchVisible && !!st.secretShared;
  const nextLock = isInfo && hasVal && !shared && (baseSens || lockActive);
  return {
    isSensitiveCat: isInfo ? (baseSens || lockActive) : catSens,
    secretShared: shared,
    localSecretLock: nextLock,
    valuePlaceholder: valuePlaceholder(cat, baseSens),
    // 额度快照区块仅信息模式且名称命中额度类关键词时出现
    quotaApplicable: isInfo && quota.isQuotaTitle(title),
  };
}

// 信息模式标题图标：按分类/关键词映射到 💳/🔑/📄，与物品图标口径分离（修复 F 图标项）
function infoTitleIcon(text, category) {
  const t = home._norm(text);
  const c = home._norm(category);
  if (c === '账号' || /密码|账号|wifi|宽带|钥匙|PIN|口令/i.test(t)) return { type: 'emoji', emoji: '🔑' };
  if (c === '证件' || c === '票据' || /证件|身份证|护照|营业执照|驾驶证|行驶证|卡|保单|票据|车牌/i.test(t)) return { type: 'emoji', emoji: '💳' };
  return { type: 'emoji', emoji: '📄' }; // 文件 / 兜底
}

// 「更多」全量词分组（弹层内独立数据，与列表页共用的 defaultSuggests Top5 解耦）
// 物品：显式分组映射，覆盖 TITLE_PRESETS(40) + CHILD_WORDS(4) + 季节补充词「保温杯」共 45 词，保证无遗漏无重复。
const ITEM_MORE_GROUPS = [
  { label: '衣物穿戴', words: ['冬季手套', '手套', '围巾', '帽子', '口罩', '羽绒服', '大衣', '毛衣', '袜子', '鞋子'] },
  { label: '证件卡片', words: ['证件照', '身份证', '户口本', '护照', '医保卡', '社保卡', '驾驶证', '营业执照'] },
  { label: '药品健康', words: ['常用药', '感冒药', '创可贴', '体温计', '血压计', '维生素'] },
  { label: '数码电器', words: ['充电器', '数据线', '充电宝', '耳机', '鼠标', '键盘', 'U盘', '硬盘', '电池', '手电筒'] },
  { label: '工具日用', words: ['工具箱', '螺丝刀', '剪刀', '胶带', '雨伞', '钥匙', '保温杯'] },
  { label: '儿童用品', words: ['玩具', '绘本', '尿不湿', '奶瓶'] },
];
// 信息：按 L1-L4 覆盖率分层（词自带 level 字段，避免误用物品 guessCategory 错分）
const INFO_MORE_LEVELS = [
  { level: 'L1', label: '家家常用' },
  { level: 'L2', label: '多数家庭常用' },
  { level: 'L3', label: '按场景需要' },
  { level: 'L4', label: '小众专用' },
];
const MORE_HINT_TEXT = '快速填入 · 也可直接输入任意名称';

// 物品 45 个预设词的显式分类：全部落在物品模式可见白名单 ITEM_CAT_BASE 内。
// 「证件」属共享分类：实体证件（身份证等 8 词）在物品页签归「证件」且不跳页签；信息页签归「证件」记号码。
const ITEM_WORD_CAT = {
  '冬季手套': '衣物', '手套': '衣物', '围巾': '衣物', '帽子': '衣物', '口罩': '衣物',
  '羽绒服': '衣物', '大衣': '衣物', '毛衣': '衣物', '袜子': '衣物', '鞋子': '衣物',
  '证件照': '证件', '身份证': '证件', '户口本': '证件', '护照': '证件', '医保卡': '证件',
  '社保卡': '证件', '驾驶证': '证件', '营业执照': '证件',
  '常用药': '药品', '感冒药': '药品', '创可贴': '药品', '体温计': '药品', '血压计': '药品', '维生素': '药品',
  '充电器': '数码', '数据线': '数码', '充电宝': '数码', '耳机': '数码', '鼠标': '数码',
  '键盘': '数码', 'U盘': '数码', '硬盘': '数码', '电池': '数码', '手电筒': '工具',
  '工具箱': '工具', '螺丝刀': '工具', '剪刀': '工具', '胶带': '工具', '雨伞': '户外', '钥匙': '工具', '保温杯': '其他',
  '玩具': '儿童', '绘本': '书籍', '尿不湿': '儿童', '奶瓶': '儿童',
};
function itemCatFor(text) { return ITEM_WORD_CAT[home._norm(text)] || ''; }

// 构建「更多」分组：全量词池不套 R1（30 天排除仅作用于 Top5），点词即可填。
function buildMoreGroups(isInfo) {
  if (isInfo) {
    return INFO_MORE_LEVELS.map(function (lv) {
      return {
        label: lv.label,
        items: INFO_TITLE_PRESETS.filter(function (p) { return p.level === lv.level; }).map(function (p) {
          return { text: p.text, cat: p.cat, iconView: infoTitleIcon(p.text, p.cat) };
        }),
      };
    }).filter(function (g) { return g.items.length > 0; });
  }
  return ITEM_MORE_GROUPS.map(function (g) {
    return {
      label: g.label,
      items: g.words.map(function (w) { return { text: w, cat: itemCatFor(w), iconView: home.iconView(w, '') }; }),
    };
  }).filter(function (g) { return g.items.length > 0; });
}

Page({
  data: {
    keyword: '',
    all: [],
    items: [],
    oldRows: [],
    spaces: home.allSpaces(),
    totalCount: 0,
    activeSpace: 'all',
    activeBelong: 'all',
    belongChips: [],
    belongNameMap: {},
    belongConfirmVisible: false,
    belongConfirmTitle: '',
    belongOrphan: false,
    meId: '',
    myName: '',
    loading: false,
    emptyReason: 'none',
    privateNotice: false,
    privateNoticeEligible: false,
    // 人员盘点引导条（P0-③）：选中具体成员（自己或家人）时出现；选「全部人/全家共用」不出现
    invHint: false,
    invHintEligible: true,
    // 跨家搜索作用域：current = 当前家视图（当前家共享 + 本人私密）；all = 全部（本人可见集合）
    scope: 'current',
    multiFamily: false,
    filterDesc: '换个词，或切换空间分类看看。',
    // 跨家共享条目只读详情弹层
    roDetailOpen: false,
    roItem: null,

    // 录入弹层
    editorOpen: false,
    editId: null,
    editBelongTo: '',
    form: { title: '', location: '', space: '其他', category: '', note: '', visibility: 'only_me', belongTo: '', value: '', expireAt: '', issuer: '', account: '', remindBefore: null, remindOff: false },
    issuerOptions: [],
    // 平台账号（可选）：仅信息模式且露出条件满足时出现；手机号展示默认脱敏，点一下显示完整
    accountVisible: false,
    accountTag: '',
    accountHint: '',
    accountRecent: [],
    revealedAccountId: null,
    visibilityOptions: [
      { key: 'only_me', label: '仅自己', desc: '只有你能看到', icon: '🔒️' },
      { key: 'core_family', label: '家人可见', desc: '所有已加入家庭的成员可见', icon: '👥️' },
    ],
    spaceIndex: 8,
    categoryOptions: home.CATEGORY_PRESETS,
    titleSuggestions: [],
    locationSuggestions: [],
    categorySuggestion: '',
    valuePlaceholder: '如：保单号 / 车牌号 / 证件号',
    // 图标 + 智能推荐（纯本地推导，见 home-store iconView/suggestDefaultTitles）
    titleIcon: null,
    titleIconText: '',
    spaceSuggestion: '',
    categoryIconMap: {},
    spaceIconMap: {},
    defaultSuggests: [],
    moreOpen: false,
    moreGroups: [],
    moreHint: MORE_HINT_TEXT,
    modeHintOpen: false,
    localSecretLock: false,
    members: [],
    showRecommend: false,
    // 额度快照（B 类状态数值）：仅信息模式 + 额度类名称出现；值只存本机
    quotaApplicable: false,
    quota: { total: '', remaining: '', thresholdPct: '20' },
    quotaSaved: false,
    quotaReview: false,
    // 变更历史与收口菜单
    activeMenuId: null,
    historyOpen: false,
    historyList: [],
    historyOwnerName: '',
    historyLoading: false,
    showCustomSpace: false,
    customSpaceName: '',
    noteOpen: false,

    // 整理模式
    reorgOpen: false,
    reorgTarget: '储物间',
    reorgList: [],
    reorgSpaceIndex: 7,
    lastBatchId: '',
    undoVisible: false,
  },

  onLoad(options) {
    this.resetForm();
    const qid = options && options.quotaEdit;
    if (qid) this._pendingQuotaEdit = qid;
    // P2 家记分流：服务号家藏草稿经 globalData 通道预填（collect 页 redirectTo 进入）。
    // 预填在 resetForm 之后执行，覆盖默认值；敏感派生统一走 _applySecretPatch。
    if (options && options.fromP2) this._applyP2HomePrefill();
    // 盘点页「去家记 ›」带空间进入：load() 拉到空间列表后自动选中（一次性参数）
    if (options && options.space) {
      try { this._initSpace = decodeURIComponent(options.space); } catch (e) { this._initSpace = options.space; }
    }
    // 到期提醒/到期待办「查看记录」深链：load() 后定位该条（可编辑→修改弹层；仅可查看→只读详情），一次性消费
    if (options && options.focus !== undefined && options.focus !== null && options.focus !== '') {
      try { this._focusId = decodeURIComponent(String(options.focus)); } catch (e) { this._focusId = String(options.focus); }
    }
    // 盘点引导条：× 关闭后本机记住，不再打扰
    try { this.setData({ invHintEligible: !wx.getStorageSync(INV_HINT_DISMISSED_KEY) }); } catch (e) {}
  },

  // P2 家记分流预填：消费一次性通道数据（读后即清），按 homeViewType 设 item/info 模式。
  // 字段映射：title/category/location/expireAt/note → form.*；value 留空由用户补填（敏感内容不跨页传递）。
  _applyP2HomePrefill() {
    const pre = p2Client.consumeHomePrefill();
    if (!pre) return;
    this._p2DraftId = pre.draftId || '';
    this._p2UnionId = pre.unionId || '';
    const wantInfo = pre.homeViewType === 'info';
    const catOpts = wantInfo ? home.INFO_CATEGORIES.slice() : this._catBaseForMode();
    // 服务端推断的分类（证件/物品）不在当前模式白名单时留空，由用户选择
    const cat = pre.category && catOpts.indexOf(pre.category) >= 0 ? pre.category : '';
    this._applySecretPatch({
      formMode: wantInfo ? 'info' : 'item',
      editorOpen: true,
      localSecretLock: false,
      form: {
        title: pre.title || '',
        location: pre.location || '',
        space: '其他',
        category: cat,
        note: pre.note || '',
        visibility: 'only_me',
        belongTo: '',
        value: '',
        expireAt: pre.expireAt || '',
        issuer: ''
      },
      categoryOptions: catOpts,
      categoryIconMap: this._catIconMap(catOpts),
      noteOpen: String(pre.note || '').length > 12
    });
    this._refreshByMode();
    wx.showToast({ title: wantInfo ? '已带入服务号信息草稿' : '已带入服务号家记草稿', icon: 'none', duration: 1500 });
  },
  dismissPrivateNotice() {
    try { wx.setStorageSync(PRIVATE_NOTICE_DISMISSED_KEY, true); } catch (e) {}
    this.setData({ privateNotice: false, privateNoticeEligible: false });
  },
  onShow() {
    const recent = home.readRecentTags();
    const catOpts = home.orderByRecent(this._catBaseForMode(), recent.categories);
    const spOpts1 = home.orderByRecent(home.allSpaces(), recent.spaces);
    this.setData({
      spaces: spOpts1,
      categoryOptions: catOpts,
      categoryIconMap: this._catIconMap(catOpts),
      spaceIconMap: this._spaceIconMap(spOpts1),
    });
    this.load();
  },

  load() {
    const self = this;
    const ctx = fkeys.readCtx() || {};
    const epoch = fkeys.currentEpoch();
    this._epoch = epoch;
    this._allPool = null;
    this._scopeReq = (this._scopeReq || 0) + 1;
    const multiFamily = fkeys.readList().length >= 2;
    let dismissed = false;
    try { dismissed = !!wx.getStorageSync(PRIVATE_NOTICE_DISMISSED_KEY); } catch (e) {}
    // 说明条只在本会话切过家且 ≥2 家时给一次；与「当前家」视图对齐（切到「全部」时隐藏）
    const privateNoticeEligible = multiFamily && epoch > SESSION_START_EPOCH && !dismissed;
    this.setData({
      loading: true, multiFamily: multiFamily, scope: 'current',
      privateNoticeEligible: privateNoticeEligible, privateNotice: privateNoticeEligible,
      roDetailOpen: false, roItem: null, activeMenuId: null,
    });
    home.createStore().list({ familyId: ctx.familyId }).then(function (res) {
      if (self._epoch !== epoch) return;
      if (res.error) {
        self.setData({ loading: false, all: [], items: [], emptyReason: 'error', showRecommend: false });
        wx.showToast({ title: res.error.message || '加载失败', icon: 'none' });
        return null;
      }
      const items = res.data || [];
      self._currentItems = items;
      const recent = home.readRecentTags();
      // 筛选 tab 与录入 chip 共用 spaces：词表 ∪ 条目实际空间，避免词表淘汰/换设备后 tab 缺项；最近使用置前。
      const spOpts2 = home.orderByRecent(home.withUsedSpaces(home.allSpaces(), items), recent.spaces);
      self.setData({
        all: items, loading: false, totalCount: items.length,
        spaces: spOpts2,
        categoryOptions: home.orderByRecent(self._catBaseForMode(), recent.categories),
        categoryIconMap: self._catIconMap(self._catBaseForMode()),
        spaceIconMap: self._spaceIconMap(spOpts2),
      });
      // 深链定位（focus）优先于一切筛选：清空空间/归属/搜索并回当前家作用域，保证目标条可见
      if (self._focusId) {
        self._initSpace = null;
        self.setData({ activeSpace: 'all', activeBelong: 'all', keyword: '', scope: 'current' });
      }
      // 盘点页「去家记 ›」带来的空间参数：空间存在于词表/条目时自动选中（一次性消费）
      if (self._initSpace) {
        const sp = self._initSpace;
        self._initSpace = null;
        if (spOpts2.indexOf(sp) >= 0 && self.data.activeSpace === 'all') self.setData({ activeSpace: sp });
      }
      self.applyView();
      self._consumeFocus();
      self.refreshSuggests();
      self.loadMembersBestEffort();
      if (self._pendingQuotaEdit) {
        const pid = self._pendingQuotaEdit;
        self._pendingQuotaEdit = null;
        self.openEdit({ currentTarget: { dataset: { id: pid } } });
      }
      return home.createStore().listOld();
    }).then(function (oldRes) {
      if (self._epoch !== epoch || !oldRes) return;
      if (!oldRes.error) self.setData({ oldRows: oldRes.data || [] });
      self.applyView();
    });
  },

  switchScope(e) {
    const scope = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.scope;
    if (scope !== 'current' && scope !== 'all') return;
    if (scope === 'all' && !this.data.multiFamily) return;
    if (scope === this.data.scope) return;
    this.applyScope(scope);
  },

  // 数据源切换：当前家用已有当前家视图；全部首次按需拉一次 RLS 全量可见集并缓存，来回切换零重复请求。
  // 权限边界完全由 RLS 承担，客户端过滤只做展示分组。
  applyScope(scope) {
    const self = this;
    if (scope === 'current') {
      this._scopeReq = (this._scopeReq || 0) + 1;
      this._applyScopedItems(this._currentItems || [], 'current');
      return;
    }
    if (this._allPool) {
      this._scopeReq = (this._scopeReq || 0) + 1;
      this._applyScopedItems(this._allPool, 'all');
      return;
    }
    const reqId = (this._scopeReq || 0) + 1;
    this._scopeReq = reqId;
    const epoch = this._epoch;
    this.setData({ loading: true });
    home.createStore().list().then(function (res) {
      if (self._epoch !== epoch || self._scopeReq !== reqId) return;
      if (res && res.error) {
        self.setData({ loading: false });
        wx.showToast({ title: (res.error && res.error.message) || '加载失败', icon: 'none' });
        return;
      }
      self._allPool = (res && res.data) || [];
      self._applyScopedItems(self._allPool, 'all');
    }).catch(function () {
      if (self._epoch !== epoch || self._scopeReq !== reqId) return;
      self.setData({ loading: false });
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    });
  },

  _applyScopedItems(items, scope) {
    const list = items || [];
    const recent = home.readRecentTags();
    const spOpts = home.orderByRecent(home.withUsedSpaces(home.allSpaces(), list), recent.spaces);
    this.setData({
      all: list, scope: scope, totalCount: list.length, spaces: spOpts,
      privateNotice: !!(this.data.privateNoticeEligible && scope === 'current'),
      activeMenuId: null, roDetailOpen: false, roItem: null, revealedAccountId: null, loading: false,
    });
    this.applyView();
    this.refreshSuggests();
  },

  // 视图 = 作用域（当前家 / 全部）+ 空间筛选 + 归属筛选 + 关键词搜索（纯客户端，私密不落本地）
  applyView() {
    const self = this;
    const store = home.createStore();
    const curFid = (fkeys.readCtx() || {}).familyId;
    const famNameMap = {};
    const famIconMap = {};
    fkeys.readList().forEach(function (f) {
      if (f && f.familyId != null) {
        famNameMap[String(f.familyId)] = f.familyName || '';
        famIconMap[String(f.familyId)] = nameKit.iconOrDefault(f.familyIcon);
      }
    });
    let list = self.data.all;
    if (self.data.activeSpace !== 'all') {
      const active = self.data.activeSpace;
      list = list.filter(function (it) {
        return it.space === active || (active !== '其他' && it.space.indexOf(active) === 0);
      });
    }
    const activeBelong = self.data.activeBelong;
    if (activeBelong && activeBelong !== 'all') {
      list = list.filter(function (it) {
        const b = it.belongTo || '';
        if (activeBelong === 'self') return isSelfBelong(b, it.ownerId || self.data.meId);
        if (activeBelong === 'family') return b === 'family';
        return b === activeBelong;
      });
    }
    const searched = store.search(self.data.keyword, list, self.data.oldRows).data || [];
    const decorated = searched.map(function (it) {
      const out = Object.assign({}, it);
      const cross = !!(it.familyId && curFid != null && String(curFid) !== '' && String(it.familyId) !== String(curFid));
      out.crossFamily = cross;
      out.sourceName = cross ? (famNameMap[String(it.familyId)] || '所属家庭') : '';
      out.sourceIcon = cross ? (famIconMap[String(it.familyId)] || '') : '';
      // 来源标签只贴他家共享行；本人私密行 family_id 恒为 null，不会带 sourceLabel → 与「🔒 仅自己」天然互斥
      out.sourceLabel = cross ? ('来源：' + out.sourceName) : '';
      // 他家归属成员 ID 不在本家 nameMap 里时省略归属徽标，不误判为「已离开成员」
      if (cross) {
        const b = it.belongTo || '';
        out.belongLabel = b === 'family' ? '全家共用' : ((b && self.data.belongNameMap[b]) ? (self.data.belongNameMap[b] + '的') : '');
      } else {
        out.belongLabel = belongLabelOf(it, self.data.belongNameMap);
      }
      out.visibilityLabel = VIS_LABEL[it.visibility] || '仅自己';
      out.private = it.visibility === 'only_me';
      out.iconView = home.iconView(it.title, it.category);
      out.spaceIconView = home.spaceIconView(it.space);
      out.isInfo = it.type === 'info';
      if (out.isInfo) {
        const cloudVal = it.value || '';
        const localVal = cloudVal || home.getSecretValue(it.id);
        out.valueMissing = !localVal;
        // 值去向徽标（信任感）：云端值为空而本机有密文 → 仅本机；敏感记录云端有值 → 已共享
        out.secretLocalOnly = !cloudVal && !!localVal;
        out.secretSharedCloud = !!cloudVal && (home.isSensitiveCategory(it.category) || isSecretTitle(it.title));
        out.valueShown = self.data.revealedId === it.id;
        out.displayValue = out.valueShown ? localVal : (out.valueMissing ? '值仅存于原设备' : '••••••');
        // 平台账号：详情（卡片）默认手机号脱敏，点「显示」才展开完整值；不参与搜索、不进回收站列表
        out.account = it.account || '';
        out.accountShown = !!out.account && self.data.revealedAccountId === it.id;
        out.accountDisplay = out.account ? (out.accountShown ? out.account : home.maskAccount(out.account)) : '';
        out.expire = home.expireLabel(it.expireAt);
        out.issuerMissing = !it.issuer && home.issuerRequired(it.category, it.title);
        out.matchedValueText = it.matchedValue ? '内容命中' : '';
      }
      out.matchedOldText = it.matchedOld ? ('记忆中的位置：' + it.matchedOld + ' · 已移动') : '';
      out.stale = it.verifiedAt ? self.isStale(it.verifiedAt) : false;
      // 他家记录即使本人是创建者，也在当前家上下文强制只读，防归属 chips/写入落点串家
      out.canEdit = it.canEdit === true && !cross;
      out.updatedMeta = self.formatMeta(it);
      return out;
    });
    // 列表页推荐行（R3）：全部 tab · 当前家作用域 · 无搜索词 · 列表非空 · 非弹层/加载态
    const showRec = !self.data.loading && self.data.scope !== 'all' && self.data.activeSpace === 'all' && !self.data.keyword
      && decorated.length > 0 && !self.data.editorOpen && !self.data.reorgOpen && !self.data.historyOpen;
    const filterDesc = self.data.scope === 'all'
      ? '没有命中，换个关键词试试。'
      : (self.data.multiFamily ? '换个词、切换空间，或点搜索栏右侧「全部」跨家查找。' : '换个词，或切换空间分类看看。');
    // 人员盘点引导条：仅当选中具体成员（自己或某家人）且未被永久关闭时出现
    const invHint = self.data.invHintEligible && !self.data.loading
      && self.data.activeBelong !== 'all' && self.data.activeBelong !== 'family';
    self.setData({ items: decorated, filterDesc: filterDesc, emptyReason: decorated.length ? 'none' : (self.data.all.length ? 'filter' : 'empty'), showRecommend: showRec, invHint: invHint });
  },

  // 引导条 ×：本机记住，不再打扰
  dismissInvHint() {
    try { wx.setStorageSync(INV_HINT_DISMISSED_KEY, String(Date.now())); } catch (e) {}
    this.setData({ invHint: false, invHintEligible: false });
  },

  // 引导条点击：直达该成员的盘点页（self → meId；成员 id 原样透传）
  goInventoryFromHint() {
    const id = this.data.activeBelong === 'self' ? (this.data.meId || '') : this.data.activeBelong;
    if (!id) return;
    wx.navigateTo({ url: '/pages/inventory/inventory?memberId=' + encodeURIComponent(id) });
  },

  // 智能推荐数据：标题为空时的 chip 内容（列表行与录入弹层共用同一打分结果）
  // 信息模式只推信息词池，物品模式用原物品词池（修复缺陷 I）
  refreshSuggests() {
    const isInfo = this.data.formMode === 'info';
    const preset = isInfo ? INFO_TITLE_PRESETS : null;
    const typeFilter = isInfo ? 'info' : null;
    const rows = home.suggestDefaultTitles(this.data.all, {
      members: this.data.members, presetTitles: preset, typeFilter: typeFilter,
      profileItems: this.data.all, // 画像反推取全量家记（含物品），不只信息类
    }).map(function (s) {
      s.iconView = isInfo ? infoTitleIcon(s.text) : home.iconView(s.text);
      return s;
    });
    this.setData({ defaultSuggests: rows });
  },

  // 分类写入的唯一入口：同步敏感标记 + 模式驱动 + 冲突确认原子性（修复 A/B/C）
  applyCategory(c, opts) {
    const self = this;
    const o = opts || {};
    const cur = home._norm(this.data.form.category);
    const next = home._norm(c);

    // toggle off：点已选 chip 取消分类；密码类标题仍保留共享开关入口（默认仅本机保护）
    if (next && cur === next && !o.force) {
      this._applySecretPatch({ 'form.category': '', categorySuggestion: '' });
      return;
    }

    const sensitive = !!next && home.isSensitiveCategory(next);
    const oldMode = this.data.formMode;
    const patch = {
      'form.category': next,
      categorySuggestion: '',
    };

    // 三分组裁决：物品专属→item；共享(证件/文件/票据)→跟随当前页签；信息专属(账号/卡券/合同/健康)→info；自定义→不动
    let want = oldMode;
    if (next) {
      if (CAT_ITEM_ONLY.indexOf(next) >= 0) want = 'item';
      else if (CAT_SHARED.indexOf(next) >= 0) want = oldMode;
      else if (CAT_INFO_ONLY.indexOf(next) >= 0) want = 'info';
    }
    patch.isSensitiveCat = (want === 'info') && (sensitive || isSecretTitle(this.data.form.title));
    if (want !== this.data.formMode) {
      if (want === 'item' && this.data.form.value) {
        wx.showModal({
          title: '切换为物品模式？',
          content: '将清空已填写的内容值',
          success: function (r) {
            if (!r.confirm) return; // 取消：分类也不改，保持原子性
            self._applySecretPatch(Object.assign({}, patch, {
              formMode: 'item', 'form.value': '', secretShared: false,
            }));
            self._afterModeChange('item');
          },
        });
        return;
      }
      patch.formMode = want;
      if (want === 'item') patch.secretShared = false;
    }
    this._applySecretPatch(patch);
    if (want !== oldMode) this._afterModeChange(want);
  },

  // 统一写入入口：合并 patch 后用 computeSecretFields 重算派生字段，保证所有入口口径一致
  _applySecretPatch(patch) {
    const p = Object.assign({}, patch || {});
    const effMode = p.formMode || this.data.formMode;
    const mergedForm = Object.assign({}, this.data.form || {}, p.form || {});
    ['category', 'title', 'value', 'issuer', 'account'].forEach(function (k) {
      if (p['form.' + k] !== undefined) mergedForm[k] = p['form.' + k];
    });
    // 平台账号：露出条件不满足（物品模式 / 非卡券且非平台账号）时字段收起且残留清空，不落库
    const accVisible = effMode === 'info' && home.accountApplicable({
      type: 'info', category: mergedForm.category, title: mergedForm.title, issuer: mergedForm.issuer,
    });
    const nextAccount = accVisible ? home._norm(mergedForm.account).slice(0, home.ACCOUNT_MAX) : '';
    if (p.form) p.form = Object.assign({}, p.form, { account: nextAccount });
    p['form.account'] = nextAccount;
    p.accountVisible = accVisible;
    p.accountTag = nextAccount ? home.accountTag(nextAccount) : '';
    p.accountHint = accVisible ? home.accountHint(mergedForm.issuer) : '';
    const st = computeSecretFields({
      formMode: effMode,
      category: mergedForm.category,
      title: mergedForm.title,
      value: mergedForm.value,
      secretShared: p.secretShared !== undefined ? p.secretShared : this.data.secretShared,
      localSecretLock: p.localSecretLock !== undefined ? p.localSecretLock : this.data.localSecretLock,
    });
    Object.assign(p, st);
    // 平台 chips 随标题/分类变化（常用预置 + 最近用过），选择不打断
    p.issuerOptions = home.issuerOptions(mergedForm.title, mergedForm.category);
    // 软必填提示：卡券 / 合同 / 会员等未填平台时给一行浅色提醒（不拦截保存）
    p.issuerHint = effMode === 'info' && home.issuerRequired(mergedForm.category, mergedForm.title) && !home._norm(mergedForm.issuer);
    this.setData(p);
  },

  // 「最近用过」账号 chips：当前模式下自己填过的记录，按更新时间倒序去重最多 3 个（界面脱敏、点击回填完整值）
  _accountRecent() {
    return home.recentAccounts(this.data.all, this.data.meId, 3);
  },

  // 家庭成员查询（R4 best-effort + 归属选项）：页面生命周期内最多 1 次，失败/无家庭降级为基础归属选项
  loadMembersBestEffort() {
    if (this._membersQueried) return;
    this._membersQueried = true;
    const self = this;
    const fallback = function () {
      if (self.data.belongChips.length > 0) return;
      self.setData({
        members: [], belongNameMap: {}, meId: '', myName: '',
        belongChips: [
          { id: 'self', value: '', label: '自己' },
          { id: 'family', value: 'family', label: '全家共用' },
        ],
      });
      self.applyView();
      self.refreshSuggests();
    };
    try {
      require('../../utils/cloud-store').listMembers().then(function (list) {
        const members = (Array.isArray(list) ? list : []).map(function (m) {
          return { id: m && m.id, name: m && m.name, role: m && m.role, isMe: !!(m && m.isMe), isVirtual: !!(m && m.isVirtual) };
        });
        if (!members.length) return fallback();
        const nameMap = {};
        members.forEach(function (m) { if (m.id) nameMap[m.id] = m.isVirtual ? m.name + '（待加入）' : m.name; });
        const me = members.filter(function (m) { return m.isMe; })[0];
        const kids = members.filter(function (m) { return !m.isMe && m.role === '孩子'; });
        const others = members.filter(function (m) { return !m.isMe && m.role !== '孩子'; });
        const belongChips = [{ id: 'self', value: me ? me.id : '', label: '自己' }]
          .concat(kids.map(function (m) { return { id: m.id, value: m.id, label: m.isVirtual ? m.name + '（待加入）' : m.name }; }))
          .concat(others.map(function (m) { return { id: m.id, value: m.id, label: m.isVirtual ? m.name + '（待加入）' : m.name }; }))
          .concat([{ id: 'family', value: 'family', label: '全家共用' }]);
        self.setData({
          members: members.map(function (m) { return { name: m.name, role: m.role }; }),
          belongNameMap: nameMap,
          belongChips: belongChips,
          meId: me ? me.id : '',
          myName: me ? me.name : '',
        });
        self.applyView();
        self.refreshSuggests();
      }, fallback).catch(fallback);
    } catch (e) { fallback(); }
  },

  // 卡片底部元信息：创建/最后修改人 + 时间（存量数据回退创建人）
  formatMeta(it) {
    const who = it.updatedByName || it.ownerName || '';
    const when = it.updatedAt || it.createdAt || '';
    const d = this.fmtDate(when);
    if (!who && !d) return '';
    return (d ? d + ' · ' : '') + (who ? '由 ' + who + ' 更新' : '已更新');
  },
  fmtDate(iso) {
    const t = Date.parse(iso);
    if (!t || isNaN(t)) return '';
    const d = new Date(t);
    const p = (n) => n < 10 ? '0' + n : '' + n;
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  },

  // 「⋯」收口菜单：默认不显示修改/删除，点开才出现
  toggleMenu(e) {
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ activeMenuId: this.data.activeMenuId === id ? null : id });
  },
  closeMenu() { this.setData({ activeMenuId: null }); },

  openEditFromMenu(e) {
    this.setData({ activeMenuId: null });
    this.openEdit(e);
  },
  removeFromMenu(e) {
    this.setData({ activeMenuId: null });
    this.removeItem(e);
  },

  // 变更历史弹层（只读）
  openHistory(e) {
    const id = Number(e.currentTarget.dataset.id);
    const item = (this.data.all || []).find(function (x) { return Number(x.id) === id; }) || {};
    this.setData({
      activeMenuId: null, historyOpen: true, historyLoading: true,
      historyList: [], historyOwnerName: item.ownerName || '',
    });
    const self = this;
    home.createStore().listHistory(id).then(function (res) {
      const list = (res && res.data) || [];
      const rows = list.map(function (h) {
        return {
          id: h.id,
          kind: h.kind,
          label: h.kind === 'create' ? '创建' : (h.kind === 'move' ? '整理' : '修改'),
          text: h.text || '',
          actor: h.actorName || self.data.historyOwnerName || '',
          time: self.fmtDate(h.createdAt),
        };
      });
      self.setData({
        historyList: rows, historyLoading: false,
        historyWarning: res && res.warning ? res.warning : '',
      });
    });
  },
  closeHistory() { this.setData({ historyOpen: false }); },

  isStale(iso) {
    const t = Date.parse(iso);
    if (!t || isNaN(t)) return false;
    return Date.now() - t > 90 * 24 * 60 * 60 * 1000;
  },

  onKeyword(e) {
    this.setData({ keyword: e.detail.value }, () => this.applyView());
  },

  clearKeyword() {
    this.setData({ keyword: '' }, () => this.applyView());
  },

  switchSpace(e) {
    this.setData({ activeSpace: e.currentTarget.dataset.space }, () => this.applyView());
  },

  // ---------- 录入 / 编辑 ----------
  // chip 图标映射：分类走 iconView（emoji/首字色块），空间走 spaceIconView；三处口径统一
  _catIconMap(list) {
    const map = {};
    (list || []).forEach(function (c) { map[c] = home.iconView('', c); });
    return map;
  },
  _spaceIconMap(list) {
    const map = {};
    (list || []).forEach(function (s) { map[s] = home.spaceIconView(s); });
    return map;
  },

  resetForm() {
    this._belongTouched = false;
    this._remindTouched = false;
    const recent = home.readRecentTags();
    const spaces = home.orderByRecent(home.allSpaces(), recent.spaces);
    let si = spaces.indexOf('其他');
    const catOpts = home.orderByRecent(home.allCategories(), recent.categories);
    this._applySecretPatch({
      form: { title: '', location: '', space: '其他', category: '', note: '', visibility: 'only_me', belongTo: '', value: '', expireAt: '', issuer: '', account: '', remindBefore: null, remindOff: false },
      accountRecent: this._accountRecent(),
      revealedAccountId: null,
      editBelongTo: '',
      belongConfirmVisible: false,
      belongConfirmTitle: '',
      belongOrphan: false,
      localSecretLock: false,
      formMode: recent.lastType === 'info' ? 'info' : 'item',
      secretShared: false, revealedId: null, isSensitiveCat: false,
      spaces: spaces,
      categoryOptions: catOpts,
      categoryIconMap: this._catIconMap(catOpts),
      spaceIconMap: this._spaceIconMap(spaces),
      spaceIndex: si >= 0 ? si : spaces.length - 1,
      editId: null,
      titleIcon: null, titleIconText: '',
      spaceSuggestion: '',
      titleSuggestions: [], locationSuggestions: [], categorySuggestion: '',
      valuePlaceholder: '如：保单号 / 车牌号 / 证件号',
      showCustomSpace: false, customSpaceName: '', noteOpen: false,
      moreOpen: false, moreGroups: [], modeHintOpen: false,
      quota: { total: '', remaining: '', thresholdPct: '20' },
      quotaSaved: false, quotaReview: false,
    });
    this._refreshByMode(); // 按 lastType 收敛分类白名单 + 推荐词池（修复 G/I）
  },

  openEditor() { this.resetForm(); this.setData({ editorOpen: true }); },

  openEdit(e) {
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.all.find(function (x) { return x.id === id || String(x.id) === String(id); });
    if (!it) return;
    if (this.isCrossFamilyItem(it)) {
      wx.showToast({ title: '其他家庭记录请先切到该家庭再处理', icon: 'none' });
      return;
    }
    clearTimeout(this._suggestTimer);
    const si = this.data.spaces.indexOf(it.space);
    const localSecretVal = it.type === 'info' ? home.getSecretValue(it.id) : '';
    const fromLocalOnly = it.type === 'info' && !it.value && !!localSecretVal;
    const q = quota.get(it.id);
    this._remindTouched = false; // 编辑打开重置：没动提醒行就不提交提醒参数（防覆盖到期提醒页的设置）
    this._applySecretPatch({
      editorOpen: true,
      editId: it.id,
      editBelongTo: it.belongTo || '',
      belongConfirmVisible: false,
      belongConfirmTitle: '',
      belongOrphan: !!(it.belongTo && it.belongTo !== 'family' && it.belongTo !== (it.ownerId || '') && !this.data.belongNameMap[it.belongTo]),
      titleIcon: it.type === 'info' ? infoTitleIcon(it.title, it.category) : home.iconView(it.title, it.category),
      form: {
        title: it.title, location: it.location, space: it.space || '其他',
        category: it.category || '', note: it.note || '',
        visibility: it.visibility === 'family' ? 'core_family' : it.visibility,
        belongTo: it.belongTo || '',
        value: it.type === 'info' ? (it.value || localSecretVal || '') : '',
        expireAt: it.expireAt || '',
        issuer: it.type === 'info' ? (it.issuer || '') : '',
        // 编辑态回显完整账号（仅本人可进编辑）；展示层才脱敏
        account: it.type === 'info' ? (it.account || '') : '',
        // 提醒回显三态：null=不提醒 / remindOff=已关闭（到期提醒页设的）/ 数字=提前N天
        remindBefore: (it.remindBefore === null || it.remindBefore === undefined) ? null : Number(it.remindBefore),
        remindOff: !!it.remindOff,
      },
      accountRecent: this._accountRecent(),
      formMode: it.type === 'info' ? 'info' : 'item',
      localSecretLock: fromLocalOnly,
      secretShared: !!(it.type === 'info' && it.value),
      revealedId: null,
      spaceIndex: si >= 0 ? si : 8,
      spaceSuggestion: '', categorySuggestion: '',
      titleSuggestions: [], locationSuggestions: [], moreOpen: false,
      quota: q ? {
        total: String(q.total), remaining: String(q.remaining),
        thresholdPct: String(q.thresholdPct),
      } : { total: '', remaining: '', thresholdPct: '20' },
      quotaSaved: !!q,
      quotaReview: !!(q && q.reviewDays > 0),
    });
    this._refreshByMode(); // 编辑时分类白名单按记录类型收敛（修复 G）
  },

  closeEditor() {
    clearTimeout(this._suggestTimer);
    this.setData({ editorOpen: false, titleSuggestions: [], locationSuggestions: [], categorySuggestion: '', spaceSuggestion: '', moreOpen: false, modeHintOpen: false });
  },
  noop() {},
  toggleModeHint() { this.setData({ modeHintOpen: !this.data.modeHintOpen }); },

  onField(e) {
    const key = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const patch = {};
    patch['form.' + key] = value;
    if (key === 'category') {
      // 手输分类：逐字输入不驱动模式跳变；敏感标记/开关可见性/占位/共享不变量由统一派生处理
      patch.categorySuggestion = '';
    }
    if (key === 'title') {
      patch.moreOpen = false; // 输入即收起「更多」，清空恢复 Top5 时不自动弹回
      if (!home._norm(value)) {
        // 标题清空时同步清空分类及推荐，避免残留上次分类与高亮（位置、空间不动）
        patch['form.category'] = '';
        patch.categorySuggestion = '';
      }
    }
    this._applySecretPatch(patch);
    if (key !== 'title' && key !== 'location') return;

    const self = this;
    clearTimeout(this._suggestTimer);
    this._suggestTimer = setTimeout(function () {
      if (key === 'title') {
        // 过期回调拦截：标题已变（或被切模式/重新打开覆盖）时直接丢弃，防止旧值复活 categorySuggestion
        if (self.data.form.title !== value) return;
        const infoMode = self.data.formMode === 'info';
        // 联想按模式隔离：历史只取同类型；非历史预设词物品用 TITLE_PRESETS、信息用 INFO_TITLE_PRESETS
        let list;
        if (infoMode) {
          const q = home._norm(value).toLowerCase();
          const hist = home.suggestTitles(value, self.data.all.filter(function (it) { return it.type === 'info'; }), 5)
            .filter(function (s) { return s.source === 'history'; });
          const presets = [];
          INFO_TITLE_PRESETS.forEach(function (p) {
            if (hist.length + presets.length >= 5) return;
            const k = p.text.toLowerCase();
            if (k.indexOf(q) < 0 || hist.some(function (h) { return h.text === p.text; })) return;
            presets.push({ text: p.text, source: 'preset', itemId: null, item: null });
          });
          list = hist.concat(presets).slice(0, 5);
        } else {
          list = home.suggestTitles(value, self.data.all.filter(function (it) { return it.type !== 'info'; }), 5);
        }
        self._applySecretPatch({
          titleIcon: infoMode ? infoTitleIcon(value, self.data.form.category) : home.iconView(value, ''),
          titleSuggestions: list.map(function (s) {
            s.iconView = infoMode ? infoTitleIcon(s.text) : home.iconView(s.text);
            return s;
          }),
          locationSuggestions: [],
          categorySuggestion: guessCategoryForMode(value, infoMode ? 'info' : 'item'),
        });
        // 标题清空后恢复推荐 chips（点过 chip 后 defaultSuggests 已被清空）
        if (!home._norm(value)) self.refreshSuggests();
      } else {
        const next = {
          locationSuggestions: home.suggestLocations(value, self.data.all, 5),
          titleSuggestions: [],
        };
        if (!self.data.form.space || self.data.form.space === '其他') {
          next.spaceSuggestion = self._pickSpaceGuess(home.guessSpace(value, self.data.spaces));
        }
        self.setData(next);
      }
    }, 150);
  },

  pickDefaultSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.defaultSuggests[idx];
    if (!s) return;
    // 列表页推荐行入口：自动打开录入弹层再预填（弹层内入口则弹层已开）
    if (!this.data.editorOpen) this.openEditor();
    this._applySuggestTitle(s);
  },

  // 「更多」展开/收起：只写弹层独立 moreGroups，不改 defaultSuggests（避免污染列表页推荐行）
  toggleMoreSuggests() {
    if (this.data.moreOpen) {
      this.setData({ moreOpen: false });
      return;
    }
    this.setData({
      moreOpen: true,
      moreGroups: buildMoreGroups(this.data.formMode === 'info'),
    });
  },

  pickMoreSuggestion(e) {
    const gi = Number(e.currentTarget.dataset.g);
    const ii = Number(e.currentTarget.dataset.i);
    const g = this.data.moreGroups[gi];
    const s = g && g.items ? g.items[ii] : null;
    if (!s) return;
    if (!this.data.editorOpen) this.openEditor();
    this._applySuggestTitle(s);
  },

  _applySuggestTitle(s) {
    const mode = this.data.formMode;
    const isInfo = mode === 'info';
    const cat = isInfo ? (s.cat || infoCatFor(s.text)) : (s.cat || itemCatFor(s.text));
    const catOk = !!cat && isCatAllowedInMode(cat, mode);
    this._applySecretPatch({
      'form.title': s.text,
      // 信息模式强制用信息图标，避免列表页(item模式)生成的 chip 图标带进信息弹层
      titleIcon: isInfo ? infoTitleIcon(s.text, cat) : (s.iconView || home.iconView(s.text, '')),
      defaultSuggests: [],
      moreOpen: false,
      categorySuggestion: catOk ? '' : guessCategoryForMode(s.text, mode),
      spaceSuggestion: this._pickSpaceGuess(home.guessSpace(s.text, this.data.spaces)),
    });
    // 预设词命中显式 cat：直接走唯一分类入口 applyCategory（共享分类跟随当前页签，绝不跨模式跳变）
    if (catOk) this.applyCategory(cat, { force: true });
  },

  pickTitleSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.titleSuggestions[idx];
    if (!s) return;
    const mode = this.data.formMode;
    const isInfo = mode === 'info';
    const patch = {
      'form.title': s.text, titleSuggestions: [], locationSuggestions: [],
      titleIcon: isInfo ? infoTitleIcon(s.text) : (s.iconView || home.iconView(s.text)),
    };
    const itemIsInfo = s.item && s.item.type === 'info';
    if (s.source === 'history' && s.item && itemIsInfo === isInfo) {
      // 仅同类型历史联想才预填位置与分类，杜绝跨模式串位置/串模板
      patch['form.location'] = s.item.location || '';
      const sameCat = s.item.category || '';
      if (sameCat) patch.categorySuggestion = '';
      this._applySecretPatch(patch);
      if (sameCat && isCatAllowedInMode(sameCat, mode)) {
        this.applyCategory(sameCat, { force: true });
      } else if (sameCat && !isWrongModePresetCat(sameCat, mode)) {
        this._applySecretPatch({ 'form.category': sameCat, categorySuggestion: '' });
      } else {
        // 历史无分类：保留当前已选分类不误抹，仅刷新为新标题对应的推荐提示（无则清掉旧推荐）
        this._applySecretPatch({ categorySuggestion: guessCategoryForMode(s.text, mode) });
      }
      this.setData({ spaceSuggestion: this._pickSpaceGuess(s.item.space) });
      return;
    } else {
      patch.spaceSuggestion = this._pickSpaceGuess(home.guessSpace(s.text, this.data.spaces));
    }
    const presetCat = isInfo ? infoCatFor(s.text) : itemCatFor(s.text);
    patch.categorySuggestion = presetCat ? '' : guessCategoryForMode(s.text, mode);
    this._applySecretPatch(patch);
    if (presetCat) this.applyCategory(presetCat, { force: true });
  },

  pickLocationSuggestion(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const s = this.data.locationSuggestions[idx];
    if (!s) return;
    const patch = { 'form.location': s.text, locationSuggestions: [], titleSuggestions: [] };
    patch.spaceSuggestion = this._pickSpaceGuess(s.space);
    this.setData(patch);
  },

  // 空间推荐只提示不预填（B 增强版）：来源记录的空间与关键词猜测一律走显式「点此采用」，
  // 避免静默改空间导致「以为选了 A 实际存了 B」并连带污染 MRU。
  _pickSpaceGuess(raw) {
    const s = home._norm(raw);
    if (!s || s === this.data.form.space) return '';
    return this.data.spaces.indexOf(s) >= 0 ? s : '';
  },

  applySpaceSuggestion() {
    const s = this.data.spaceSuggestion;
    if (!s) return;
    const si = this.data.spaces.indexOf(s);
    if (si < 0) return;
    this.setData({ 'form.space': s, spaceIndex: si, spaceSuggestion: '' });
  },

  applyCategorySuggestion() {
    const c = this.data.categorySuggestion;
    if (!c) return;
    this.applyCategory(c, { force: true }); // 走统一入口：敏感标记 + 模式驱动（修复 A/B）
  },

  onCategoryTap(e) {
    this.applyCategory(e.currentTarget.dataset.cat); // 收口到统一入口（修复 B/C）
  },

  // §4.3 模式切换字段冲突：信息→物品时内容值须确认清空
  // 修复 C：确认后同步清除信息类分类，避免下次点该分类 chip 又把模式切回信息（震荡）
  _confirmDropValue() {
    const self = this;
    wx.showModal({
      title: '切换为物品模式？',
      content: '将清空已填写的内容值',
      success: function (r) {
        if (!r.confirm) return; // 取消：保持原子性，什么都不改
        const c = self.data.form.category;
        const patch = { formMode: 'item', 'form.value': '', secretShared: false, modeHintOpen: false };
        // 只清纯信息分类（账号/卡券/合同/健康），共享分类（证件/文件/票据）保留
        if (c && CAT_INFO_ONLY.indexOf(c) >= 0) patch['form.category'] = '';
        self._applySecretPatch(patch);
        self._afterModeChange('item');
      },
    });
  },

  switchFormMode(e) {
    const m = e.currentTarget.dataset.mode;
    if (m === this.data.formMode) return;
    if (m === 'item' && this.data.form.value) return this._confirmDropValue();
    const patch = { formMode: m, secretShared: m === 'info' ? this.data.secretShared : false, modeHintOpen: false };
    let keptCat = this.data.form.category;
    // 手动切到物品：只清纯信息分类防震荡，保留共享分类
    if (m === 'item') {
      if (keptCat && CAT_INFO_ONLY.indexOf(keptCat) >= 0) { patch['form.category'] = ''; keptCat = ''; }
      patch.isSensitiveCat = false;
    } else {
      patch.isSensitiveCat = home.isSensitiveCategory(keptCat) || isSecretTitle(this.data.form.title);
    }
    this._applySecretPatch(patch);
    this._afterModeChange(m);
  },

  // 模式切换后的统一副作用：即时记忆 lastType + 重算分类白名单/图标/推荐池（修复 D/G/I）
  _afterModeChange(mode) {
    home.setLastType(mode);
    // 物品模式不保留平台输入残留（信息→物品切换后旧值自动清掉）
    if (mode !== 'info' && this.data.form.issuer) this.setData({ 'form.issuer': '' });
    this._refreshByMode();
  },

  // 当前模式分类 chip 基底：信息固定完整 7 个（修复卡券/合同/健康默认不显示）；物品 13 个（含共享证件/文件/票据）
  _catBaseForMode() {
    if (this.data.formMode === 'info') return home.INFO_CATEGORIES.slice();
    const self = this;
    return home.allCategories().filter(function (c) { return isCatAllowedInMode(c, 'item'); });
  },

  // 按模式重算：分类选项收敛、图标映射、默认推荐词池（修复 G/I）
  _refreshByMode() {
    const base = this._catBaseForMode();
    const catOpts = home.orderByRecent(base, home.readRecentTags().categories);
    this.setData({ categoryOptions: catOpts, categoryIconMap: this._catIconMap(catOpts), moreOpen: false });
    this.refreshSuggests();
  },

  onValueInput(e) { this._applySecretPatch({ 'form.value': e.detail.value }); },
  onIssuerInput(e) { this._applySecretPatch({ 'form.issuer': (e.detail.value || '').slice(0, 20) }); },
  onIssuerTap(e) { this._applySecretPatch({ 'form.issuer': e.currentTarget.dataset.v || '' }); },
  // 平台账号：输入 / 失焦红线 / 最近用过回填
  onAccountInput(e) {
    this._applySecretPatch({ 'form.account': (e.detail.value || '').slice(0, home.ACCOUNT_MAX) });
  },
  onAccountBlur(e) {
    const red = home.checkAccountRedline(e.detail.value);
    if (red) wx.showToast({ title: red.message, icon: 'none' });
  },
  onAccountRecentTap(e) {
    const fill = e.currentTarget.dataset.fill || '';
    if (fill) this._applySecretPatch({ 'form.account': fill });
  },
  onQuotaInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    const patch = {};
    patch['quota.' + field] = e.detail.value;
    this.setData(patch);
  },
  toggleQuotaReview() { this.setData({ quotaReview: !this.data.quotaReview }); },
  onValueBlur(e) {
    const red = home.checkValueRedline(e.detail.value);
    if (red) wx.showToast({ title: red.message, icon: 'none' });
  },
  toggleSecretShared() { this._applySecretPatch({ secretShared: !this.data.secretShared }); },
  onExpireDate(e) { this.setData({ 'form.expireAt': e.detail.value }); },
  // 清有效期联动清提醒（无到期日无提醒）；触碰标记一并归零
  clearExpire() {
    this._remindTouched = false;
    this.setData({ 'form.expireAt': '', 'form.remindBefore': null, 'form.remindOff': false });
  },
  // 提醒行三态（仅信息模板 + 已填有效期时露出）：none=不提醒 / off=已关闭 / 数字=提前N天。
  // 任何点选都置触碰标记 → 保存时才提交提醒参数；选提前量=重新开启（remindOff=false）
  onRemindPick(e) {
    const v = e.currentTarget.dataset.v;
    const patch = {};
    if (v === 'off') {
      patch['form.remindOff'] = true;
    } else {
      patch['form.remindOff'] = false;
      patch['form.remindBefore'] = v === 'none' ? null : Number(v);
    }
    this._remindTouched = true;
    this.setData(patch);
  },

  // 明文查看/复制的一次性二次确认：首次弹窗确认后本机记住，取消不记忆；确认只针对「查看/复制」动作
  _confirmReveal(onOk) {
    let acked = false;
    try { acked = wx.getStorageSync(REVEAL_ACK_KEY) === 1; } catch (e) {}
    if (acked) { onOk(); return; }
    wx.showModal({
      title: '查看本机保存的密码？',
      content: '将显示保存在这台手机上的明文内容，15 秒后自动隐藏。请确认周围无人再看。',
      confirmText: '查看',
      cancelText: '取消',
      success: function (r) {
        if (!r || !r.confirm) return;
        try { wx.setStorageSync(REVEAL_ACK_KEY, 1); } catch (e) {}
        onOk();
      },
    });
  },

  // 卡片脱敏：点按显示，15 秒自动回隐（防旁人瞟屏残留）；首次查看先确认
  toggleValueReveal(e) {
    const id = Number(e.currentTarget.dataset.id);
    const idx = Number(e.currentTarget.dataset.index);
    const it = this.data.items[idx];
    if (!it || !it.isInfo) return;
    clearTimeout(this._revealTimer);
    if (this.data.revealedId === id) {
      this.setData({ revealedId: null, ['items[' + idx + '].valueShown']: false, ['items[' + idx + '].displayValue']: '••••••' });
      return;
    }
    const self = this;
    this._confirmReveal(function () {
      self.setData({ revealedId: id, ['items[' + idx + '].valueShown']: true, ['items[' + idx + '].displayValue']: it.value || home.getSecretValue(id) });
      self._revealTimer = setTimeout(function () {
        self.setData({ revealedId: null, ['items[' + idx + '].valueShown']: false, ['items[' + idx + '].displayValue']: '••••••' });
      }, 15000);
    });
  },

  // 平台账号脱敏：卡片默认手机号 138****5678，点「显示」展开完整值，再点「隐藏」收起；切换列表 / 刷新自动回隐，不持久化
  // 整表替换 items（不用 items[i].x 路径 setData，避免数组元素对象被局部覆盖）
  toggleAccountReveal(e) {
    const id = Number(e.currentTarget.dataset.id);
    const items = this.data.items || [];
    let idx = -1;
    for (let i = 0; i < items.length; i++) {
      if (String(items[i].id) === String(id)) { idx = i; break; }
    }
    if (idx < 0) return;
    const it = items[idx];
    if (!it || !it.account) return;
    const show = this.data.revealedAccountId !== id;
    const next = items.map(function (x, i) {
      if (i !== idx) return x;
      return Object.assign({}, x, {
        accountShown: show,
        accountDisplay: show ? x.account : home.maskAccount(x.account),
      });
    });
    this.setData({ items: next, revealedAccountId: show ? id : null });
  },

  // 跨家只读弹层里的平台账号同样默认脱敏，点一下显示 / 收起
  toggleRoAccount() {
    const it = this.data.roItem;
    if (!it || !it.account) return;
    const show = !it.accountShown;
    this.setData({
      roItem: Object.assign({}, it, {
        accountShown: show,
        accountDisplay: show ? it.account : home.maskAccount(it.account),
      }),
    });
  },

  // 换机/清缓存后值不在本机：解释原因与后果（替代干巴巴一句「值仅存于原设备」）
  showValueMissingHint() {
    wx.showModal({
      title: '这个密码为什么看不到？',
      content: '为保证安全，这类内容值默认只保存在录入时的那台手机，云端不保留副本。更换手机或清除小程序缓存后无法恢复，换机前请先自行备份。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  copyValue(e) {
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.all.find(function (x) { return x.id === id; });
    if (!it) return;
    const val = it.value || home.getSecretValue(id);
    if (!val) { wx.showToast({ title: '这条没有可复制的内容', icon: 'none' }); return; }
    this._confirmReveal(function () {
      wx.setClipboardData({
        data: val,
        success: function () { wx.showToast({ title: '已复制，注意粘贴安全', icon: 'none' }); },
      });
    });
  },

  toggleNote() { this.setData({ noteOpen: !this.data.noteOpen }); },

  onCustomSpaceInput(e) { this.setData({ customSpaceName: e.detail.value }); },

  toggleCustomSpace() {
    this.setData({ showCustomSpace: !this.data.showCustomSpace, customSpaceName: '' });
  },

  addCustomSpace() {
    const self = this;
    const res = home.addCustomVocab('space', this.data.customSpaceName);
    if (res.error) { wx.showToast({ title: res.error.message, icon: 'none' }); return; }
    const spaces = res.data;
    const name = res.savedName || home._norm(self.data.customSpaceName).slice(0, 12);
    const si = spaces.indexOf(name);
    self.setData({
      spaces: spaces, spaceIndex: si >= 0 ? si : 0,
      'form.space': name, showCustomSpace: false, customSpaceName: '',
    });
    wx.showToast({ title: res.exists ? '已存在该空间' : '已添加空间', icon: 'none' });
  },

  onSpaceChange(e) {
    const idx = Number(e.detail.value);
    this.setData({ spaceIndex: idx, 'form.space': this.data.spaces[idx] || '其他' });
  },

  onSpaceChip(e) {
    const space = e.currentTarget.dataset.space;
    const idx = this.data.spaces.indexOf(space);
    this.setData({ 'form.space': space, spaceIndex: idx >= 0 ? idx : 0, spaceSuggestion: '' });
  },

  onVisibility(e) {
    this.setData({ 'form.visibility': e.currentTarget.dataset.key });
  },

  // 列表归属筛选 chips（与空间/可见性筛选正交）
  switchBelong(e) {
    this.setData({ activeBelong: e.currentTarget.dataset.belong || 'all' });
    this.applyView();
  },

  // 归属选择不自动改 visibility，仅触发显式可见范围确认条（防静默提权）
  onBelong(e) {
    const id = e.currentTarget.dataset.id;
    const belongTo = e.currentTarget.dataset.value || '';
    const showConfirm = !isSelfBelong(belongTo, this.data.meId);
    let title = '';
    if (showConfirm) {
      const label = id === 'family' ? '全家共用' : (this.data.belongNameMap[id] || '家人');
      title = id === 'family' ? '记为全家共用，谁可以看？' : ('记在「' + label + '」名下，谁可以看？');
    }
    this._belongTouched = true;
    this.setData({ 'form.belongTo': belongTo, belongConfirmVisible: showConfirm, belongConfirmTitle: title, belongOrphan: false });
  },

  onBelongVisibility(e) {
    this.setData({ 'form.visibility': e.currentTarget.dataset.key, belongConfirmVisible: false });
  },

  submitEditor() {
    const self = this;
    const f = this.data.form;
    const isInfo = this.data.formMode === 'info';
    if (!home._norm(f.title) || (!isInfo && !home._norm(f.location))) {
      wx.showToast({ title: isInfo ? '请填写名称' : '请填写名称和位置', icon: 'none' });
      return;
    }
    const red = home.checkValueRedline(f.value);
    if (red) { wx.showToast({ title: red.message, icon: 'none' }); return; }
    // 平台账号红线：只记登录名，不记密码 / 验证码（字段不露出时不校验也不落库）
    const accRed = (isInfo && this.data.accountVisible) ? home.checkAccountRedline(f.account) : null;
    if (accRed) { wx.showToast({ title: accRed.message, icon: 'none' }); return; }
    // 额度快照数值边界（仅本机）：填了任一数值才校验，异常值直接拦截，不入库
    if (isInfo && this.data.quotaApplicable && this._quotaFilled()) {
      const qv = quota.validate(this.data.quota);
      if (!qv.ok) { wx.showToast({ title: qv.message, icon: 'none' }); return; }
    }
    if (isWrongModePresetCat(f.category, isInfo ? 'info' : 'item')) {
      wx.showToast({ title: '分类「' + f.category + '」属于' + (isInfo ? '物品' : '信息') + '类，请切换记录类型', icon: 'none' });
      return;
    }
    const payload = Object.assign({}, f, {
      title: home._norm(f.title), location: home._norm(f.location),
      category: home._norm(f.category), note: home._norm(f.note),
      type: isInfo ? 'info' : 'item',
      value: isInfo ? home._norm(f.value) : '',
      issuer: isInfo ? home._norm(f.issuer).slice(0, 20) : '',
      // 平台账号：仅露出条件满足时提交；切走分类 / 物品模式一律置空（残留不落库）
      account: (isInfo && this.data.accountVisible) ? home._norm(f.account).slice(0, home.ACCOUNT_MAX) : '',
      expireAt: f.expireAt || '',
      // 敏感分级（决策 3/9）+ 密码标题硬兜底：敏感分类或名称含密码/口令且未开共享 → 值只存本地，云端行 value 置空
      secretLocal: !!(isInfo && (home.isSensitiveCategory(f.category) || isSecretTitle(f.title) || this.data.localSecretLock) && !this.data.secretShared),
    });
    // 提醒参数（断点①）：信息模板 + 已填有效期 + 用户主动改过提醒行才提交；
    // 未触碰一律剥掉（payload 来自 form 浅拷贝，undefined 不碰库列 → 不会覆盖到期提醒页的设置）。
    // 选了提前量 = 开启提醒：显式 remindTo='owner'（与到期提醒页写回口径一致）
    if (!(isInfo && f.expireAt && self._remindTouched)) {
      delete payload.remindBefore;
      delete payload.remindOff;
    } else if (payload.remindBefore !== null) {
      payload.remindTo = 'owner';
    }
    const nameOfBelong = function (id) {
      return id === 'family' ? '全家共用' : ((id && self.data.belongNameMap[id]) || self.data.myName || '自己');
    };
    payload.belongFromName = nameOfBelong(self.data.editBelongTo || '');
    payload.belongToName = nameOfBelong(f.belongTo || '');
    if (payload.category) home.addCustomVocab('category', payload.category);
    if (isInfo && payload.issuer) home.touchIssuer(payload.issuer);
    const store = home.createStore();
    let task;
    if (self.data.editId) {
      // 显式编辑：保留用户主动修改可见性的能力
      task = store.update(self.data.editId, payload);
    } else {
      const same = home.findSameTitle(payload.title, self.data.all, payload.type, payload.issuer, payload.account); // 同名按类型 + 平台 + 账号（不同平台 / 同平台不同账号不算同名）隔离
      if (same && same.canEdit) {
        wx.showModal({
          title: '已有同名记录',
          content: '「' + same.title + '」已在「' + (same.location || '未填位置') + '」。更新原记录（保留原可见范围），还是新建一条？',
          confirmText: '更新原记录',
          cancelText: '新建一条',
          success: function (r) {
            const lockedPatch = Object.assign({}, payload);
            delete lockedPatch.visibility; // 同名更新绝不改可见范围，防静默降权
            if (self._belongTouched) {
              lockedPatch.belongFromName = nameOfBelong(same.belongTo || '');
            } else {
              delete lockedPatch.belongTo; // 未显式选归属则保留原归属
            }
            const t = r.confirm
              ? store.updateLocked(same.id, lockedPatch)
              : store.create(payload);
            t.then(function (res2) { self._afterSave(res2, payload); });
          },
        });
        return;
      }
      task = store.create(payload);
    }
    task.then(function (res) {
      self._afterSave(res, payload);
    });
  },

  _quotaFilled() {
    const q = this.data.quota || {};
    return String(q.total) !== '' || String(q.remaining) !== '';
  },

  // 额度快照落本机（与条目 id 绑定）；开启月度复核时同步生成「每月1日核对额度」周期待办
  _persistQuota(itemId, payload) {
    if (!itemId) return;
    if (!this.data.quotaApplicable) {
      if (this.data.editId) quota.remove(itemId);
      return;
    }
    const prev = quota.get(itemId) || {};
    if (!this._quotaFilled()) {
      if (this.data.editId) quota.remove(itemId);
      return;
    }
    const v = quota.validate(this.data.quota);
    if (!v.ok) return;
    if (!this.data.quotaReview) {
      quota.save(itemId, v, payload.title, { reviewDays: 0, reviewTaskId: '' });
      return;
    }
    quota.save(itemId, v, payload.title, { reviewDays: 30, reviewTaskId: prev.reviewTaskId || '' });
    if (prev.reviewTaskId) return;
    this._createQuotaReviewTask(itemId, payload.title, v);
  },

  _createQuotaReviewTask(itemId, title, v) {
    const self = this;
    try {
      const taskStore = require('../../utils/store').createTaskStore();
      const repeatEngine = require('../../utils/repeat');
      const now = new Date();
      let due = new Date(now.getFullYear(), now.getMonth(), 1, 9, 0, 0);
      if (due.getTime() <= now.getTime()) due = new Date(now.getFullYear(), now.getMonth() + 1, 1, 9, 0, 0);
      const dueTs = due.getTime();
      const rule = repeatEngine.parseRepeatRule('每月', dueTs);
      const res = taskStore.create({
        title: '核对「' + title + '」额度',
        note: '额度快照只存本机；核对后请回「家记」更新剩余',
        visibility: 'only_me', viewType: 'todo',
        state: this.data.meId ? 'active' : 'pending',
        assignee: this.data.myName || '我', assigneeId: this.data.meId || '',
        dueAt: dueTs, dueText: require('../../utils/ai').formatDue(dueTs, true, ''),
        repeat: '每月', repeatRule: JSON.stringify(rule), force: true,
      });
      const onDone = function (r) {
        const id = r && r.data && r.data.id;
        if (id) quota.save(itemId, v, title, { reviewDays: 30, reviewTaskId: id });
      };
      if (res && typeof res.then === 'function') res.then(onDone).catch(function () {});
      else onDone(res);
    } catch (e) {}
  },

  _afterSave(res, payload) {
    const self = this;
    if (res.error) {
      wx.showToast({ title: res.error.message || '保存失败', icon: 'none' });
      return;
    }
    const savedId = (res && res.data && res.data.id) || self.data.editId;
    // P2 家记分流：保存成功后回写 chat_drafts.status='confirmed'（与 collect.js 代办口径一致）。
    // 缺此回写草稿永远 pending，服务号文字链可反复点击导致重复入库（方案 v1.1 漏洞①）。
    if (self._p2DraftId && self._p2UnionId) {
      Promise.resolve(p2Client.confirmDraft(self._p2DraftId, self._p2UnionId)).catch(function () {});
      self._p2DraftId = '';
    }
    self._persistQuota(savedId, payload);
    // 需求 #15：空间/分类 MRU 置顶；lastType 仅新建路径写，编辑保存不覆盖（修复 D）
    // 模式记忆已由 switchFormMode/applyCategory 的 setLastType 即时落盘，此处仅兜底新建场景
    home.touchRecentTags(payload.space, payload.category, self.data.editId ? null : payload.type);
    self.setData({ editorOpen: false, moreOpen: false, categorySuggestion: '' });
    // 保存回执说清「值去哪了」（信任感）：仅本机 → 明确告知只在当前设备；敏感已共享 → 告知已上云
    const isSecretInfo = payload.type === 'info' && !!home._norm(payload.value)
      && (home.isSensitiveCategory(payload.category) || isSecretTitle(payload.title) || payload.secretLocal);
    let hint = (payload.visibility === 'only_me' && !self.data.editId) ? '已记下（仅自己可见）' : '已记下';
    if (isSecretInfo && payload.secretLocal) hint = '已记下，仅存本机';
    else if (isSecretInfo && !payload.secretLocal) hint = '已记下，已共享给家人';
    if (payload.secretLocal && self.data.quotaApplicable && self._quotaFilled()) hint = '已记下，额度仅存本机';
    wx.showToast({ title: hint, icon: 'success' });
    self.load();
  },

  // ---------- 跨家只读搜索：详情与切家处理 ----------
  isCrossFamilyItem(it) {
    const curFid = (fkeys.readCtx() || {}).familyId;
    return !!(it && it.familyId && curFid != null && String(curFid) !== '' && String(it.familyId) !== String(curFid));
  },

  // 深链定位（到期提醒/到期待办 ?focus=<id> 一次消费）：
  //   命中且可编辑 → 打开修改弹层（看全字段、可改）
  //   命中但仅可查看（家人创建共享）→ 打开只读详情弹层
  //   未命中 → 提示并留在正常列表；无论结果都清空 _focusId，避免 onShow 重载重复弹层
  _consumeFocus() {
    const fid = this._focusId;
    if (!fid) return;
    this._focusId = null;
    const raw = (this.data.all || []).filter(function (x) { return String(x.id) === String(fid); })[0];
    if (!raw) { wx.showToast({ title: '没找到这条记录，可能已删除或不在当前家', icon: 'none' }); return; }
    if (raw.canEdit === true && !this.isCrossFamilyItem(raw)) {
      this.openEdit({ currentTarget: { dataset: { id: raw.id } } });
      return;
    }
    const it = (this.data.items || []).filter(function (x) { return String(x.id) === String(fid); })[0];
    if (it) this.setData({ activeMenuId: null, roDetailOpen: true, roItem: it });
    else wx.showToast({ title: '没找到这条记录，可能已删除或不在当前家', icon: 'none' });
  },

  onItemCardTap(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const it = (this.data.items || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!it || !it.crossFamily) return;
    this.setData({ activeMenuId: null, roDetailOpen: true, roItem: it });
  },

  closeRoDetail() { this.setData({ roDetailOpen: false, roItem: null }); },

  openRoHistory() {
    const it = this.data.roItem;
    this.setData({ roDetailOpen: false, roItem: null });
    if (it) this.openHistory({ currentTarget: { dataset: { id: it.id } } });
  },

  switchToItemFamily() {
    const self = this;
    const it = this.data.roItem;
    if (!it || !it.familyId) return;
    wx.showModal({
      title: '切换到该家庭？',
      content: '将切换到「' + (it.sourceName || '来源家庭') + '」，切换后你就在该家庭的上下文里，可正常修改或删除这条记录。',
      confirmText: '切换并处理',
      cancelText: '先不切',
      success(res) {
        if (!res || !res.confirm) return;
        const store = require('../../utils/store');
        store.switchFamily(it.familyId).then(function (r) {
          if (r && r.error) {
            wx.showToast({ title: (r.error && r.error.message) || '切换失败，请重试', icon: 'none' });
            return;
          }
          self.setData({ roDetailOpen: false, roItem: null });
          wx.reLaunch({ url: '/pages/jiacang/jiacang' });
        }).catch(function () {
          wx.showToast({ title: '切换失败，请重试', icon: 'none' });
        });
      },
    });
  },

  removeItem(e) {
    const self = this;
    const id = Number(e.currentTarget.dataset.id);
    const target = (this.data.all || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (this.isCrossFamilyItem(target)) {
      wx.showToast({ title: '其他家庭记录请先切到该家庭再处理', icon: 'none' });
      return;
    }
    // 有本机保存的密文时，把「删记录 = 同时销毁本机口令」说清楚，避免用户误以为只是删了云端记录
    const hasLocalSecret = !!home.getSecretValue(id);
    wx.showModal({
      title: '删除这条记录？',
      content: hasLocalSecret
        ? '删除后会移入回收站，30 天内可恢复；保存在本机的密码值保留，彻底删除时才一并销毁。'
        : '删除后会移入回收站，30 天内可恢复。',
      success: function (r) {
        if (!r.confirm) return;
        home.createStore().remove(id).then(function (res) {
          if (res.error) { wx.showToast({ title: res.error.message || '删除失败', icon: 'none' }); return; }
          wx.showToast({ title: '已删除', icon: 'success' });
          self.load();
        });
      },
    });
  },

  markVerified(e) {
    const self = this;
    const id = Number(e.currentTarget.dataset.id);
    const target = (this.data.all || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (this.isCrossFamilyItem(target)) {
      wx.showToast({ title: '其他家庭记录请先切到该家庭再处理', icon: 'none' });
      return;
    }
    home.createStore().update(id, { verifiedAt: new Date().toISOString() }).then(function (res) {
      if (!res.error) { wx.showToast({ title: '已确认仍在', icon: 'success' }); self.load(); }
    });
  },

  // ---------- 批量整理 ----------
  openReorg() {
    const self = this;
    if (this.data.scope === 'all') {
      wx.showToast({ title: '跨家视图不支持批量整理，请先切回当前家', icon: 'none' });
      return;
    }
    // 决策 4：整理范围 = 私密 + 物品类（信息类无位置，不参与挪位置）
    const editable = home.organizableItems(self.data.all);
    if (!editable.length) { wx.showToast({ title: '暂无可整理的记录', icon: 'none' }); return; }
    self.setData({
      reorgOpen: true,
      reorgList: editable.map(function (it) {
        return {
          id: it.id, title: it.title, visibility: it.visibility,
          fromLocation: it.location, fromSpace: it.space,
          toLocation: '', checked: false,
        };
      }),
    });
  },
  closeReorg() { this.setData({ reorgOpen: false }); },

  onReorgSpace(e) {
    const idx = Number(e.detail.value);
    this.setData({ reorgSpaceIndex: idx, reorgTarget: this.data.spaces[idx] || '其他' });
  },

  toggleReorg(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = this.data.reorgList.slice();
    list[idx].checked = !list[idx].checked;
    this.setData({ reorgList: list });
  },

  onReorgLocation(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = this.data.reorgList.slice();
    list[idx].toLocation = e.detail.value;
    this.setData({ reorgList: list });
  },

  submitReorg() {
    const self = this;
    const picked = this.data.reorgList.filter(function (r) { return r.checked && home._norm(r.toLocation); });
    if (!picked.length) { wx.showToast({ title: '请勾选并填写新位置', icon: 'none' }); return; }
    const changes = picked.map(function (r) {
      return {
        id: r.id, title: r.title, visibility: r.visibility,
        fromLocation: r.fromLocation, fromSpace: r.fromSpace,
        toLocation: home._norm(r.toLocation), toSpace: self.data.reorgTarget,
      };
    });
    home.createStore().moveBatch(changes).then(function (res) {
      if (res.error) {
        wx.showToast({ title: res.error.message || '整理失败', icon: 'none' });
        return;
      }
      self.setData({
        reorgOpen: false, lastBatchId: res.data.batchId, undoVisible: true,
      });
      wx.showToast({ title: '已整理 ' + res.data.applied + ' 件', icon: 'success' });
      self.load();
    });
  },

  undoLast() {
    const self = this;
    if (!this.data.lastBatchId) return;
    wx.showModal({
      title: '撤销这次整理？',
      content: '这些物品会回到整理前的位置。',
      success: function (r) {
        if (!r.confirm) return;
        home.createStore().undoBatch(self.data.lastBatchId).then(function (res) {
          if (res.error) { wx.showToast({ title: res.error.message || '撤销失败', icon: 'none' }); return; }
          self.setData({ undoVisible: false, lastBatchId: '' });
          wx.showToast({ title: '已撤销', icon: 'success' });
          self.load();
        });
      },
    });
  },
});
