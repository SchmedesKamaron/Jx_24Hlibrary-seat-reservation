// 微信云开发云函数：统一响应 { ok:true, data } / { ok:false, code, message }
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const TZ_OFFSET = 8 * 3600000 // 统一按北京时间（UTC+8）计算，云函数运行在 UTC
const COL = {
  AREAS: 'areas', SEATS: 'seats', RESERVATIONS: 'reservations',
  USERS: 'users', RULES: 'rules', NOTICES: 'notices',
  VIOLATIONS: 'violations', LOGS: 'operationLogs'
}
const ACTIVE_STATUS = ['booked', 'checked_in', 'temporary']

const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })

function getOpenid() { return cloud.getWXContext().OPENID || '' }
function pad(n) { return n < 10 ? '0' + n : '' + n }

// 时间戳 -> 北京时间的各字段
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
// 'YYYY-MM-DD' + 当日分钟数（可为 1440 表示次日 00:00）-> 绝对时间戳
function slotTs(date, minutes) {
  return Date.parse(date + 'T00:00:00+08:00') + minutes * 60000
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
    return res.data.length ? Object.assign({}, DEFAULT_RULES, res.data[0]) : DEFAULT_RULES
  } catch (e) { return Object.assign({}, DEFAULT_RULES) }
}

async function writeLog(openid, action, detail) {
  try {
    await db.collection(COL.LOGS).add({
      data: { openid: openid || '', action, detail: String(detail || '').slice(0, 200), createdAt: Date.now() }
    })
  } catch (e) { /* 日志失败不影响主流程 */ }
}

async function requireAdmin(openid) {
  if (!openid) return false
  try {
    const res = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const u = res.data[0]
    return !!u && (u.role === 'admin' || u.role === 'super_admin')
  } catch (e) { return false }
}

function signCode6() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    if (!openid) return fail('NOT_LOGIN', '未获取到微信身份')
    const now = Date.now()
    const rules = await getRules()
    const { seatId, date, startMinutes, endMinutes } = event
    const start = Number(startMinutes), end = Number(endMinutes)

    // 1. 用户资格
    const userRes = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const user = userRes.data[0]
    if (!user) return fail('NOT_LOGIN', '请先进入小程序完成初始化')
    if (user.blacklisted && (!user.blacklistUntil || user.blacklistUntil > now)) {
      return fail('BLACKLISTED', '账号处于预约限制期，暂无法使用线上预约')
    }

    // 2. 时段合法性
    if (!seatId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Number.isFinite(start) || !Number.isFinite(end)) {
      return fail('TIME_INVALID', '预约参数不完整')
    }
    const today = dayStart(now)
    const targetDay = dayStart(slotTs(date, 0))
    const maxDay = today + (rules.maxAdvanceDays || 0) * 86400000
    if (targetDay < today || targetDay > maxDay) return fail('TIME_INVALID', '所选日期超出可预约范围')
    if (start < (rules.openMinutes || 0) || end > (rules.closeMinutes || 1440)) {
      return fail('TIME_INVALID', '所选时段不在开放时间内')
    }
    if (end <= start) return fail('TIME_INVALID', '结束时间必须晚于开始时间')
    if (end - start > (rules.maxDurationMinutes || 240)) return fail('TIME_INVALID', '超过单次最长时长')
    if ((end - start) % (rules.slotMinutes || 30) !== 0) return fail('TIME_INVALID', '时长不符合时段粒度')

    const startTs = slotTs(date, start), endTs = slotTs(date, end)
    if (startTs < now - 5 * 60000) return fail('TIME_INVALID', '不能预约已过去的时段')
    const checkInDeadline = startTs + (rules.checkInGraceMinutes || 15) * 60000

    // 3. 每日次数上限
    const dayCount = await db.collection(COL.RESERVATIONS)
      .where({ openid, createdAt: _.gte(today), status: _.nin(['cancelled']) })
      .count()
    if (dayCount.total >= (rules.dailyMaxBookings || 2)) return fail('DAILY_LIMIT', '已达到当日预约次数上限')

    // 4. 座位状态
    const seatRes = await db.collection(COL.SEATS).doc(seatId).get().catch(() => null)
    if (!seatRes || !seatRes.data) return fail('NOT_FOUND', '座位不存在')
    const seat = seatRes.data
    if (seat.status !== 'free') return fail('SEAT_UNAVAILABLE', '该座位当前不可预约')

    // 5. 同座位时段冲突（含线上预约与现场占用）
    const conflict = await db.collection(COL.RESERVATIONS)
      .where({ seatId, date, status: _.in(ACTIVE_STATUS), startTs: _.lt(endTs), endTs: _.gt(startTs) })
      .count()
    if (conflict.total > 0) return fail('CONFLICT', '该座位在所选时段已有预约')

    // 6. 原子占位：条件更新，防止并发重复预约
    const claim = await db.collection(COL.SEATS)
      .where({ _id: seatId, status: 'free' })
      .update({ data: { status: 'reserved', currentReservationId: '', updatedAt: now } })
    if (!claim.stats || claim.stats.updated === 0) return fail('SEAT_TAKEN', '该座位刚被其他读者预约，请刷新后重试')

    // 7. 创建预约单，失败则回滚座位
    const code = signCode6()
    const doc = {
      openid, readerName: user.nickName || '',
      seatId, seatCode: seat.code, areaId: seat.areaId, areaName: seat.areaName || '',
      date, startMinutes: start, endMinutes: end,
      startClock: clockOf(startTs), endClock: clockOf(endTs),
      startTs, endTs, checkInDeadline,
      status: 'booked', source: 'online', signCode: code,
      createdAt: now, checkInAt: 0, leaveAt: 0, leaveDeadline: 0,
      finishAt: 0, cancelAt: 0, remark: ''
    }
    try {
      const added = await db.collection(COL.RESERVATIONS).add({ data: doc })
      await db.collection(COL.SEATS).doc(seatId).update({ data: { currentReservationId: added._id } })
      await db.collection(COL.USERS).doc(user._id).update({ data: { totalBookings: _.inc(1) } })
      await writeLog(openid, '创建预约', seat.code + ' ' + date + ' ' + doc.startClock + '-' + doc.endClock)
      return ok({ reservationId: added._id, signCode: code, seatCode: seat.code, startClock: doc.startClock, endClock: doc.endClock })
    } catch (err) {
      await db.collection(COL.SEATS).doc(seatId).update({ data: { status: 'free', currentReservationId: '', updatedAt: Date.now() } })
      return fail('INTERNAL', '预约写入失败，请重试')
    }
  } catch (err) { return fail('INTERNAL', err.message || '预约异常') }
}
