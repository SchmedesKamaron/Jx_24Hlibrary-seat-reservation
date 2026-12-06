// 微信云开发云函数：读者签到。重复请求幂等，状态变更为条件更新。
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
    const reservationId = event && event.reservationId
    const signCode = String(event && event.signCode || '').trim()
    let r
    if (reservationId) {
      const res = await db.collection(COL.RESERVATIONS).doc(reservationId).get().catch(() => null)
      if (res && res.data) {
        if (res.data.openid !== openid) return fail('NO_PERMISSION', '只能签到本人的预约')
        r = res.data
      }
    } else if (signCode) {
      const res = await db.collection(COL.RESERVATIONS).where({ signCode }).orderBy('createdAt', 'desc').limit(1).get()
      r = res.data[0]
      if (r && r.openid !== openid) return fail('SIGN_CODE_INVALID', '签到码与当前账号不匹配')
    } else return fail('SIGN_CODE_INVALID', '请提供签到码或预约编号')
    if (!r) return fail('SIGN_CODE_INVALID', '未找到待签到的预约，请核对签到码')
    if (r.status === 'checked_in' || r.status === 'temporary') {
      return ok({ seatCode: r.seatCode, areaName: r.areaName, checkInAt: r.checkInAt, idempotent: true })
    }
    if (r.status !== 'booked') return fail('STATUS_INVALID', '该预约已处理，无需重复签到')
    if (now > r.checkInDeadline) return fail('CHECKIN_EXPIRED', '已超过签到宽限时间，座位将自动释放')
    if (now > r.endTs) return fail('CHECKIN_EXPIRED', '预约时段已结束')

    const transaction = await db.startTransaction()
    try {
      const txReservation = await transaction.collection(COL.RESERVATIONS).doc(r._id).get()
      const current = txReservation.data
      if (current.openid !== openid || current.seatId !== r.seatId || current.status !== 'booked') {
        throw new BizError('STATUS_INVALID', '预约状态或座位归属已变化，请刷新后重试')
      }
      if (now > current.checkInDeadline || now > current.endTs) {
        throw new BizError('CHECKIN_EXPIRED', '已超过签到时间或预约时段已结束')
      }
      const txSeat = await transaction.collection(COL.SEATS).doc(current.seatId).get()
      const seat = txSeat.data
      const boundReserved = seat.status === 'reserved' && seat.currentReservationId === current._id
      const freeUnbound = seat.status === 'free' && !seat.currentReservationId
      if (!boundReserved && !freeUnbound) {
        throw new BizError('SEAT_UNAVAILABLE', '座位当前状态不允许签到，请联系馆员处理')
      }
      const changed = await transaction.collection(COL.RESERVATIONS)
        .where({ _id: current._id, openid, seatId: current.seatId, status: 'booked' })
        .update({ data: { status: 'checked_in', checkInAt: now } })
      if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '预约状态已变化，请刷新后重试')
      const seatChanged = await transaction.collection(COL.SEATS)
        .where({ _id: seat._id, status: seat.status, currentReservationId: seat.currentReservationId || '' })
        .update({ data: { status: 'occupied', currentReservationId: current._id, updatedAt: now } })
      if (!seatChanged.stats || seatChanged.stats.updated !== 1) {
        throw new BizError('SEAT_UNAVAILABLE', '座位刚被其他操作变更，请刷新后重试')
      }
      await transaction.commit()
    } catch (err) {
      await transaction.rollback().catch(() => {})
      throw err
    }
    await writeLog(openid, '到馆签到', {
      reservationId: r._id, seatCode: r.seatCode, before: 'booked', after: 'checked_in',
      operator: openid, requestId: event.requestId || '', result: 'success'
    })
    return ok({ seatCode: r.seatCode, areaName: r.areaName, checkInAt: now })
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '签到异常')
  }
}
