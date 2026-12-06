// 微信云开发云函数：暂离登记。截止时间不得超过预约结束时间。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { RESERVATIONS: 'reservations', SEATS: 'seats', RULES: 'rules', LOGS: 'operationLogs' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error { constructor(code, message) { super(message); this.code = code } }
function getOpenid() { return cloud.getWXContext().OPENID || '' }
function pad(n) { return n < 10 ? '0' + n : '' + n }
function clockOf(ts) { const d = new Date(ts + 8 * 3600000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) }
async function getRules() {
  const defaults = { tempLeaveMinutes: 50 }
  try {
    const res = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
    return res.data.length ? Object.assign(defaults, res.data[0]) : defaults
  } catch (e) { return defaults }
}
async function writeLog(openid, action, detail) {
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    const rules = await getRules()
    const now = Date.now()
    const res = await db.collection(COL.RESERVATIONS).doc(event && event.reservationId || '').get().catch(() => null)
    if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
    const r = res.data
    if (r.openid !== openid) return fail('NO_PERMISSION', '只能登记本人的暂离')
    if (r.status === 'temporary') return ok({ leaveDeadline: r.leaveDeadline, tempLeaveMinutes: rules.tempLeaveMinutes || 50, idempotent: true })
    if (r.status !== 'checked_in') return fail('STATUS_INVALID', '仅使用中的座位可登记暂离')
    if (now >= r.endTs) return fail('STATUS_INVALID', '预约时段已结束')
    const deadline = Math.min(now + Number(rules.tempLeaveMinutes || 50) * 60000, r.endTs)
    if (deadline <= now) return fail('STATUS_INVALID', '预约已结束，无法登记暂离')

    const transaction = await db.startTransaction()
    try {
      const changed = await transaction.collection(COL.RESERVATIONS)
        .where({ _id: r._id, openid, status: 'checked_in' })
        .update({ data: { status: 'temporary', leaveAt: now, leaveDeadline: deadline } })
      if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '预约状态已变化，请刷新后重试')
      await transaction.collection(COL.SEATS).doc(r.seatId).update({ data: { status: 'temporary', updatedAt: now } })
      await transaction.commit()
    } catch (err) {
      await transaction.rollback().catch(() => {})
      throw err
    }
    await writeLog(openid, '暂离登记', {
      reservationId: r._id, seatCode: r.seatCode, before: 'checked_in', after: 'temporary',
      leaveDeadline: deadline, operator: openid, requestId: event.requestId || '', result: 'success'
    })
    return ok({ leaveDeadline: deadline, tempLeaveMinutes: rules.tempLeaveMinutes || 50 })
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '暂离登记失败')
  }
}
