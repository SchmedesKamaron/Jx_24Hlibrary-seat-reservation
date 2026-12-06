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
    const users = db.collection(COL.USERS)
    const res = await users.where({ openid }).limit(1).get()
    let user

    if (!res.data.length) {
      const doc = {
        openid, nickName: '', avatarUrl: '', role: 'reader',
        credit: 100, noShowCount: 0, totalBookings: 0,
        blacklisted: false, blacklistUntil: 0,
        createdAt: now, lastLoginAt: now
      }
      const added = await users.add({ data: doc })
      user = Object.assign({ _id: added._id }, doc)
    } else {
      user = res.data[0]
      const patch = { lastLoginAt: now }
      // 限制期已过则自动解除
      if (user.blacklisted && user.blacklistUntil && user.blacklistUntil <= now) {
        patch.blacklisted = false
        patch.blacklistUntil = 0
      }
      if (event.action === 'updateProfile' && typeof event.nickName === 'string') {
        patch.nickName = String(event.nickName).trim().slice(0, 12)
      }
      await users.doc(user._id).update({ data: patch })
      user = Object.assign({}, user, patch)
    }

    if (event.action === 'updateProfile') {
      await writeLog(openid, '更新资料', '设置昵称')
    }
    return ok({
      _id: user._id, openid, nickName: user.nickName || '',
      role: user.role || 'reader', credit: user.credit == null ? 100 : user.credit,
      noShowCount: user.noShowCount || 0, totalBookings: user.totalBookings || 0,
      blacklisted: !!user.blacklisted,
      shortId: String(openid).slice(-8)
    })
  } catch (err) { return fail('INTERNAL', err.message || '登录异常') }
}
