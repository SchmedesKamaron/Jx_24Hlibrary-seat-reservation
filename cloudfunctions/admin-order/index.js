// 微信云开发云函数：馆员订单操作。所有状态变更使用条件更新和事务，并记录审计信息。
const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = {
  RESERVATIONS: 'reservations', SEATS: 'seats', USERS: 'users', RULES: 'rules',
  VIOLATIONS: 'violations', LOGS: 'operationLogs', SLOT_LOCKS: 'seatSlotLocks'
}
const ACTIVE_STATUS = ['booked', 'checked_in', 'temporary']
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error { constructor(code, message) { super(message); this.code = code } }
function getOpenid() { return cloud.getWXContext().OPENID || '' }
function lockId(seatId, date, minute) {
  return 'slot_' + crypto.createHash('sha1').update(seatId + '|' + date + '|' + minute).digest('hex').slice(0, 32)
}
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
async function clearLocks(transaction, r) {
  const slotSize = Number(r.slotMinutes) || 30
  for (let minute = r.startMinutes; minute < r.endMinutes; minute += slotSize) {
    await transaction.collection(COL.SLOT_LOCKS).doc(lockId(r.seatId, r.date, minute)).remove()
  }
}

async function forceRelease(openid, event) {
  const now = Date.now()
  const reason = String(event.reason || '馆员强制释放').trim().slice(0, 120) || '馆员强制释放'
  const res = await db.collection(COL.RESERVATIONS).doc(event.reservationId || '').get().catch(() => null)
  if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
  const r = res.data
  if (ACTIVE_STATUS.indexOf(r.status) < 0) return fail('STATUS_INVALID', '该预约已结束，无需释放')
  const transaction = await db.startTransaction()
  try {
    const changed = await transaction.collection(COL.RESERVATIONS)
      .where({ _id: r._id, status: _.in(ACTIVE_STATUS) })
      .update({ data: { status: 'cancelled', cancelAt: now, remark: reason, forceReleasedAt: now, forceReleasedBy: openid } })
    if (!changed.stats || changed.stats.updated !== 1) throw new BizError('STATUS_INVALID', '预约状态已变化，请刷新后重试')
    await transaction.collection(COL.SEATS).where({ _id: r.seatId, currentReservationId: r._id }).update({
      data: { status: 'free', currentReservationId: '', updatedAt: now }
    })
    await clearLocks(transaction, r)
    const id = 'vio_' + crypto.createHash('sha1').update(r._id + '|force_release').digest('hex').slice(0, 32)
    await transaction.collection(COL.VIOLATIONS).doc(id).set({
      data: {
        openid: r.openid, reservationId: r._id, seatCode: r.seatCode, type: 'force_release',
        detail: reason, handled: false, creditDelta: 0, noShowDelta: 0, blacklistApplied: false,
        operator: openid, createdAt: now
      }
    })
    await transaction.commit()
  } catch (err) {
    await transaction.rollback().catch(() => {})
    throw err
  }
  await writeLog(openid, '强制释放座位', {
    reservationId: r._id, seatCode: r.seatCode, before: r.status, after: 'cancelled',
    operator: openid, targetUser: r.openid, reason, requestId: event.requestId || '', result: 'success'
  })
  return ok({ released: true, seatCode: r.seatCode })
}

exports.main = async (event) => {
  try {
    event = event || {}
    const openid = getOpenid()
    const admin = await getAdmin(openid)
    if (!admin) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const action = event.action || 'list'
    const now = Date.now()

    if (action === 'list') {
      const where = {}
      const status = event.status || 'active'
      if (status === 'active') where.status = _.in(ACTIVE_STATUS)
      else if (status !== 'all') where.status = status
      const limit = Math.max(1, Math.min(500, Number(event.limit) || 100))
      const res = await db.collection(COL.RESERVATIONS).where(where).orderBy('createdAt', 'desc').limit(limit).get()
      return ok({ list: res.data || [], serverTime: now })
    }

    if (action === 'patrol') {
      const [tempRes, pendingRes, walkInRes, freeRes] = await Promise.all([
        db.collection(COL.RESERVATIONS).where({ status: 'temporary' }).limit(100).get(),
        db.collection(COL.RESERVATIONS).where({ status: 'booked' }).limit(100).get(),
        db.collection(COL.SEATS).where({ status: 'walk_in' }).limit(200).get(),
        db.collection(COL.SEATS).where({ status: 'free' }).limit(200).get()
      ])
      const rules = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get().catch(() => ({ data: [] }))
      return ok({
        tempList: tempRes.data || [], pendingList: pendingRes.data || [],
        walkInList: walkInRes.data || [], freeList: freeRes.data || [],
        rules: rules.data[0] || {}, serverTime: now
      })
    }

    if (action === 'forceRelease') return await forceRelease(openid, event)

    if (action === 'manualCheckIn') {
      const res = await db.collection(COL.RESERVATIONS).doc(event.reservationId || '').get().catch(() => null)
      if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
      const r = res.data
      if (r.status === 'checked_in' || r.status === 'temporary') return ok({ seatCode: r.seatCode, idempotent: true })
      if (r.status !== 'booked') return fail('STATUS_INVALID', '该预约不是待签到状态')
      if (now > r.checkInDeadline) return fail('CHECKIN_EXPIRED', '已超过签到宽限时间，不能协助签到')
      if (now > r.endTs) return fail('CHECKIN_EXPIRED', '预约时段已结束')
      const reason = String(event.reason || '馆员协助签到').trim().slice(0, 120) || '馆员协助签到'
      const transaction = await db.startTransaction()
      try {
        const txAdmin = await transaction.collection(COL.USERS).doc(admin._id).get()
        if (!txAdmin.data || !['admin', 'super_admin'].includes(txAdmin.data.role) || txAdmin.data.openid !== openid) {
          throw new BizError('NO_PERMISSION', '管理员权限已变化，请重新登录')
        }
        const txReservation = await transaction.collection(COL.RESERVATIONS).doc(r._id).get()
        const current = txReservation.data
        if (current.seatId !== r.seatId || current.status !== 'booked') {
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
          throw new BizError('SEAT_UNAVAILABLE', '座位当前状态不允许协助签到，请先处理座位状态')
        }
        const changed = await transaction.collection(COL.RESERVATIONS)
          .where({ _id: current._id, seatId: current.seatId, status: 'booked' })
          .update({ data: { status: 'checked_in', checkInAt: now, manualCheckInBy: openid, manualCheckInReason: reason } })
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
      await writeLog(openid, '协助签到', {
        reservationId: r._id, seatCode: r.seatCode, before: 'booked', after: 'checked_in',
        operator: openid, targetUser: r.openid, reason, requestId: event.requestId || '', result: 'success'
      })
      return ok({ seatCode: r.seatCode })
    }

    if (action === 'markWalkIn' || action === 'releaseWalkIn') {
      const from = action === 'markWalkIn' ? 'free' : 'walk_in'
      const to = action === 'markWalkIn' ? 'walk_in' : 'free'
      const changed = await db.collection(COL.SEATS).where({ _id: event.seatId || '', status: from }).update({
        data: { status: to, updatedAt: now }
      })
      if (!changed.stats || changed.stats.updated !== 1) return fail('STATUS_INVALID', '座位状态已变化，请刷新后重试')
      await writeLog(openid, action === 'markWalkIn' ? '现场号牌取座' : '现场清座', {
        seatId: event.seatId, before: from, after: to, operator: openid,
        reason: String(event.reason || '').slice(0, 120), requestId: event.requestId || '', result: 'success'
      })
      return ok({ updated: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) {
    if (err.code) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '操作失败')
  }
}
