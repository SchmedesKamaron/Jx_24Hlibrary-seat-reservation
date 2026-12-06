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
    const openid = getOpenid()
    if (!await requireAdmin(openid)) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const now = Date.now()
    const today = dayStart(now)
    const weekStart = today - 6 * 86400000

    const [seatRes, areaRes, weekRes, violationRes, logRes] = await Promise.all([
      db.collection(COL.SEATS).limit(500).get(),
      db.collection(COL.AREAS).limit(100).get(),
      db.collection(COL.RESERVATIONS).where({ createdAt: _.gte(weekStart) }).limit(1000).get(),
      db.collection(COL.VIOLATIONS).where({ createdAt: _.gte(today), type: 'no_show' }).limit(500).get(),
      db.collection(COL.LOGS).orderBy('createdAt', 'desc').limit(8).get()
    ])

    const seats = seatRes.data || []
    const stats = {
      total: seats.length, free: 0, reserved: 0, occupied: 0,
      temporary: 0, walkIn: 0, maintenance: 0, freeRate: 0,
      todayBookings: 0, todayCheckIns: 0, todayNoShows: violationRes.data.length, noShowRate: 0
    }
    seats.forEach((s) => {
      if (s.status === 'free') stats.free++
      else if (s.status === 'reserved') stats.reserved++
      else if (s.status === 'occupied') stats.occupied++
      else if (s.status === 'temporary') stats.temporary++
      else if (s.status === 'walk_in') stats.walkIn++
      else if (s.status === 'maintenance') stats.maintenance++
    })
    stats.freeRate = stats.total ? Math.round(stats.free / stats.total * 100) : 0

    const week = weekRes.data || []
    const dayMap = {}
    for (let i = 0; i < 7; i++) {
      const key = dateOf(weekStart + i * 86400000)
      dayMap[key] = { date: key, count: 0 }
    }
    week.forEach((r) => {
      if (r.status === 'cancelled') return
      const key = dateOf(r.createdAt)
      if (dayMap[key]) dayMap[key].count++
      if (r.createdAt >= today) stats.todayBookings++
      if (r.checkInAt && r.checkInAt >= today) stats.todayCheckIns++
    })
    const daily = Object.keys(dayMap).sort().map((k) => dayMap[k])
    stats.noShowRate = stats.todayBookings
      ? Math.round(stats.todayNoShows / stats.todayBookings * 100) : 0

    const areaCount = {}
    (areaRes.data || []).forEach((a) => { areaCount[a._id] = { _id: a._id, name: a.name, total: 0, used: 0 } })
    seats.forEach((s) => {
      const a = areaCount[s.areaId]
      if (!a) return
      a.total++
      if (s.status !== 'free' && s.status !== 'maintenance') a.used++
    })
    const areas = Object.keys(areaCount).map((k) => areaCount[k])

    const logs = (logRes.data || []).map((l) => ({
      _id: l._id, actionText: l.action || '操作', detail: l.detail || '', createdAt: l.createdAt
    }))
    return ok({ stats, areas, daily, logs, serverTime: now })
  } catch (err) { return fail('INTERNAL', err.message || '看板数据读取失败') }
}
