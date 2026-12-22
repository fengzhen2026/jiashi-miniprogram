/**
 * 云函数 sendRemind — 定时扫描到点提醒 + 云调用发送订阅消息
 *
 * 触发：config.json 定时器，每 5 分钟一次（北京时间）。
 * 流程：
 *   1. 扫描 remind_plans 中 status=pending 且 pushAt<=now 且未过期（pushAt>now-24h）的计划
 *   2. 幂等：逐条加分布式锁（status='sending'），防止并发重复推送
 *   3. 云调用 subscribeMessage.send（免 AppSecret，云调用直接发）
 *   4. 成功 → status=sent + sentAt；失败 → status=pending + failCount++（>3 次标记 failed）
 *   5. 推送内容脱敏已在前端 buildPlans 时完成（thing 字段），此处直接使用
 *
 * 订阅消息模板字段（用户勾选）：
 *   thing1 = 事项主题（脱敏标题）
 *   time2  = 事项时间
 *   phrase3 = 任务状态
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const COLLECTION = 'remind_plans';
const TEMPLATE_ID = '79x8aj_I1y4SnPvyMZCmbl86nEJsUQ_3A1YbBLA4F6Q';
const PAGE = 'pages/detail/detail';       // 点击卡片跳转
const MAX_FAIL = 3;                        // 失败重试上限
const EXPIRE_MS = 24 * 3600 * 1000;        // 超过 24h 的计划不再推送

function formatTime(ts) {
  if (!ts) return '待定';
  const d = new Date(ts + 8 * 3600 * 1000); // 北京时间
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

exports.main = async (event, context) => {
  const now = Date.now();
  const stats = { scanned: 0, sent: 0, failed: 0, skipped: 0, errors: [] };

  try {
    // 1. 扫描到点计划：pending + pushAt<=now + pushAt>now-24h
    const res = await db.collection(COLLECTION)
      .where({
        status: 'pending',
        pushAt: _.lte(now).and(_.gt(now - EXPIRE_MS))
      })
      .limit(100)
      .get();
    const plans = res.data || [];
    stats.scanned = plans.length;

    // 2. 逐条处理
    for (const p of plans) {
      try {
        // 幂等锁：CAS 将 pending→sending，只有抢到的实例继续
        const lock = await db.collection(COLLECTION).where({
          _id: p._id, status: 'pending'
        }).update({ data: { status: 'sending', lockedAt: now } });
        if (!lock.stats || !lock.stats.updated) {
          stats.skipped++;  // 其他实例已抢到
          continue;
        }

        // 3. 云调用发送订阅消息
        const sendResult = await cloud.openapi.subscribeMessage.send({
          touser: p.openid,
          templateId: TEMPLATE_ID,
          page: PAGE + '?id=' + encodeURIComponent(String(p.taskId)),
          data: {
            thing1: { value: String(p.thing || '家庭待办').slice(0, 20) },
            time2: { value: formatTime(p.dueAt || p.pushAt) },
            phrase3: { value: '待处理' }
          },
          miniprogramState: 'formal'  // 正式版推送；开发版联调时临时改回 'developer'
        });

        if (sendResult && (sendResult.errCode === 0 || sendResult.errcode === 0)) {
          await db.collection(COLLECTION).doc(p._id).update({
            data: { status: 'sent', sentAt: Date.now(), updatedAt: Date.now() }
          });
          stats.sent++;
        } else {
          throw new Error('send returned: ' + JSON.stringify(sendResult));
        }
      } catch (e) {
        // 发送失败：释放锁并累加失败次数
        const failCount = (p.failCount || 0) + 1;
        const nextStatus = failCount >= MAX_FAIL ? 'failed' : 'pending';
        await db.collection(COLLECTION).doc(p._id).update({
          data: { status: nextStatus, failCount: failCount, updatedAt: Date.now() }
        });
        stats.failed++;
        stats.errors.push({ taskId: p.taskId, error: e.message || String(e) });
      }
    }
  } catch (e) {
    stats.errors.push({ stage: 'scan', error: e.message || String(e) });
  }

  return stats;
};
