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
    if (!await requireAdmin(openid)) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const action = event.action || 'list'

    if (action === 'list') {
      const [vRes, uRes] = await Promise.all([
        db.collection(COL.VIOLATIONS).orderBy('createdAt', 'desc').limit(100).get(),
        db.collection(COL.USERS).where({ blacklisted: true }).limit(100).get()
      ])
      return ok({ violations: vRes.data || [], blacklist: uRes.data || [] })
    }

    if (action === 'handle') {
      const res = await db.collection(COL.VIOLATIONS).doc(event.violationId || '').get().catch(() => null)
      if (!res || !res.data) return fail('NOT_FOUND', '违规记录不存在')
      const v = res.data
      if (v.handled) return ok({ handled: true })
      await db.collection(COL.VIOLATIONS).doc(v._id).update({
        data: { handled: true, handledBy: String(openid).slice(-8), handledAt: Date.now() }
      })
      const uRes = await db.collection(COL.USERS).where({ openid: v.openid }).limit(1).get()
      if (uRes.data.length) {
        const u = uRes.data[0]
        const count = Math.max(0, (u.noShowCount || 0) - 1)
        const credit = Math.min(100, (u.credit == null ? 100 : u.credit) + 5)
        await db.collection(COL.USERS).doc(u._id).update({
          data: { noShowCount: count, credit }
        })
      }
      await writeLog(openid, '违规申诉通过', v.seatCode || v._id)
      return ok({ handled: true })
    }

    if (action === 'unblock') {
      const target = event.openid || ''
      const uRes = await db.collection(COL.USERS).where({ openid: target }).limit(1).get()
      if (!uRes.data.length) return fail('NOT_FOUND', '用户不存在')
      await db.collection(COL.USERS).doc(uRes.data[0]._id).update({
        data: { blacklisted: false, blacklistUntil: 0, noShowCount: 0, credit: 100 }
      })
      await writeLog(openid, '解除预约限制', String(target).slice(-8))
      return ok({ unblocked: true })
    }

    if (action === 'block') {
      const rules = await getRules()
      const days = Number(event.days) || rules.blacklistDays
      const uRes = await db.collection(COL.USERS).where({ openid: event.openid || '' }).limit(1).get()
      if (!uRes.data.length) return fail('NOT_FOUND', '用户不存在')
      await db.collection(COL.USERS).doc(uRes.data[0]._id).update({
        data: { blacklisted: true, blacklistUntil: Date.now() + days * 86400000 }
      })
      await writeLog(openid, '手动限制预约', String(event.openid).slice(-8) + ' ' + days + ' 天')
      return ok({ blocked: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '违规处理失败') }
}
