// 家序 · 数据层门面（双轨并存）
// 演示模式 → utils/local-store.js：本地 demo_* 示例数据，免登录、退出即清空。
// 正式模式 → utils/cloud-store.js：云端数据，需登录并加入家庭。
// 页面统一 require 本门面；对外契约对齐云版 Promise 风格：
//   createTaskStore() 返回对象，其 list/create/update/remove/addLog 均返回 Promise<{data,error}>；
//   listMembers() / listMemory() / findSimilar() 均返回 Promise<数组>；
//   dueTextOf / nextDueAt / sortByDue / groupByDue / guardError / getFamilyContext / 模式状态为同步工具。
// 模式、引导、迁移状态属「设备本地状态」，恒由 local-store 管理，不随云端账号迁移。

const localStore = require('./local-store');
const cloudStore = require('./cloud-store');
const config = require('./config');

// 回退开关：DEMO_MODE_ENABLED=false 时一切请求走正式（云端）路径，无需回滚数据层。
function isDemo() {
  return !!config.DEMO_MODE_ENABLED && localStore.isDemoMode();
}
function backend() {
  return isDemo() ? localStore : cloudStore;
}

// 任务 store 的方法清单（local/cloud 两版签名一致）。
// 页面在模块加载时缓存 createTaskStore() 结果，而模式在 onboarding 时才确定；
// 若直接返回 backend().createTaskStore()，缓存会绑死当时模式，切演示/正式后静默走错后端。
// 因此这里返回按调用时分发的包装：每次方法调用都按当前模式取实例。
const TASK_STORE_METHODS = [
  'list', 'create', 'update', 'remove', 'addLog',
  'listDeleted', 'restore', 'purge', 'purgeExpired',
];
function createTaskStore() {
  let mode = null;
  let inst = null;
  const ensure = function () {
    const cur = isDemo() ? 'demo' : 'live';
    if (!inst || mode !== cur) {
      inst = backend().createTaskStore();
      mode = cur;
    }
    return inst;
  };
  const wrapper = {};
  TASK_STORE_METHODS.forEach(function (m) {
    wrapper[m] = function () {
      const target = ensure();
      return target[m].apply(target, arguments);
    };
  });
  return wrapper;
}

// ---------- 模式 / 引导 / 迁移（设备本地状态，恒走 local-store）----------
function currentMode() { return isDemo() ? 'demo' : 'live'; }
function isDemoMode() { return isDemo(); }
function setMode(mode) { localStore.setMode(mode); }
function keys() { return localStore.keys(); }
function isOnboarded() { return localStore.isOnboarded(); }
function markOnboarded() { localStore.markOnboarded(); }
function guideState() { return localStore.guideState(); }
function markGuideDone() { localStore.markGuideDone(); }
// 所在城市属设备本地状态（演示/正式共用同一份），不随云端账号迁移。
function getCity() { return localStore.getCity(); }
function setCity(city) { return localStore.setCity(city); }
function resetGuide() { localStore.resetGuide(); }
function seedDemo() { localStore.seedDemo(); }
function clearDemo() { localStore.clearDemo(); }
// 演示数据去留：内置示例（seed）与用户自建可区分，退出时可选择保留自建部分。
function countUserTasks() { return localStore.countUserTasks(); }
function extractUserTasks() { return localStore.extractUserTasks(); }
function getPendingImport() { return localStore.getPendingImport(); }
function savePendingImport(list) { return localStore.savePendingImport(list); }
function clearPendingImport() { localStore.clearPendingImport(); }
function migrationV2() { return localStore.migrationV2(); }
function markMigrationDone() { localStore.markMigrationDone(); }
function applyMigration(selected) { localStore.applyMigration(selected); }

// 仅作用于设备本地存储（演示空间 / 历史本地数据），不触碰云端。
function resetAll() { return localStore.resetAll(); }

// ---------- 数据读写（按模式委托，统一 Promise 契约）----------
// createTaskStore 见上方按调用时分发的实现；此处不再重复声明，避免函数提升覆盖包装版。

function listMembers() {
  return isDemo() ? Promise.resolve(localStore.listMembers()) : cloudStore.listMembers();
}
// 家庭页专用：{data, error} 形态，空态与失败态可区分。
function listMembersDetail() {
  if (isDemo()) {
    return Promise.resolve(localStore.listMembers()).then(function (list) {
      return { data: Array.isArray(list) ? list : [], error: null };
    });
  }
  return cloudStore.listMembersDetail();
}
function listMemory() {
  return isDemo() ? Promise.resolve(localStore.listMemory()) : cloudStore.listMemory();
}
function deleteMemory(id) {
  return isDemo() ? Promise.resolve(localStore.deleteMemory(id)) : cloudStore.deleteMemory(id);
}
function findSimilar(title, dueAt) {
  return isDemo() ? Promise.resolve(localStore.findSimilar(title, dueAt)) : cloudStore.findSimilar(title, dueAt);
}
// 名字 → 真实成员 uid；演示模式下按本地成员表同名匹配。
function findMemberByName(name) {
  if (!isDemo()) return cloudStore.findMemberByName(name);
  const hit = (localStore.listMembers() || []).filter(function (m) {
    return m.name === name;
  })[0];
  return Promise.resolve(hit ? hit.id : '');
}
function addMemory(kind, name, detail) {
  if (isDemo()) {
    return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式不保存记忆' } });
  }
  return cloudStore.addMemory(kind, name, detail);
}
// 修改「家人怎么称呼我」；演示模式无真实身份，不落库。
function updateMyName(name) {
  if (isDemo()) {
    return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式的称呼不可修改' } });
  }
  return cloudStore.updateMyName(name);
}
// 修改「我的头像」；演示模式无真实身份，不落库。
function updateMyAvatar(dataUrl) {
  if (isDemo()) {
    return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式的头像不可修改' } });
  }
  return cloudStore.updateMyAvatar(dataUrl);
}
// 换头像主入口：云存储优先，不通则回落 base64（细节在 cloud-store 内）。
function uploadMyAvatar(tempPath) {
  if (isDemo()) {
    return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式的头像不可修改' } });
  }
  return cloudStore.uploadMyAvatar(tempPath);
}
function clearMyAvatar() {
  if (isDemo()) {
    return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式的头像不可修改' } });
  }
  return cloudStore.clearMyAvatar();
}

// ---------- 身份 / 家庭（正式模式委托云端；演示模式安全降级）----------
// 中性上下文，不含任何演示人设名；供 family 等页读取 meName 时使用。
const DEMO_CTX = { familyId: 'demo', familyName: '演示', meId: 'demo-me', meName: '我' };
function demoReject() {
  return Promise.resolve({ data: null, error: { code: 'DEMO_MODE', message: '演示模式无需登录' } });
}
function getSession() {
  return isDemo() ? Promise.resolve(null) : cloudStore.getSession();
}
function takeLoginGuard() {
  return isDemo() ? false : (typeof cloudStore.takeLoginGuard === 'function' ? cloudStore.takeLoginGuard() : false);
}
function getFamilyContext() {
  return isDemo() ? Object.assign({}, DEMO_CTX) : cloudStore.getFamilyContext();
}
function setFamilyContext(ctx) { if (!isDemo()) cloudStore.setFamilyContext(ctx); }
function clearFamilyContext() { if (!isDemo()) cloudStore.clearFamilyContext(); }
function createFamily(name, inviteCode, display) {
  return isDemo() ? demoReject() : cloudStore.createFamily(name, inviteCode, display);
}
function joinFamily(inviteCode, displayName) {
  return isDemo() ? demoReject() : cloudStore.joinFamily(inviteCode, displayName);
}
function addGuestMember(name) {
  return isDemo() ? demoReject() : cloudStore.addGuestMember(name);
}
function removeGuestMember(memberRowId) {
  return isDemo() ? demoReject() : cloudStore.removeGuestMember(memberRowId);
}
function claimGuestMember(memberRowId, targetOwnerId) {
  return isDemo() ? demoReject() : cloudStore.claimGuestMember(memberRowId, targetOwnerId);
}
function renameGuestMember(memberRowId, newName) {
  return isDemo() ? demoReject() : cloudStore.renameGuestMember(memberRowId, newName);
}
function getInviteInfo(inviteCode) {
  return isDemo() ? demoReject() : cloudStore.getInviteInfo(inviteCode);
}
function countAssigneeTasks(assigneeId) {
  if (isDemo()) return Promise.resolve({ data: 0, error: null });
  return typeof cloudStore.countAssigneeTasks === 'function'
    ? cloudStore.countAssigneeTasks(assigneeId) : Promise.resolve({ data: 0, error: null });
}
function isVirtualOwnerId(id) {
  return typeof cloudStore.isVirtualOwnerId === 'function' ? cloudStore.isVirtualOwnerId(id) : String(id || '').indexOf('guest_') === 0;
}
function getInviteCode() {
  if (isDemo()) {
    const ctx = getFamilyContext() || {};
    return Promise.resolve(ctx.inviteCode || '');
  }
  return cloudStore.getInviteCode();
}
// 重置邀请码（仅创建者）：演示模式降级拒绝。
function regenerateInviteCode() {
  return isDemo() ? demoReject() : cloudStore.regenerateInviteCode();
}
function restoreFamily() {
  return isDemo() ? demoReject() : cloudStore.restoreFamily();
}
function getFamilyList() {
  return isDemo() ? [Object.assign({}, DEMO_CTX, { displayName: '我', role: '管理员', memberCount: 1 })] : cloudStore.getFamilyList();
}
function getFamilyEpoch() {
  return isDemo() ? 0 : (typeof cloudStore.getFamilyEpoch === 'function' ? cloudStore.getFamilyEpoch() : 0);
}
function switchFamily(familyId) {
  return isDemo() ? demoReject() : cloudStore.switchFamily(familyId);
}
function renameFamily(newName, familyIcon) {
  return isDemo() ? demoReject() : cloudStore.renameFamily(newName, familyIcon);
}
function setFamilyIcon(icon) {
  return isDemo() ? demoReject() : cloudStore.setFamilyIcon(icon);
}

// 演示模式下「退出」等价退出演示：清 demo_* 并切回 live，引导卡保留。
// 注意：调用方需在调用前捕获 isDemoMode()，因为 clearDemo() 会把模式切回 live。
function signOut() {
  if (isDemo()) {
    localStore.clearDemo();
    // 退出演示后引导卡仍在：完成锚点是「第一条真实事务」，不是「点过二选一」。
    localStore.resetGuide();
    return Promise.resolve({ data: { mode: 'live' }, error: null });
  }
  return cloudStore.signOut();
}

// 关键降级：演示模式绝不因 NO_SESSION / NO_FAMILY 把用户 reLaunch 到登录页。
function guardError(err) {
  return isDemo() ? false : cloudStore.guardError(err);
}

// ---------- 纯工具（与存储无关，恒取本地实现）----------
const dueTextOf = localStore.dueTextOf;
const nextDueAt = localStore.nextDueAt;
const sortByDue = localStore.sortByDue;
const groupByDue = localStore.groupByDue;

module.exports = {
  // 数据
  createTaskStore,
  listMembers,
  listMembersDetail,
  isVirtualOwnerId,
  addGuestMember,
  removeGuestMember,
  renameGuestMember,
  claimGuestMember,
  getInviteInfo,
  getInviteCode,
  regenerateInviteCode,
  countAssigneeTasks,
  listMemory,
  deleteMemory,
  findSimilar,
  findMemberByName,
  addMemory,
  updateMyName,
  updateMyAvatar,
  uploadMyAvatar,
  clearMyAvatar,
  resetAll,
  // 模式 / 引导 / 迁移
  currentMode,
  isDemoMode,
  setMode,
  keys,
  isOnboarded,
  markOnboarded,
  guideState,
  markGuideDone,
  resetGuide,
  getCity,
  setCity,
  seedDemo,
  clearDemo,
  countUserTasks,
  extractUserTasks,
  getPendingImport,
  savePendingImport,
  clearPendingImport,
  migrationV2,
  markMigrationDone,
  applyMigration,
  // 身份 / 家庭
  getSession,
  takeLoginGuard,
  getFamilyContext,
  setFamilyContext,
  clearFamilyContext,
  createFamily,
  joinFamily,
  restoreFamily,
  getFamilyList,
  getFamilyEpoch,
  switchFamily,
  renameFamily,
  setFamilyIcon,
  signOut,
  guardError,
  // 纯工具
  dueTextOf,
  nextDueAt,
  sortByDue,
  groupByDue,
};
