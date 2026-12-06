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


async function forceRelease(openid, reservationId, reason) {
  const now = Date.now()
  const res = await db.collection(COL.RESERVATIONS).doc(reservationId || '').get().catch(() => null)
  if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
  const r = res.data
  if (ACTIVE_STATUS.indexOf(r.status) < 0) return fail('STATUS_INVALID', '该预约已结束，无需释放')
  await db.collection(COL.RESERVATIONS).doc(r._id).update({
    data: { status: 'cancelled', cancelAt: now, remark: reason || '馆员强制释放' }
  })
  await db.collection(COL.SEATS).doc(r.seatId).update({
    data: { status: 'free', currentReservationId: '', updatedAt: now }
  })
  await writeLog(openid, '强制释放座位', r.seatCode + '（' + (reason || '现场巡查') + '）')
  return ok({ released: true, seatCode: r.seatCode })
}

exports.main = async (event) => {
  try {
    const openid = getOpenid()
    if (!await requireAdmin(openid)) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const action = event.action || 'list'
    const now = Date.now()

    if (action === 'list') {
      const where = {}
      const status = event.status || 'active'
      if (status === 'active') where.status = _.in(ACTIVE_STATUS)
      else if (status !== 'all') where.status = status
      const res = await db.collection(COL.RESERVATIONS)
        .where(where).orderBy('createdAt', 'desc').limit(Number(event.limit) || 100).get()
      return ok({ list: res.data || [], serverTime: now })
    }

    if (action === 'patrol') {
      const [tempRes, pendingRes, walkInRes, freeRes] = await Promise.all([
        db.collection(COL.RESERVATIONS).where({ status: 'temporary' }).limit(100).get(),
        db.collection(COL.RESERVATIONS).where({ status: 'booked' }).limit(100).get(),
        db.collection(COL.SEATS).where({ status: 'walk_in' }).limit(200).get(),
        db.collection(COL.SEATS).where({ status: 'free' }).limit(200).get()
      ])
      const rules = await getRules()
      return ok({
        tempList: tempRes.data || [], pendingList: pendingRes.data || [],
        walkInList: walkInRes.data || [], freeList: freeRes.data || [],
        rules, serverTime: now
      })
    }

    if (action === 'forceRelease') return await forceRelease(openid, event.reservationId, '馆员强制释放')

    if (action === 'manualCheckIn') {
      const res = await db.collection(COL.RESERVATIONS).doc(event.reservationId || '').get().catch(() => null)
      if (!res || !res.data) return fail('NOT_FOUND', '预约记录不存在')
      const r = res.data
      if (r.status !== 'booked') return fail('STATUS_INVALID', '该预约不是待签到状态')
      await db.collection(COL.RESERVATIONS).doc(r._id).update({ data: { status: 'checked_in', checkInAt: now } })
      await db.collection(COL.SEATS).doc(r.seatId).update({ data: { status: 'occupied', updatedAt: now } })
      await writeLog(openid, '协助签到', r.seatCode + '（馆员代签）')
      return ok({ seatCode: r.seatCode })
    }

    if (action === 'markWalkIn' || action === 'releaseWalkIn') {
      const seatRes = await db.collection(COL.SEATS).doc(event.seatId || '').get().catch(() => null)
      if (!seatRes || !seatRes.data) return fail('NOT_FOUND', '座位不存在')
      const seat = seatRes.data
      if (action === 'markWalkIn') {
        if (seat.status !== 'free') return fail('STATUS_INVALID', '仅空闲座位可登记现场取号')
        await db.collection(COL.SEATS).doc(seat._id).update({ data: { status: 'walk_in', updatedAt: now } })
        await writeLog(openid, '现场号牌取座', seat.code)
      } else {
        if (seat.status !== 'walk_in') return fail('STATUS_INVALID', '该座位不是现场取号状态')
        await db.collection(COL.SEATS).doc(seat._id).update({ data: { status: 'free', updatedAt: now } })
        await writeLog(openid, '现场清座', seat.code)
      }
      return ok({ updated: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '操作失败') }
}
