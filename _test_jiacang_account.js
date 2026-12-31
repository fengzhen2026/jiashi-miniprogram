// 家藏 · 平台账号（account）定向测试：
// 露出条件 / 类型与脱敏 / 登录提示 / 红线 / 最近用过 / 同名账号维度 / 读写截断 / 隐藏清残留 / 历史脱敏 / 搜索不命中 / 降级
const mem = {};
global.wx = {
  getStorageSync: (k) => (mem[k] === undefined ? '' : mem[k]),
  setStorageSync: (k, v) => { mem[k] = v; },
  removeStorageSync: (k) => { delete mem[k]; },
};
const sim = { noAccountCol: false };
let session = { user: { id: 'u1', name: '爸爸' } };
let tableData = { home_items: [], home_item_moves: [], home_item_old_locations: [], home_item_history: [] };
function chain(table) {
  const q = {
    _where: {},
    select() { return q; },
    eq(k, v) { q._where[k] = v; return q; },
    order() { return q; },
    limit() { return q; },
    insert(rows) {
      const arr = Array.isArray(rows) ? rows : [rows];
      if (sim.noAccountCol && arr.some((r) => r && r.account !== undefined)) {
        const res = Promise.resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'account' column of 'home_items' in the schema cache" } });
        res.select = () => res;
        return res;
      }
      const made = arr.map((r, i) => Object.assign({ id: 9000 + (tableData[table] || []).length + i, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, r, { owner_id: session.user.id }));
      tableData[table] = (tableData[table] || []).concat(made);
      const res = Promise.resolve({ data: made, error: null });
      res.select = () => res;
      return res;
    },
    update(row) {
      q._updateRow = row;
      q._err = (sim.noAccountCol && row && row.account !== undefined)
        ? { code: 'PGRST204', message: "Could not find the 'account' column of 'home_items' in the schema cache" }
        : null;
      return q;
    },
    delete() { q._deleteMode = true; return q; },
    then(onOk, onFail) { return q._final().then(onOk, onFail); },
    _final() {
      if (q._deleteMode) {
        let removed = [];
        tableData[table] = (tableData[table] || []).filter((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (hit) removed.push(r); return !hit;
        });
        return Promise.resolve({ data: removed, error: null });
      }
      if (q._err) return Promise.resolve({ data: null, error: q._err });
      if (q._updateRow !== undefined) {
        let affected = [];
        tableData[table] = (tableData[table] || []).map((r) => {
          const hit = Object.keys(q._where).every((k) => String(r[k]) === String(q._where[k]));
          if (!hit) return r;
          const nr = Object.assign({}, r, q._updateRow); affected.push(nr); return nr;
        });
        return Promise.resolve({ data: affected, error: null });
      }
      let rows = (tableData[table] || []).slice();
      Object.keys(q._where).forEach((k) => {
        rows = rows.filter((r) => String(r[k]) === String(q._where[k]));
      });
      return Promise.resolve({ data: rows, error: null });
    },
  };
  return q;
}
const cloudPath = require.resolve('./utils/cloud');
require.cache[cloudPath] = {
  id: cloudPath, filename: cloudPath, loaded: true,
  exports: {
    cloud: {
      auth: { getSession: () => Promise.resolve({ data: session, error: null }) },
      database: { from: (t) => chain(t) },
    },
  },
};
const home = require('./utils/home-store');
const store = home.createStore();
let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}

// ---------- 1. 露出条件 ----------
ok(home.accountApplicable({ type: 'info', category: '卡券', title: '', issuer: '' }) === true, 'A1 卡券一定露出');
ok(home.accountApplicable({ type: 'info', category: '卡券', title: '加油卡', issuer: '中石化' }) === true, 'A2 卡券加油卡露出');
ok(home.accountApplicable({ type: 'info', category: '账号', title: '特来电', issuer: '特来电' }) === true, 'A3 账号 + 已填平台露出（充电平台）');
ok(home.accountApplicable({ type: 'info', category: '账号', title: '特来电账号', issuer: '' }) === true, 'A4 账号 + 标题含账号露出');
ok(home.accountApplicable({ type: 'info', category: '账号', title: 'WiFi 密码', issuer: '' }) === false, 'A5 WiFi 密码不露出');
ok(home.accountApplicable({ type: 'info', category: '账号', title: '百度网盘账户', issuer: '' }) === true, 'A6 标题含账户露出');
ok(home.accountApplicable({ type: 'info', category: '证件', title: '身份证号', issuer: '公安' }) === false, 'A7 证件不露出');
ok(home.accountApplicable({ type: 'info', category: '', title: '视频会员', issuer: '' }) === true, 'A8 分类未定时按标题（会员）预判露出');
ok(home.accountApplicable({ type: 'info', category: '', title: '普通记录', issuer: '' }) === false, 'A9 分类未定且标题无关键词不露出');
ok(home.accountApplicable({ type: 'item', category: '', title: '会员卡', issuer: '' }) === false, 'A10 物品模式永不露出');
ok(home.accountApplicable({ type: 'info', category: '合同', title: '租房合同', issuer: '自如' }) === false, 'A11 合同不露出');
ok(home.accountApplicable({ type: 'info', category: '账号', title: '宽带账号', issuer: '中国电信' }) === true, 'A12 账号 + 平台（宽带）露出');

// ---------- 2. 类型识别与脱敏 ----------
ok(home.accountType('13812345678') === 'phone', 'B1 11 位手机号识别');
ok(home.accountType('138 1234 5678') === 'phone', 'B2 带空格手机号识别');
ok(home.accountType('138-1234-5678') === 'phone', 'B3 带横线手机号识别');
ok(home.accountType('lin.fang@qq.com') === 'email', 'B4 邮箱识别');
ok(home.accountType('wxid_abc123') === '', 'B5 微信号不标类型');
ok(home.accountType('qdlinfang88') === '', 'B6 宽带账号不标类型');
ok(home.accountType('') === '', 'B7 空值无类型');
ok(home.accountTag('13812345678') === '手机号' && home.accountTag('a@b.cn') === '邮箱' && home.accountTag('wxid_1') === '', 'B8 类型标签文案');
ok(home.maskAccount('13812345678') === '138****5678', 'B9 手机号脱敏 138****5678');
ok(home.maskAccount('138 1234 5678') === '138****5678', 'B10 带空格手机号脱敏');
ok(home.maskAccount('138-1234-5678') === '138****5678', 'B11 带横线手机号脱敏');
ok(home.maskAccount('lin.fang@qq.com') === 'lin.fang@qq.com', 'B12 邮箱不脱敏');
ok(home.maskAccount('wxid_abc123') === 'wxid_abc123', 'B13 微信号不脱敏');
ok(home.maskAccount('qdlinfang88') === 'qdlinfang88', 'B14 宽带账号不脱敏');
ok(home.maskAccount('1381234567') === '1381234567', 'B15 10 位数字不脱敏（非手机号）');
ok(home.maskAccount('23812345678') === '23812345678', 'B16 非 1 开头 11 位不脱敏');

// ---------- 3. 平台登录提示 ----------
ok(home.accountHint('腾讯视频').indexOf('微信') >= 0, 'C1 腾讯视频提示');
ok(home.accountHint('特来电').indexOf('充电卡号') >= 0, 'C2 充电平台提示');
ok(home.accountHint('特来电').indexOf('手机号') >= 0, 'C2b 充电平台提示手机号登录');
ok(home.accountHint('iCloud').indexOf('Apple ID') >= 0, 'C3 iCloud 提示');
ok(home.accountHint('百度网盘').indexOf('邮箱') >= 0, 'C4 网盘提示');
ok(home.accountHint('中石化').indexOf('加油') >= 0, 'C5 加油卡提示');
ok(home.accountHint('微信 ETC').indexOf('卡号') >= 0, 'C6 ETC 提示');
ok(home.accountHint('中国电信').indexOf('宽带') >= 0, 'C7 宽带提示');
ok(home.accountHint('') === '', 'C8 未填平台不占位');
ok(home.accountHint('某某银行') === '', 'C9 未命中规则不占位');

// ---------- 4. 红线 ----------
ok(home.checkAccountRedline('lin.fang@qq.com') === null, 'D1 正常邮箱通过');
ok(home.checkAccountRedline('pinpin@qq.com') === null, 'D2 含 pin 子串的邮箱不误伤');
ok(home.checkAccountRedline('wx_13812345678') === null, 'D3 正常微信号通过');
ok(home.checkAccountRedline('密码123') && home.checkAccountRedline('密码123').code === 'ACCOUNT_REDLINE', 'D4 含密码拒绝');
ok(home.checkAccountRedline('验证码 8899') && home.checkAccountRedline('验证码 8899').code === 'ACCOUNT_REDLINE', 'D5 含验证码拒绝');
ok(!!home.checkAccountRedline('CVV'), 'D6 含 cvv 拒绝');

// ---------- 5. 最近用过 ----------
const recentSrc = [
  { id: 1, type: 'info', account: '13812345678', ownerId: 'u1', updatedAt: '2026-12-30T10:00:00Z' },
  { id: 2, type: 'info', account: '138 1234 5678', ownerId: 'u1', updatedAt: '2026-12-29T10:00:00Z' },
  { id: 3, type: 'info', account: 'lin.fang@qq.com', ownerId: 'u1', updatedAt: '2026-12-31T09:00:00Z' },
  { id: 4, type: 'info', account: '13900008888', ownerId: 'u1', updatedAt: '2026-12-28T09:00:00Z' },
  { id: 5, type: 'info', account: '13700007777', ownerId: 'u1', updatedAt: '2026-12-27T09:00:00Z' },
  { id: 6, type: 'info', account: '13600006666', ownerId: 'u2', updatedAt: '2026-12-31T12:00:00Z' },
  { id: 7, type: 'item', account: '13500005555', ownerId: 'u1', updatedAt: '2026-12-31T13:00:00Z' },
  { id: 8, type: 'info', account: '', ownerId: 'u1', updatedAt: '2026-12-31T14:00:00Z' },
];
const rec = home.recentAccounts(recentSrc, 'u1', 3);
ok(rec.length === 3, 'E1 最多 3 个', rec);
ok(rec[0].raw === 'lin.fang@qq.com' && rec[0].masked === 'lin.fang@qq.com', 'E2 按更新时间倒序第 1 个（邮箱不脱敏）', rec[0]);
ok(rec[1].raw === '13812345678' && rec[1].masked === '138****5678', 'E3 第 2 个手机号脱敏、空格变体去重', rec[1]);
ok(rec[2].raw === '13900008888', 'E4 第 3 个截断到 3 个', rec[2]);
ok(rec.every((x) => x.raw.indexOf('136') !== 0 && x.raw.indexOf('135') !== 0), 'E5 不含他人记录和物品记录');
ok(home.recentAccounts(recentSrc, 'u1', 3).every((x) => x.masked.indexOf('****') >= 0 || x.masked.indexOf('@') >= 0), 'E6 chips 展示全部脱敏');

// ---------- 6. 同名判断（标题 + 类型 + 平台 + 账号） ----------
const pool = [
  { id: 101, title: '视频会员', type: 'info', issuer: '腾讯视频', account: '13812345678', canEdit: true },
  { id: 102, title: '视频会员', type: 'info', issuer: '腾讯视频', account: '13900008888', canEdit: true },
  { id: 103, title: '特来电账号', type: 'info', issuer: '特来电', account: '', canEdit: true },
];
ok(home.findSameTitle('视频会员', pool, 'info', '腾讯视频', '13812345678').id === 101, 'F1 同平台同账号 → 同名');
ok(home.findSameTitle('视频会员', pool, 'info', '腾讯视频', '138-1234-5678').id === 101, 'F2 横线/空格归一化后同账号 → 同名');
ok(home.findSameTitle('视频会员', pool, 'info', '腾讯视频', '13900008888').id === 102, 'F3 同平台不同账号 → 命中各自账号');
ok(home.findSameTitle('视频会员', pool, 'info', '腾讯视频', '13600006666') === null, 'F4 同平台第三个新账号 → 不算同名');
ok(home.findSameTitle('特来电账号', pool, 'info', '特来电', '13812345678').id === 103, 'F5 老记录未填账号 + 新记录填账号 → 仍算同名');
ok(home.findSameTitle('视频会员', pool, 'info', '腾讯视频', '').id === 101, 'F6 新记录未填账号 → 仍算同名');
ok(home.findSameTitle('视频会员', pool, 'info', '爱奇艺', '13812345678') === null, 'F7 不同平台不算同名');
const pool2 = pool.concat([{ id: 104, title: '视频会员', type: 'item', canEdit: true }]);
ok(home.findSameTitle('视频会员', pool2, 'item', '', '13812345678').id === 104, 'F8 物品同名只看物品（账号维度仅信息类生效）');

// ---------- 7. 数据层：创建 / 读取 / 截断 / 隐藏清残留 ----------
let cardId = 0;
store.create({ title: '视频会员', type: 'info', category: '卡券', issuer: '腾讯视频', account: '13812345678', value: '2027-03-01', location: '', space: '其他' }).then(function (r) {
  ok(!r.error && r.data && r.data.account === '13812345678', 'G1 create 返回 account', r && r.data);
  cardId = r.data.id;
  const row = tableData.home_items.find((x) => x.id === cardId);
  ok(row && row.account === '13812345678', 'G2 落库 account 列', row);
  // 物品不写 account
  return store.create({ title: '冬季手套', type: 'item', category: '衣物', location: '玄关', space: '玄关', account: '13812345678' });
}).then(function (r2) {
  const row = tableData.home_items.find((x) => x.title === '冬季手套');
  ok(!r2.error && !row.account, 'G3 物品不写 account 列', row);
  // 证件（不露出）就算传了 account 也不落库
  return store.create({ title: '身份证号', type: 'info', category: '证件', issuer: '', account: '13812345678', value: '', location: '', space: '其他' });
}).then(function (r3) {
  const row = tableData.home_items.find((x) => x.title === '身份证号');
  ok(!r3.error && row.account === '', 'G4 证件类 account 强制置空', row);
  // 账号分类 + 平台 + 标题账号
  return store.create({ title: '特来电账号', type: 'info', category: '账号', issuer: '特来电', account: '13800001111', value: '', location: '', space: '其他' });
}).then(function (r4) {
  const row = tableData.home_items.find((x) => x.title === '特来电账号');
  ok(!r4.error && row.account === '13800001111', 'G5 充电平台账号落库', row);
  // 超长截断 40
  return store.create({ title: '长账号会员', type: 'info', category: '卡券', issuer: '', account: 'a'.repeat(60), value: '', location: '', space: '其他' });
}).then(function (r5) {
  const row = tableData.home_items.find((x) => x.title === '长账号会员');
  ok(!r5.error && row.account.length === 40, 'G6 account 截断 40 字', row && row.account && row.account.length);
  // 红线拦截
  return store.create({ title: '红线会员', type: 'info', category: '卡券', issuer: '', account: '我的密码123', value: '', location: '', space: '其他' });
}).then(function (r6) {
  ok(!!r6.error && r6.error.code === 'ACCOUNT_REDLINE', 'G7 create 命中红线拒绝', r6 && r6.error);
  ok(!tableData.home_items.some((x) => x.title === '红线会员'), 'G7b 红线未落库');
  // update 改账号 → 历史脱敏
  return store.update(cardId, { account: '13900008888' });
}).then(function (r7) {
  ok(!r7.error && r7.data && r7.data.account === '13900008888', 'G8 update 改账号', r7 && r7.data);
  const hist = tableData.home_item_history.filter((h) => h.item_id === cardId && h.action === 'edit');
  const last = hist[hist.length - 1];
  ok(!!last && last.to_value === '平台账号：138****5678 → 139****8888', 'G9 历史只记脱敏账号', last);
  ok(JSON.stringify(hist).indexOf('13812345678') < 0 && JSON.stringify(hist).indexOf('13900008888') < 0, 'G9b 历史不含完整手机号');
  // update 红线
  return store.update(cardId, { account: '验证码 1234' });
}).then(function (r8) {
  ok(!!r8.error && r8.error.code === 'ACCOUNT_REDLINE', 'G10 update 红线拒绝', r8 && r8.error);
  const row = tableData.home_items.find((x) => x.id === cardId);
  ok(row.account === '13900008888', 'G10b 红线未改动原值', row.account);
  // 改分类为证件（不带 account 字段）→ 自动清空 + 历史记「→ 空」
  return store.update(cardId, { category: '证件' });
}).then(function (r9) {
  ok(!r9.error, 'G11 改分类 update 成功', r9 && r9.error);
  const row = tableData.home_items.find((x) => x.id === cardId);
  ok(row.account === '', 'G11b 露出条件失效后 account 自动清空', row.account);
  const hist = tableData.home_item_history.filter((h) => h.item_id === cardId && h.action === 'edit');
  const last = hist[hist.length - 1];
  ok(!!last && last.to_value.indexOf('平台账号：139****8888 → 空') >= 0, 'G11c 历史记清空（脱敏）', last);
  // 改回卡券 + updateLocked 写 account（同名更新白名单）
  return store.updateLocked(cardId, { category: '卡券', account: 'lin.fang@qq.com' });
}).then(function (r10) {
  ok(!r10.error && r10.data && r10.data.account === 'lin.fang@qq.com', 'G12 updateLocked 白名单含 account', r10 && r10.data);
  // 搜索不命中 account
  const items = tableData.home_items.map((row) => home._rowToItem(row, 'u1'));
  const hitAcc = store.search('lin.fang', items).data;
  ok(hitAcc.length === 0, 'G13 搜索不命中平台账号', hitAcc.map((x) => x.title));
  const hitIss = store.search('腾讯', items).data;
  ok(hitIss.some((x) => x.title === '视频会员'), 'G13b 平台仍可被搜索');
  const hitTitle = store.search('特来电', items).data;
  ok(hitTitle.some((x) => x.title === '特来电账号'), 'G13c 标题 / 平台命中正常');
  // rowToItem 映射
  const mapped = home._rowToItem({ id: 1, type: 'info', title: 'x', account: '13812345678' }, 'u1');
  ok(mapped.account === '13812345678', 'G14 rowToItem 读取 account');
  const mappedItem = home._rowToItem({ id: 2, type: 'item', title: 'y', account: '13812345678' }, 'u1');
  ok(mappedItem.account === '', 'G15 物品行不读 account');
  // 云库未迁移列：create / update 降级
  sim.noAccountCol = true;
  return store.create({ title: '降级会员', type: 'info', category: '卡券', issuer: '爱奇艺', account: '13812345678', value: '', location: '', space: '其他' });
}).then(function (r11) {
  sim.noAccountCol = false;
  ok(!r11.error && r11.data && r11.data.title === '降级会员', 'G16 未迁移列 create 降级成功', r11 && r11.error);
  const row = tableData.home_items.find((x) => x.title === '降级会员');
  ok(row && row.account === undefined, 'G16b 降级行不写 account 列', row);
  ok(r11.data && r11.data.account === '', 'G16c 降级后读回空串');
  sim.noAccountCol = true;
  return store.update(r11.data.id, { account: '13900009999' });
}).then(function (r12) {
  sim.noAccountCol = false;
  ok(!r12.error && r12.data && r12.data.title === '降级会员', 'G17 未迁移列 update 降级成功', r12 && r12.error);
}).then(function () {
  // G18-G20 回收站：软删保留 account 原文，回收站列表可读出，恢复后仍在（家藏走通用软删链路）
  return store.create({ title: '回收站会员', type: 'info', category: '卡券', issuer: '腾讯视频', account: '13812345678', value: '', location: '', space: '其他' });
}).then(function (r13) {
  const id = r13.data && r13.data.id;
  return store.remove(id).then(function (rm) {
    const row = tableData.home_items.find((x) => x.id === id);
    ok(!rm.error && row && Number(row.deleted_at) > 0, 'G18 软删写入 deleted_at', row && row.deleted_at);
    ok(row && row.account === '13812345678', 'G18b 软删保留 account 原文', row && row.account);
    return store.listDeleted().then(function (ld) {
      const dl = (ld.data || []).find((x) => String(x.id) === String(id));
      ok(!!dl && dl.account === '13812345678', 'G19 回收站列表保留 account', dl && dl.account);
      return store.restore(id).then(function (rs) {
        const r = tableData.home_items.find((x) => String(x.id) === String(id));
        ok(!rs.error && r && Number(r.deleted_at) === 0, 'G20 恢复清 deleted_at', rs && rs.error);
        ok(r && r.account === '13812345678', 'G20b 恢复后平台账号仍在', r && r.account);
      });
    });
  });
}).then(function () {
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('ERROR', e && e.stack || e);
  process.exit(1);
});
