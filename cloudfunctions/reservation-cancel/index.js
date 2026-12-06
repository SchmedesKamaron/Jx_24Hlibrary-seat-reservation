// 微信云开发云函数：取消预约。条件更新 + 事务，避免与签到并发覆盖状态。
const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { RESERVATIONS: 'reservations', SEATS: 'seats', LOGS: 'operationLogs', SLOT_LOCKS: 'seatSlotLocks' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error { constructor(code, message) { super(message); this.code = code } }
function getOpenid() { return cloud.getWXContext().OPENID || '' }
function lockId(seatId, date, minute) {
  return 'slot_' + crypto.createHash('sha1').update(seatId + '|' + date + '|' + minute).digest('hex').slice(0, 32)
}
async function writeLog(openid, action, detail) {
  try {
    await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } })
  } catch (e) { /* 日志失败不影响主流程 */ }
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    const reservationId = event && event.reservationId
    if (!reservationId) return fail('NOT_FOUND', '缺少预约编号')
    const res = await db.collection(COL.RESERVATIONS).doc(reservationId).get().catch(() => null)
    if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
    const r = res.data
    if (r.openid !== openid) return fail('NO_PERMISSION', '只能取消本人的预约')
    if (r.status === 'cancelled') return ok({ cancelled: true, idempotent: true })
    if (r.status !== 'booked') return fail('STATUS_INVALID', '当前状态不可取消')

    const now = Date.now()
    const transaction = await db.startTransaction()
    try {
      const changed = await transaction.collection(COL.RESERVATIONS)
        .where({ _id: r._id, openid, status: 'booked' })
        .update({ data: { status: 'cancelled', cancelAt: now } })
      if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '预约状态已变化，请刷新后重试')
      await transaction.collection(COL.SEATS).where({ _id: r.seatId, currentReservationId: r._id }).update({
        data: { status: 'free', currentReservationId: '', updatedAt: now }
      })
      const slotSize = Number(r.slotMinutes) || 30
      for (let minute = r.startMinutes; minute < r.endMinutes; minute += slotSize) {
        await transaction.collection(COL.SLOT_LOCKS).doc(lockId(r.seatId, r.date, minute)).remove()
      }
      await transaction.commit()
    } catch (err) {
      await transaction.rollback().catch(() => {})
      throw err
    }
    await writeLog(openid, '取消预约', {
      reservationId: r._id, seatCode: r.seatCode, before: 'booked', after: 'cancelled',
      operator: openid, requestId: event.requestId || '', result: 'success'
    })
    return ok({ cancelled: true })
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '取消失败')
  }
}
