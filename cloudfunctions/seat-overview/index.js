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

exports.main = async () => {
  try {
    const [areaRes, seatRes, noticeRes] = await Promise.all([
      db.collection(COL.AREAS).orderBy('sort', 'asc').limit(100).get(),
      db.collection(COL.SEATS).orderBy('code', 'asc').limit(500).get(),
      db.collection(COL.NOTICES).where({ published: true }).orderBy('pinned', 'desc').orderBy('createdAt', 'desc').limit(1).get()
    ])
    const areas = areaRes.data || []
    const seats = seatRes.data || []
    const stats = {
      total: seats.length, free: 0, reserved: 0, occupied: 0,
      temporary: 0, walkIn: 0, maintenance: 0, freeRate: 0, areaCount: areas.length
    }
    const areaCount = {}
    areas.forEach((a) => { areaCount[a._id] = { total: 0, free: 0 } })
    seats.forEach((s) => {
      if (s.status === 'free') stats.free++
      else if (s.status === 'reserved') stats.reserved++
      else if (s.status === 'occupied') stats.occupied++
      else if (s.status === 'temporary') stats.temporary++
      else if (s.status === 'walk_in') stats.walkIn++
      else if (s.status === 'maintenance') stats.maintenance++
      const c = areaCount[s.areaId]
      if (c) { c.total++; if (s.status === 'free') c.free++ }
    })
    stats.freeRate = stats.total ? Math.round(stats.free / stats.total * 100) : 0
    const decoratedAreas = areas.map((a) => Object.assign({}, a, areaCount[a._id] || { total: 0, free: 0 }))
    const rules = await getRules()
    return ok({
      areas: decoratedAreas,
      seats: seats.map((s) => ({
        _id: s._id, areaId: s.areaId, areaName: s.areaName || '', code: s.code,
        status: s.status, power: !!s.power, nearWindow: !!s.nearWindow,
        quiet: !!s.quiet, floor: s.floor || '', note: s.note || '', updatedAt: s.updatedAt || 0
      })),
      stats, rules,
      notices: noticeRes.data || [],
      updatedAt: Date.now()
    })
  } catch (err) { return fail('INTERNAL', err.message || '座位数据读取失败') }
}
