// 微信云开发云函数：违规申诉与限制管理。申诉按实际信用变更回退，重复处理幂等。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { USERS: 'users', RULES: 'rules', VIOLATIONS: 'violations', LOGS: 'operationLogs' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error { constructor(code, message) { super(message); this.code = code } }
function getOpenid() { return cloud.getWXContext().OPENID || '' }
async function getAdmin(openid) {
  if (!openid) return null
  try {
    const res = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const u = res.data[0]
    return u && (u.role === 'admin' || u.role === 'super_admin') ? u : null
  } catch (e) { return null }
}
async function writeLog(openid, action, detail) {
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}
async function getRules() {
  const defaults = { blacklistDays: 7, noShowLimit: 3 }
  try {
    const res = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
    return res.data.length ? Object.assign(defaults, res.data[0]) : defaults
  } catch (e) { return defaults }
}

exports.main = async (event) => {
  try {
    event = event || {}
    const openid = getOpenid()
    const admin = await getAdmin(openid)
    if (!admin) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const action = event.action || 'list'

    if (action === 'list') {
      const [vRes, uRes] = await Promise.all([
        db.collection(COL.VIOLATIONS).orderBy('createdAt', 'desc').limit(100).get(),
        db.collection(COL.USERS).where({ blacklisted: true }).limit(100).get()
      ])
      return ok({ violations: vRes.data || [], blacklist: uRes.data || [] })
    }

    if (action === 'handle') {
      const now = Date.now()
      const res = await db.collection(COL.VIOLATIONS).doc(event.violationId || '').get().catch(() => null)
      if (!res || !res.data) return fail('NOT_FOUND', '违规记录不存在')
      const v = res.data
      if (v.handled) return ok({ handled: true, idempotent: true })
      const rules = await getRules()
      const transaction = await db.startTransaction()
      let restored = { credit: 0, noShowCount: 0 }
      try {
        const changed = await transaction.collection(COL.VIOLATIONS)
          .where({ _id: v._id, handled: false })
          .update({ data: { handled: true, handledBy: String(openid).slice(-8), handledAt: now, appealResult: 'approved' } })
        if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '该申诉已处理，请勿重复操作')
        const uRes = await transaction.collection(COL.USERS).where({ openid: v.openid }).limit(1).get()
        if (uRes.data.length) {
          const u = uRes.data[0]
          const creditDelta = Number.isFinite(Number(v.creditDelta))
            ? Number(v.creditDelta) : (v.type === 'no_show' ? -10 : 0)
          const noShowDelta = Number.isFinite(Number(v.noShowDelta))
            ? Number(v.noShowDelta) : (v.type === 'no_show' ? 1 : 0)
          const patch = {}
          if (creditDelta) {
            restored.credit = -creditDelta
            patch.credit = Math.min(100, Math.max(0, Number(u.credit == null ? 100 : u.credit) - creditDelta))
          }
          if (noShowDelta) {
            restored.noShowCount = noShowDelta
            patch.noShowCount = Math.max(0, Number(u.noShowCount || 0) - noShowDelta)
          }
          if (v.blacklistApplied && patch.noShowCount < Number(rules.noShowLimit || 3)) {
            patch.blacklisted = false
            patch.blacklistUntil = 0
          }
          if (Object.keys(patch).length) await transaction.collection(COL.USERS).doc(u._id).update({ data: patch })
        }
        await transaction.commit()
      } catch (err) {
        await transaction.rollback().catch(() => {})
        throw err
      }
      await writeLog(openid, '违规申诉通过', {
        violationId: v._id, reservationId: v.reservationId || '', type: v.type,
        before: 'unhandled', after: 'handled', operator: openid, targetUser: v.openid,
        restored, requestId: event.requestId || '', result: 'success'
      })
      return ok({ handled: true, restored })
    }

    if (action === 'unblock' || action === 'block') {
      if (admin.role !== 'super_admin') return fail('NO_PERMISSION', '仅超级管理员可执行封禁或解封操作')
      const target = String(event.openid || '')
      if (!target) return fail('NOT_FOUND', '缺少用户标识')
      const uRes = await db.collection(COL.USERS).where({ openid: target }).limit(1).get()
      if (!uRes.data.length) return fail('NOT_FOUND', '用户不存在')
      const now = Date.now()
      let patch
      let reason
      if (action === 'unblock') {
        patch = { blacklisted: false, blacklistUntil: 0 }
        reason = String(event.reason || '超级管理员解除预约限制').trim().slice(0, 120)
      } else {
        const rules = await getRules()
        const days = Number(event.days || rules.blacklistDays)
        if (!Number.isInteger(days) || days < 1 || days > 365) return fail('RULE_INVALID', '限制天数必须为 1 到 365 的整数')
        patch = { blacklisted: true, blacklistUntil: now + days * 86400000 }
        reason = String(event.reason || '超级管理员手动限制预约').trim().slice(0, 120)
      }
      await db.collection(COL.USERS).doc(uRes.data[0]._id).update({ data: patch })
      await writeLog(openid, action === 'unblock' ? '解除预约限制' : '手动限制预约', {
        targetUser: target, operator: openid, reason, days: action === 'block' ? Number(event.days || 7) : 0,
        requestId: event.requestId || '', result: 'success'
      })
      return ok(action === 'block' ? { blocked: true } : { unblocked: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '违规处理失败')
  }
}
