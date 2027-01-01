// 家庭档案（独立页面，不占 tab）：长期资料入口，按场景卡陈列。
// 7 个场景全部可进入。2027-01-01 起：卡位显示计数胶囊 + 两段式排序（有记录浮上来、没记录沉底，层内保持默认序）
// + 空卡虚线框 + 定制邀请 CTA。判层用表内总条数（借阅卡有历史就留上层），胶囊才用业务口径；全 0 退化默认序。
const store = require('../../utils/store');
const home = require('../../utils/home-store');
const archiveLink = require('../../utils/archive-link');
const giftStore = require('../../utils/gift-store');
const billStore = require('../../utils/bill-store');
const scheduleStore = require('../../utils/schedule-store');
const lotteryStore = require('../../utils/lottery-store');

const SCENES = [
  { key: 'birthday', icon: '🎂', name: '重要日子', desc: '生日 · 纪念日 · 升学节点', status: 'ready', emptyCta: '+ 记个日子', url: '/pages/archive-birthday/archive-birthday' },
  { key: 'borrow', icon: '📚', name: '借阅卡', desc: '证号 · 在借的书 · 借出/借入', status: 'ready', emptyCta: '+ 添加借阅卡', url: '/pages/archive-borrow/archive-borrow' },
  { key: 'lottery', icon: '🎲', name: '摇号记录', desc: '编号 · 摇号日 · 结果状态', status: 'ready', emptyCta: '+ 记摇号编号', url: '/pages/archive-lottery/archive-lottery' },
  { key: 'expire', icon: '⏰', name: '到期提醒', desc: '驾照 · 年检 · 护照 · 卡券', status: 'ready', emptyCta: '+ 记到期日', url: '/pages/archive-expire/archive-expire' },
  { key: 'gift', icon: '🧧', name: '压岁钱', desc: '收与给 · 日期 · 金额只在本机', status: 'ready', emptyCta: '+ 记一笔压岁钱', url: '/pages/archive-gift/archive-gift' },
  { key: 'bills', icon: '💳', name: '账单与订阅', desc: '订阅扣费 · 生活缴费', status: 'ready', emptyCta: '+ 添加账单', url: '/pages/archive-bills/archive-bills' },
  { key: 'schedule', icon: '🗓\uFE0F', name: '课程表', desc: '按周查看孩子的课', status: 'ready', emptyCta: '+ 排一节课', url: '/pages/archive-schedule/archive-schedule' },
];
const STATUS_LABEL = { ready: '已支持' };
// 排序快照缓存键（demo/live 各算各的：跨模式数据隔离，切换跳变可接受）
const ORDER_CACHE_KEY = 'jiashi_archive_order_v1';

// ===== 纯函数（导出供测试）=====

// 重要日子计数：与子页口径一致——kind='birthday'（含 meta.eventType 四类）且未完成/未婉拒（legacy 无 kind 的不计）
function countBirthday(tasks) {
  let n = 0;
  (tasks || []).forEach(function (t) {
    if (!t) return;
    if (t.state === 'done' || t.state === 'declined') return;
    if (t.kind === 'birthday') n++;
  });
  return n;
}

// 借阅计数（三口径）：total=卡面数（判层用）；onLoan=名下未还图书数；loanN=未收回/未还的借出借入数（无卡）
function countBorrow(items, tasks) {
  const cards = (items || []).filter(function (it) { return it && it.type === 'info' && it.scene === 'borrow'; });
  const idSet = {};
  cards.forEach(function (it) { idSet[String(it.id)] = true; });
  let onLoan = 0, loanN = 0;
  (tasks || []).forEach(function (t) {
    if (!t || t.kind !== 'return' || archiveLink.isClosedTask(t)) return;
    if (archiveLink.isLoanTask(t)) { loanN++; return; }
    if (idSet[String(t.sourceId || '')]) onLoan++;
  });
  return { total: cards.length, onLoan: onLoan, loanN: loanN };
}

// 到期计数：total=所有带 expireAt 的信息条目；soon=未来 30 天内（含今天）；overdue=已过期（days<0，优先于 soon 展示）
// expireAt 兼容两种形态：日期字符串（线上 rowToItem 口径，如 '2027-01-31'）与数字时间戳
function expireDaysOf(expireAt, now) {
  if (!expireAt) return null;
  let at = expireAt;
  if (typeof at === 'number' || /^\d{13,}$/.test(String(at))) {
    const d = new Date(Number(at));
    if (isNaN(d.getTime())) return null;
    const p = (x) => (x < 10 ? '0' + x : '' + x);
    at = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  const lb = home.expireLabel(at, now) || {};
  const days = Number(lb.days);
  return isNaN(days) ? null : days;
}
function countExpire(items, now) {
  let total = 0, soon = 0, overdue = 0;
  (items || []).forEach(function (it) {
    if (!it || it.type !== 'info' || !it.expireAt) return;
    total++;
    const days = expireDaysOf(it.expireAt, now);
    if (days === null) return;
    if (days < 0) overdue++;
    else if (days <= 30) soon++;
  });
  return { total: total, soon: soon, overdue: overdue };
}

// 胶囊三态：空 = CTA 邀请（empty:true）；borrow 双口径特殊（在借 0 但有历史 → 「都还完了」弱签留上层）
function sceneChip(key, c) {
  const n = c || {};
  if (key === 'birthday') return n.total > 0 ? { label: n.total + ' 个日子', cls: 'st-ready', empty: false } : { label: '', cls: '', empty: true };
  if (key === 'borrow') {
    // 有借出/借入未结 → 「借还 N 笔」（在借书 + 借出借入合计）；否则沿用「在借 N 本」/「都还完了」
    const loanN = Number(n.loanN) || 0;
    if (loanN > 0) {
      const books = Number(n.onLoan) || 0;
      return { label: '借还 ' + (books + loanN) + ' 笔', cls: 'st-ready', empty: false };
    }
    if (n.onLoan > 0) return { label: '在借 ' + n.onLoan + ' 本', cls: 'st-ready', empty: false };
    if (n.total > 0) return { label: '都还完了', cls: 'st-dim', empty: false };
    return { label: '', cls: '', empty: true };
  }
  if (key === 'lottery') return n.total > 0 ? { label: n.total + ' 个编号', cls: 'st-ready', empty: false } : { label: '', cls: '', empty: true };
  if (key === 'expire') {
    // 过期优先：已过期条目是最该被看见的，用实心红签压过 30 天内浅红签与普通蓝签
    if (n.overdue > 0) return { label: '已过期 ' + n.overdue + ' 件', cls: 'st-overdue', empty: false };
    if (n.soon > 0) return { label: '30 天内到期 ' + n.soon, cls: 'st-warn', empty: false };
    if (n.total > 0) return { label: n.total + ' 件', cls: 'st-ready', empty: false };
    return { label: '', cls: '', empty: true };
  }
  if (key === 'gift') return n.total > 0 ? { label: n.total + ' 笔', cls: 'st-ready', empty: false } : { label: '', cls: '', empty: true };
  if (key === 'bills') return n.total > 0 ? { label: n.total + ' 个', cls: 'st-ready', empty: false } : { label: '', cls: '', empty: true };
  if (key === 'schedule') return n.total > 0 ? { label: n.total + ' 节课', cls: 'st-ready', empty: false } : { label: '', cls: '', empty: true };
  return { label: '', cls: '', empty: true };
}

// 两段式排序：有记录的浮上来（保持默认序）、没记录的沉下去（保持默认序）；全 0 退化默认序
function orderKeys(keys, activeSet) {
  if (!activeSet || !activeSet.size) return (keys || []).slice();
  const front = (keys || []).filter(function (k) { return activeSet.has(k); });
  if (!front.length) return (keys || []).slice();
  return front.concat((keys || []).filter(function (k) { return !activeSet.has(k); }));
}

function readOrderCache() {
  try {
    const demo = !!wx.getStorageSync('jiashi_demo_mode_v1');
    const v = wx.getStorageSync((demo ? 'demo_' : '') + ORDER_CACHE_KEY);
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}
function writeOrderCache(order) {
  try {
    const demo = !!wx.getStorageSync('jiashi_demo_mode_v1');
    wx.setStorageSync((demo ? 'demo_' : '') + ORDER_CACHE_KEY, { order: order, allOk: true });
  } catch (e) { /* 忽略：缓存失败不影响功能 */ }
}

Page({
  data: {
    scenes: SCENES.map(function (s) {
      return Object.assign({}, s, {
        statusLabel: STATUS_LABEL[s.status] || '',
        chipLabel: '', chipCls: '', empty: true,
      });
    }),
  },

  onShow() { this.load(); },

  // 只按缓存顺序重排当前卡（快照渲染，防闪烁：不重算计数）
  _applyOrderOnly(order) {
    const byKey = {};
    this.data.scenes.forEach(function (c) { byKey[c.key] = c; });
    const arr = order.map(function (k) { return byKey[k]; }).filter(Boolean);
    if (arr.length === SCENES.length) this.setData({ scenes: arr });
  },

  load() {
    const self = this;
    // 快照渲染：上次成功排序先上屏，避免拉数期间的顺序闪烁
    const cached = readOrderCache();
    if (cached && cached.allOk && Array.isArray(cached.order) && cached.order.length === SCENES.length) {
      this._applyOrderOnly(cached.order);
    }
    const familyId = (store.getFamilyContext() || {}).familyId;
    const taskStore = store.createTaskStore();
    const homeStore = home.createStore();
    const itemsP = Promise.resolve(homeStore.list({ familyId: familyId })).catch(function () { return null; });
    const tasksP = Promise.resolve(taskStore.list()).catch(function () { return null; });
    const lotteryP = Promise.resolve(lotteryStore.createStore().list()).catch(function () { return null; });
    const giftP = Promise.resolve(giftStore.listGifts({ familyId: familyId })).catch(function () { return null; });
    const billsP = Promise.resolve(billStore.listBills({ familyId: familyId })).catch(function () { return null; });
    const schedP = Promise.resolve(scheduleStore.listCourses({ familyId: familyId })).catch(function () { return null; });
    return Promise.all([itemsP, tasksP, lotteryP, giftP, billsP, schedP]).then(function (rs) {
      const items = rs[0] && rs[0].data ? rs[0].data : null;
      const tasks = rs[1] && rs[1].data ? rs[1].data : null;
      const lotteryRows = rs[2] && rs[2].data ? rs[2].data : null;
      const giftRows = rs[3] && rs[3].data ? rs[3].data : null;
      const billRows = rs[4] && rs[4].data ? rs[4].data : null;
      const schedRows = rs[5] && rs[5].data ? rs[5].data : null;
      // 拉取失败登记：home_items 失败同时影响 borrow 与 expire 两个场景
      const failed = {};
      if (!items) { failed.borrow = true; failed.expire = true; }
      if (!tasks) failed.birthday = true;
      if (!lotteryRows) failed.lottery = true;
      if (!giftRows) failed.gift = true;
      if (!billRows) failed.bills = true;
      if (!schedRows) failed.schedule = true;
      const now = Date.now();
      // 逐场景算 chip：失败的显示邀请 CTA（入口永远可点，错误由子页呈现），不误判沉底
      const chips = {};
      SCENES.forEach(function (s) {
        if (failed[s.key]) { chips[s.key] = { label: '', cls: '', empty: true, failed: true }; return; }
        if (s.key === 'birthday') chips[s.key] = sceneChip('birthday', { total: countBirthday(tasks) });
        else if (s.key === 'borrow') chips[s.key] = sceneChip('borrow', countBorrow(items, tasks));
        else if (s.key === 'expire') chips[s.key] = sceneChip('expire', countExpire(items, now));
        else {
          const rows = s.key === 'lottery' ? lotteryRows : s.key === 'gift' ? giftRows : s.key === 'bills' ? billRows : schedRows;
          chips[s.key] = sceneChip(s.key, { total: (rows || []).length });
        }
      });
      const activeSet = new Set(SCENES.filter(function (s) { return !failed[s.key] && !chips[s.key].empty; }).map(function (s) { return s.key; }));
      const allOk = Object.keys(failed).length === 0;
      // 排序：全部成功才启用两段式（失败降级整页默认序，不误判任何卡沉底）
      const order = allOk ? orderKeys(SCENES.map(function (s) { return s.key; }), activeSet) : SCENES.map(function (s) { return s.key; });
      const byKey = {};
      SCENES.forEach(function (s) { byKey[s.key] = s; });
      const cards = order.map(function (k) {
        const s = byKey[k]; const chip = chips[k];
        return {
          key: s.key, icon: s.icon, name: s.name, desc: s.desc, status: s.status, url: s.url,
          statusLabel: STATUS_LABEL[s.status] || '',
          chipLabel: chip.empty ? '' : chip.label, chipCls: chip.cls, empty: !!chip.empty, emptyCta: s.emptyCta,
        };
      });
      self.setData({ scenes: cards });
      if (allOk) writeOrderCache(order);
      return cards;
    });
  },

  onSceneTap(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (ds.status === 'ready' && ds.url) {
      wx.navigateTo({ url: ds.url });
      return;
    }
    // 占位卡：只提示、不跳转（禁止 404）
    wx.showToast({ title: '这个场景还在做，先用已支持的', icon: 'none' });
  },
});

module.exports = { SCENES: SCENES, countBirthday: countBirthday, countBorrow: countBorrow, countExpire: countExpire, sceneChip: sceneChip, orderKeys: orderKeys };
