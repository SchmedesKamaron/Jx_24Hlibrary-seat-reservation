// 微信云开发云函数：暂离返回。重新校验暂离截止与预约结束时间。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { RESERVATIONS: 'reservations', SEATS: 'seats', LOGS: 'operationLogs' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error { constructor(code, message) { super(message); this.code = code } }
function getOpenid() { return cloud.getWXContext().OPENID || '' }
async function writeLog(openid, action, detail) {
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    const now = Date.now()
    const res = await db.collection(COL.RESERVATIONS).doc(event && event.reservationId || '').get().catch(() => null)
    if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
    const r = res.data
    if (r.openid !== openid) return fail('NO_PERMISSION', '只能操作本人的预约')
    if (r.status === 'checked_in') return ok({ resumed: true, idempotent: true })
    if (r.status !== 'temporary') return fail('STATUS_INVALID', '当前不是暂离状态')
    if (now > Math.min(r.leaveDeadline || r.endTs, r.endTs)) return fail('STATUS_INVALID', '暂离已超时或预约已结束，座位将被自动释放')

    const transaction = await db.startTransaction()
    try {
      const changed = await transaction.collection(COL.RESERVATIONS)
        .where({ _id: r._id, openid, status: 'temporary' })
        .update({ data: { status: 'checked_in', leaveAt: 0, leaveDeadline: 0 } })
      if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '预约状态已变化，请刷新后重试')
      await transaction.collection(COL.SEATS).doc(r.seatId).update({ data: { status: 'occupied', updatedAt: now } })
      await transaction.commit()
    } catch (err) {
      await transaction.rollback().catch(() => {})
      throw err
    }
    await writeLog(openid, '暂离返回', {
      reservationId: r._id, seatCode: r.seatCode, before: 'temporary', after: 'checked_in',
      operator: openid, requestId: event.requestId || '', result: 'success'
    })
    return ok({ resumed: true })
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '返回登记失败')
  }
}
