// 微信云开发云函数：创建预约。事务内通过 add() 自定义 _id 建立不可覆盖的槽位锁与计数器。
const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const TZ_OFFSET = 8 * 3600000
const COL = {
  AREAS: 'areas', SEATS: 'seats', RESERVATIONS: 'reservations',
  USERS: 'users', RULES: 'rules', NOTICES: 'notices',
  VIOLATIONS: 'violations', LOGS: 'operationLogs',
  SLOT_LOCKS: 'seatSlotLocks', DAILY_COUNTERS: 'dailyBookingCounters'
}
const ACTIVE_STATUS = ['booked', 'checked_in', 'temporary']

const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
class BizError extends Error {
  constructor(code, message) { super(message); this.code = code }
}
class TransactionConflict extends Error {
  constructor() { super('transaction conflict'); this.code = 'TRANSACTION_CONFLICT' }
}

function getOpenid() { return cloud.getWXContext().OPENID || '' }
function pad(n) { return n < 10 ? '0' + n : '' + n }
function bjParts(ts) {
  const d = new Date(ts + TZ_OFFSET)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() }
}
function dateOf(ts) { const p = bjParts(ts); return p.y + '-' + pad(p.m) + '-' + pad(p.d) }
function clockOf(ts) { const p = bjParts(ts); return pad(p.h) + ':' + pad(p.min) }
function dayStart(ts) {
  const p = bjParts(ts)
  return Date.parse(p.y + '-' + pad(p.m) + '-' + pad(p.d) + 'T00:00:00+08:00')
}
function slotTs(date, minutes) {
  return Date.parse(date + 'T00:00:00+08:00') + minutes * 60000
}
function hash(value) { return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 32) }
function lockId(seatId, date, minute) { return 'slot_' + hash(seatId + '|' + date + '|' + minute) }
function isDuplicate(err) {
  const text = [err && err.message, err && err.code, err && err.errCode, err && err.errMsg].join(' ')
  return /duplicate|already exist|document exist/i.test(text)
}
function isTransactionConflict(err) {
  const text = [err && err.message, err && err.code, err && err.errCode, err && err.errMsg].join(' ')
  return /TRANSACTION_CONFLICT|WRITE_CONFLICT|transaction.*conflict|write conflict/i.test(text)
}
function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ts = Date.parse(value + 'T00:00:00+08:00')
  return Number.isFinite(ts) && dateOf(ts) === value
}

const DEFAULT_RULES = {
  key: 'default',
  maxAdvanceDays: 2, slotMinutes: 30, maxDurationMinutes: 240,
  dailyMaxBookings: 2, openMinutes: 0, closeMinutes: 1440,
  checkInGraceMinutes: 15, tempLeaveMinutes: 50,
  noShowLimit: 3, blacklistDays: 7
}

async function getRules() {
  try {
    const res = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
    return res.data.length ? Object.assign({}, DEFAULT_RULES, res.data[0]) : Object.assign({}, DEFAULT_RULES)
  } catch (e) { return Object.assign({}, DEFAULT_RULES) }
}

async function writeLog(openid, action, detail) {
  try {
    await db.collection(COL.LOGS).add({
      data: {
        openid: openid || '', action,
        detail: typeof detail === 'string' ? detail.slice(0, 200) : detail,
        createdAt: Date.now()
      }
    })
  } catch (e) { /* 日志失败不影响主流程 */ }
}

function signCode6() { return String(Math.floor(100000 + Math.random() * 900000)) }

function validateSlot(event, rules, now) {
  const { seatId, date, startMinutes, endMinutes } = event || {}
  const start = Number(startMinutes), end = Number(endMinutes)
  if (!seatId || typeof seatId !== 'string' || !isValidDate(date) ||
      !Number.isInteger(start) || !Number.isInteger(end)) {
    throw new BizError('TIME_INVALID', '预约参数不完整或格式不正确')
  }
  const today = dayStart(now)
  const targetDay = dayStart(slotTs(date, 0))
  const maxDay = today + Number(rules.maxAdvanceDays || 0) * 86400000
  if (targetDay < today || targetDay > maxDay) throw new BizError('TIME_INVALID', '所选日期超出可预约范围')
  if (start < Number(rules.openMinutes || 0) || end > Number(rules.closeMinutes || 1440)) {
    throw new BizError('TIME_INVALID', '所选时段不在开放时间内')
  }
  if (end <= start) throw new BizError('TIME_INVALID', '结束时间必须晚于开始时间')
  if (end - start > Number(rules.maxDurationMinutes || 240)) throw new BizError('TIME_INVALID', '超过单次最长时长')
  const slot = Number(rules.slotMinutes || 30)
  if (start % slot !== 0 || end % slot !== 0) throw new BizError('TIME_INVALID', '开始和结束时间必须符合时段粒度')
  const startTs = slotTs(date, start), endTs = slotTs(date, end)
  if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || startTs < now - 5 * 60000) {
    throw new BizError('TIME_INVALID', '不能预约已过去的时段')
  }
  return {
    seatId, date, start, end, startTs, endTs,
    checkInDeadline: startTs + Number(rules.checkInGraceMinutes || 15) * 60000
  }
}

async function findByIdempotentRequest(openid, requestId) {
  if (!requestId) return null
  const id = 'req_' + hash(openid + '|' + requestId)
  const res = await db.collection(COL.RESERVATIONS).doc(id).get().catch(() => null)
  if (!res || !res.data || res.data.openid !== openid) return null
  return res.data
}

function publicReservation(r, idempotent) {
  return {
    reservationId: r._id, signCode: r.signCode, seatCode: r.seatCode,
    startClock: r.startClock, endClock: r.endClock, idempotent: !!idempotent
  }
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    if (!openid) return fail('NOT_LOGIN', '未获取到微信身份')
    const now = Date.now()
    const rules = await getRules()
    const requestId = event && event.requestId ? String(event.requestId).trim().slice(0, 64) : ''
    const existing = await findByIdempotentRequest(openid, requestId)
    if (existing) return ok(publicReservation(existing, true))

    const slot = validateSlot(event, rules, now)
    const userRes = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const user = userRes.data[0]
    if (!user) return fail('NOT_LOGIN', '请先进入小程序完成初始化')
    if (user.blacklisted && (!user.blacklistUntil || user.blacklistUntil > now)) {
      return fail('BLACKLISTED', '账号处于预约限制期，暂无法使用线上预约')
    }

    const seatRes = await db.collection(COL.SEATS).doc(slot.seatId).get().catch(() => null)
    if (!seatRes || !seatRes.data) return fail('NOT_FOUND', '座位不存在')
    const seat = seatRes.data
    if (seat.status === 'maintenance') return fail('SEAT_UNAVAILABLE', '该座位维护中，暂不可预约')
    if (seat.status === 'walk_in') return fail('SEAT_UNAVAILABLE', '该座位正在现场使用，暂不可预约')

    const conflict = await db.collection(COL.RESERVATIONS)
      .where({ seatId: slot.seatId, status: _.in(ACTIVE_STATUS), startTs: _.lt(slot.endTs), endTs: _.gt(slot.startTs) })
      .count()
    if (conflict.total > 0) return fail('CONFLICT', '该座位在所选时段已有预约')

    const reservationId = requestId
      ? 'req_' + hash(openid + '|' + requestId)
      : 'res_' + crypto.createHash('sha1').update(openid + '|' + now + '|' + Math.random()).digest('hex').slice(0, 32)
    const code = signCode6()
    const creationDate = dateOf(now)
    const doc = {
      openid, readerName: user.nickName || '', slotMinutes: Number(rules.slotMinutes || 30),
      seatId: slot.seatId, seatCode: seat.code, areaId: seat.areaId, areaName: seat.areaName || '',
      date: slot.date, startMinutes: slot.start, endMinutes: slot.end,
      startClock: clockOf(slot.startTs), endClock: clockOf(slot.endTs),
      startTs: slot.startTs, endTs: slot.endTs, checkInDeadline: slot.checkInDeadline,
      status: 'booked', source: 'online', signCode: code,
      createdAt: now, createdAtDay: creationDate, checkInAt: 0, leaveAt: 0, leaveDeadline: 0,
      finishAt: 0, cancelAt: 0, remark: '', requestId
    }

    // CloudBase 事务写入冲突时整笔回滚；有限重试仅用于计数器首次初始化的竞争。
    for (let attempt = 0; attempt < 3; attempt++) {
      const transaction = await db.startTransaction()
      let committed = false
      try {
        const txUserRes = await transaction.collection(COL.USERS).doc(user._id).get()
        const txUser = txUserRes.data
        if (txUser.blacklisted && (!txUser.blacklistUntil || txUser.blacklistUntil > now)) {
          throw new BizError('BLACKLISTED', '账号处于预约限制期，暂无法使用线上预约')
        }
        const txSeatRes = await transaction.collection(COL.SEATS).doc(slot.seatId).get()
        if (txSeatRes.data.status === 'maintenance' || txSeatRes.data.status === 'walk_in') {
          throw new BizError('SEAT_UNAVAILABLE', '该座位当前不可预约')
        }

        if (requestId) {
          const duplicate = await transaction.collection(COL.RESERVATIONS).where({ _id: reservationId }).limit(1).get()
          if (duplicate.data.length) {
            await transaction.rollback()
            return ok(publicReservation(duplicate.data[0], true))
          }
        }

        // 每日限制按预约创建日期（UTC+8）统计，取消记录仍计入；不按预约目标日期计数。
        const today = dayStart(now)
        const tomorrow = today + 86400000
        const counterId = 'daily_' + hash(openid + '|' + creationDate)
        const counterRef = transaction.collection(COL.DAILY_COUNTERS).doc(counterId)
        const counterRes = await transaction.collection(COL.DAILY_COUNTERS).where({ _id: counterId }).limit(1).get()
        const countRes = await transaction.collection(COL.RESERVATIONS)
          .where({ openid, createdAt: _.gte(today) })
          .where({ createdAt: _.lt(tomorrow) }).count()
        const historyUsed = countRes.total || 0
        let used
        if (counterRes.data.length) {
          // 兼容旧版本可能漏算历史数量的计数器，取两者较大值并在后续写入中自愈。
          used = Math.max(Number(counterRes.data[0].count) || 0, historyUsed)
          if (used >= Number(rules.dailyMaxBookings || 2)) throw new BizError('DAILY_LIMIT', '已达到当日预约次数上限')
          await counterRef.update({ data: { count: used + 1, updatedAt: now } })
        } else {
          used = historyUsed
          if (used >= Number(rules.dailyMaxBookings || 2)) throw new BizError('DAILY_LIMIT', '已达到当日预约次数上限')
          try {
            // add() + 自定义 _id 才是 insert-only；重复 ID 必须报错，不能覆盖已有计数。
            await transaction.collection(COL.DAILY_COUNTERS).add({
              data: { _id: counterId, openid, date: creationDate, count: used + 1, createdAt: now, updatedAt: now }
            })
          } catch (err) {
            if (!isDuplicate(err)) throw err
            throw new TransactionConflict()
          }
        }

        const slotSize = Number(rules.slotMinutes || 30)
        for (let minute = slot.start; minute < slot.end; minute += slotSize) {
          const id = lockId(slot.seatId, slot.date, minute)
          try {
            await transaction.collection(COL.SLOT_LOCKS).add({
              data: { _id: id, seatId: slot.seatId, date: slot.date, minute, reservationId, openid, createdAt: now }
            })
          } catch (err) {
            if (!isDuplicate(err)) throw err
            throw new BizError('CONFLICT', '该座位在所选时段刚被其他读者预约')
          }
        }

        try {
          await transaction.collection(COL.RESERVATIONS).add({ data: Object.assign({}, doc, { _id: reservationId }) })
        } catch (err) {
          if (!isDuplicate(err)) throw err
          throw new BizError('CONFLICT', '预约请求已存在或时段刚被其他读者预约')
        }
        await transaction.collection(COL.USERS).doc(user._id).update({ data: { totalBookings: _.inc(1) } })

        if (slot.startTs <= now + 5 * 60000 && txSeatRes.data.status === 'free') {
          const seatChanged = await transaction.collection(COL.SEATS).where({ _id: slot.seatId, status: 'free' }).update({
            data: { status: 'reserved', currentReservationId: reservationId, updatedAt: now }
          })
          if (!seatChanged.stats || seatChanged.stats.updated !== 1) throw new BizError('SEAT_UNAVAILABLE', '该座位刚被其他读者使用，请刷新后重试')
        }
        await transaction.commit()
        committed = true
        break
      } catch (err) {
        if (!committed) await transaction.rollback().catch(() => {})
        if (isTransactionConflict(err) && attempt < 2) continue
        // 某些 SDK 版本可能在 commit 时才暴露重复 _id；仍需映射为冲突并保留请求幂等性。
        if (isDuplicate(err)) {
          const duplicate = await findByIdempotentRequest(openid, requestId)
          if (duplicate) return ok(publicReservation(duplicate, true))
          throw new BizError('CONFLICT', '该座位在所选时段刚被其他读者预约')
        }
        throw err
      }
    }

    await writeLog(openid, '创建预约', {
      reservationId, seatCode: seat.code, date: slot.date,
      startClock: doc.startClock, endClock: doc.endClock, requestId, result: 'success'
    })
    return ok(publicReservation(Object.assign({}, doc, { _id: reservationId }), false))
  } catch (err) {
    if (['DAILY_LIMIT', 'TIME_INVALID', 'BLACKLISTED', 'SEAT_UNAVAILABLE', 'CONFLICT'].includes(err.code)) return fail(err.code, err.message)
    return fail('INTERNAL', err.message || '预约异常')
  }
}
