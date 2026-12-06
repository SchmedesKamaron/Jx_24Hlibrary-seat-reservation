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
    const action = event.action || 'list'
    const openid = getOpenid()

    if (action === 'list') {
      const res = await db.collection(COL.NOTICES).where({ published: true })
        .orderBy('createdAt', 'desc').limit(50).get()
      const list = (res.data || []).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
      return ok({ list })
    }

    if (action === 'detail') {
      const res = await db.collection(COL.NOTICES).doc(event.id || '').get().catch(() => null)
      const n = res && res.data
      if (!n || !n.published) return ok({ notice: null })
      return ok({ notice: n })
    }

    // 以下为管理端操作
    if (!await requireAdmin(openid)) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const now = Date.now()

    if (action === 'adminList') {
      const res = await db.collection(COL.NOTICES).orderBy('createdAt', 'desc').limit(100).get()
      return ok({ list: res.data || [] })
    }

    if (action === 'save') {
      const title = String(event.title || '').trim().slice(0, 60)
      const content = String(event.content || '').trim().slice(0, 3000)
      if (!title || !content) return fail('RULE_INVALID', '标题与正文不能为空')
      const data = {
        title, content,
        summary: content.replace(/\n/g, ' ').slice(0, 80),
        type: event.type === 'guide' ? 'guide' : 'notice',
        pinned: !!event.pinned, published: !!event.published,
        updatedAt: now, updatedBy: String(openid).slice(-8)
      }
      if (event._id) {
        await db.collection(COL.NOTICES).doc(event._id).update({ data })
        await writeLog(openid, '编辑公告', title)
        return ok({ _id: event._id })
      }
      const added = await db.collection(COL.NOTICES).add({ data: Object.assign({ createdAt: now, createdBy: String(openid).slice(-8) }, data) })
      await writeLog(openid, '新建公告', title)
      return ok({ _id: added._id })
    }

    if (action === 'setPublished') {
      await db.collection(COL.NOTICES).doc(event._id || '').update({
        data: { published: !!event.published, updatedAt: now }
      })
      await writeLog(openid, event.published ? '发布公告' : '下线公告', event._id)
      return ok({ updated: true })
    }

    if (action === 'remove') {
      await db.collection(COL.NOTICES).doc(event._id || '').remove()
      await writeLog(openid, '删除公告', event._id)
      return ok({ removed: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '公告操作失败') }
}
