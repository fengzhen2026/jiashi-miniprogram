/**
 * 云函数 syncPlan — 同步/取消提醒计划到云开发集合 remind_plans
 *
 * 入参 event:
 *   action: 'upsert' | 'cancel' | 'cancelTask'
 *   plans:  [{ taskId, levelIndex, openid, thing, dueAt, pushAt, ... }]  (upsert)
 *   taskId: string                                                       (cancelTask)
 *
 * 幂等：以 taskId#levelIndex 为业务键，存在则更新 pushAt/thing/status=pending，
 * 不存在则新增。已 sent 的计划不回退（避免重复推送）。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;
const COLLECTION = 'remind_plans';

function planKey(p) { return String(p.taskId) + '#' + p.levelIndex; }

exports.main = async (event) => {
  const action = event.action || 'upsert';
  try {
    if (action === 'upsert') {
      const plans = Array.isArray(event.plans) ? event.plans : [];
      const results = [];
      for (const p of plans) {
        if (!p || !p.taskId || !p.openid) continue;
        const key = planKey(p);
        const query = db.collection(COLLECTION).where({ _planKey: key });
        const found = await query.get();
        const doc = {
          _planKey: key,
          taskId: String(p.taskId),
          levelIndex: p.levelIndex || 0,
          openid: p.openid,
          thing: p.thing || '家庭待办',
          dueAt: p.dueAt || 0,
          pushAt: p.pushAt || 0,
          status: 'pending',
          createdAt: p.createdAt || Date.now(),
          updatedAt: Date.now(),
          sentAt: 0,
          failCount: 0
        };
        if (found.data && found.data.length) {
          const old = found.data[0];
          // 已发送的计划不回退为 pending（避免改期导致重复推送）
          if (old.status === 'sent') {
            results.push({ key, action: 'skip-sent' });
            continue;
          }
          await db.collection(COLLECTION).doc(old._id).update({
            data: {
              thing: doc.thing, dueAt: doc.dueAt, pushAt: doc.pushAt,
              status: 'pending', updatedAt: doc.updatedAt
            }
          });
          results.push({ key, action: 'updated' });
        } else {
          await db.collection(COLLECTION).add({ data: doc });
          results.push({ key, action: 'created' });
        }
      }
      return { ok: true, results };
    }

    if (action === 'cancelTask' || action === 'cancel') {
      const taskId = String(event.taskId || '');
      if (!taskId) return { ok: false, error: 'missing taskId' };
      const r = await db.collection(COLLECTION).where({ taskId: taskId }).update({
        data: { status: 'cancelled', updatedAt: Date.now() }
      });
      return { ok: true, cancelled: (r.stats && r.stats.updated) || 0 };
    }

    return { ok: false, error: 'unknown action: ' + action };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
};
