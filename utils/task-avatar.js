// 任务卡负责人头像映射（首页 / 跟进 / 清单共用）。
// 正式模式：优先 assigneeId → member.id，改名或重名都不会错配；
// 演示模式：任务只有 assignee 字符串，回落到 name → member.name。
// 找不到成员（自由输入的历史名字）时返回 null，渲染层只显示文字，不报错。
function of(members, task, failed) {
  const list = members || [];
  let m = null;
  if (task.assigneeId) {
    m = list.filter(function (x) { return x.id === task.assigneeId; })[0];
  }
  if (!m && task.assignee) {
    m = list.filter(function (x) { return x.name === task.assignee; })[0];
  }
  if (!m) return null;
  const key = m.avatarKey || m.avatarUrl || '';
  return {
    key: key,
    color: m.color || '#98a2b3',
    initial: (m.name || '').charAt(0) || '人',
    // 已判定失败的签名 URL 不再重试，避免每次 onShow 重拉后裂图重现。
    avatarUrl: (key && failed && failed[key]) ? '' : (m.avatarUrl || ''),
  };
}

module.exports = { of: of };
