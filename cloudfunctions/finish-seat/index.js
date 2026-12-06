// 微信云开发云函数：结束使用。预约、座位和时段锁在同一事务中释放。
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
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    const res = await db.collection(COL.RESERVATIONS).doc(event && event.reservationId || '').get().catch(() => null)
    if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
    const r = res.data
    if (r.openid !== openid) return fail('NO_PERMISSION', '只能操作本人的预约')
    if (r.status === 'finished') return ok({ finished: true, idempotent: true })
    if (r.status !== 'checked_in' && r.status !== 'temporary') return fail('STATUS_INVALID', '当前状态不可结束')
    const now = Date.now()
    const transaction = await db.startTransaction()
    try {
      const changed = await transaction.collection(COL.RESERVATIONS)
        .where({ _id: r._id, openid, status: _.in(['checked_in', 'temporary']) })
        .update({ data: { status: 'finished', finishAt: now, leaveDeadline: 0 } })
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
    await writeLog(openid, '结束使用', {
      reservationId: r._id, seatCode: r.seatCode, before: r.status, after: 'finished',
      operator: openid, requestId: event.requestId || '', result: 'success'
    })
    return ok({ finished: true })
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '结束使用失败')
  }
}
