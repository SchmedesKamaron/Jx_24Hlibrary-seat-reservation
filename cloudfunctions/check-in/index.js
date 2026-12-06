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
    const now = Date.now()
    const reservationId = event.reservationId || ''
    const signCode = String(event.signCode || '').trim()
    let r

    if (reservationId) {
      const res = await db.collection(COL.RESERVATIONS).doc(reservationId).get().catch(() => null)
      if (res && res.data) {
        if (res.data.openid !== openid) return fail('NO_PERMISSION', '只能签到本人的预约')
        r = res.data
      }
    } else if (signCode) {
      const res = await db.collection(COL.RESERVATIONS)
        .where({ signCode, status: 'booked' }).orderBy('createdAt', 'desc').limit(1).get()
      r = res.data[0]
      if (r && r.openid !== openid) return fail('SIGN_CODE_INVALID', '签到码与当前账号不匹配')
    } else {
      return fail('SIGN_CODE_INVALID', '请提供签到码或预约编号')
    }
    if (!r) return fail('SIGN_CODE_INVALID', '未找到待签到的预约，请核对签到码')
    if (r.status !== 'booked') return fail('STATUS_INVALID', '该预约已处理，无需重复签到')
    if (now > r.checkInDeadline) return fail('CHECKIN_EXPIRED', '已超过签到宽限时间，座位将自动释放')
    if (now > r.endTs) return fail('CHECKIN_EXPIRED', '预约时段已结束')

    await db.collection(COL.RESERVATIONS).doc(r._id).update({ data: { status: 'checked_in', checkInAt: now } })
    await db.collection(COL.SEATS).doc(r.seatId).update({ data: { status: 'occupied', updatedAt: now } })
    await writeLog(openid, '到馆签到', r.seatCode + ' 签到码 ' + r.signCode)
    return ok({ seatCode: r.seatCode, areaName: r.areaName, checkInAt: now })
  } catch (err) { return fail('INTERNAL', err.message || '签到异常') }
}
