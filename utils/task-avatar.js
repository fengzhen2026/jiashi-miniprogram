// 任务卡负责人头像映射（首页 / 跟进 / 清单共用）。
// 正式模式：优先 assigneeId → member.id，改名或重名都不会错配；
// 演示模式：任务只有 assignee 字符串，回落到 name → member.name。
// 找不到成员（自由输入的历史名字 / 云端成员表未就绪）时，不返回 null，
// 而是回落到固定中性色 + 负责人姓名首字，保证头像永不消失、只有文字。
// 取色不做姓名哈希：避免「妈妈/朵朵」撞色，也不改变 cloud-store 的 id 哈希配色。
const FALLBACK_COLOR = '#98a2b3';

function of(members, task, failed) {
  const list = members || [];
  let m = null;
  if (task.assigneeId) {
    m = list.filter(function (x) { return x.id === task.assigneeId; })[0];
  }
  if (!m && task.assignee) {
    m = list.filter(function (x) { return x.name === task.assignee; })[0];
  }
  // 匹配失败：固定中性色块 + 姓名首字，永不退化为纯文字。
  if (!m) {
    return {
      key: '',
      color: FALLBACK_COLOR,
      initial: (task.assignee || '').charAt(0) || '人',
      avatarUrl: '',
    };
  }
  const key = m.avatarKey || m.avatarUrl || '';
  return {
    key: key,
    color: m.color || FALLBACK_COLOR,
    initial: (m.name || '').charAt(0) || (task.assignee || '').charAt(0) || '人',
    // 已判定失败的签名 URL 不再重试，避免每次 onShow 重拉后裂图重现。
    avatarUrl: (key && failed && failed[key]) ? '' : (m.avatarUrl || ''),
  };
}

module.exports = { of: of };
