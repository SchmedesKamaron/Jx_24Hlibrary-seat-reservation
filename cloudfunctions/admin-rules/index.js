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
    const action = event.action || 'get'
    if (action === 'get') return ok({ rules: await getRules() })

    if (action === 'save') {
      const r = event.rules || {}
      const keys = ['maxAdvanceDays', 'slotMinutes', 'maxDurationMinutes', 'dailyMaxBookings',
                    'openMinutes', 'closeMinutes', 'checkInGraceMinutes',
                    'tempLeaveMinutes', 'noShowLimit', 'blacklistDays']
      const patch = { key: 'default', updatedAt: Date.now(), updatedBy: String(openid).slice(-8) }
      for (const k of keys) {
        const n = Number(r[k])
        if (!Number.isFinite(n)) return fail('RULE_INVALID', k + ' 必须为数字')
        patch[k] = n
      }
      if (patch.maxAdvanceDays < 0 || patch.maxAdvanceDays > 7 ||
          patch.slotMinutes < 10 || patch.slotMinutes > 120 ||
          patch.maxDurationMinutes < 30 || patch.maxDurationMinutes > 720 ||
          patch.openMinutes < 0 || patch.closeMinutes > 1440 ||
          patch.closeMinutes <= patch.openMinutes ||
          patch.checkInGraceMinutes < 0 || patch.checkInGraceMinutes > 60 ||
          patch.tempLeaveMinutes < 10 || patch.tempLeaveMinutes > 180 ||
          patch.noShowLimit < 1 || patch.blacklistDays < 1 ||
          patch.dailyMaxBookings < 1) {
        return fail('RULE_INVALID', '规则参数超出允许范围')
      }
      const exist = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
      if (exist.data.length) await db.collection(COL.RULES).doc(exist.data[0]._id).update({ data: patch })
      else await db.collection(COL.RULES).add({ data: patch })
      await writeLog(openid, '更新预约规则', '暂离 ' + patch.tempLeaveMinutes + ' 分 / 签到宽限 ' + patch.checkInGraceMinutes + ' 分')
      return ok({ rules: Object.assign({}, DEFAULT_RULES, patch) })
    }
    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '规则操作失败') }
}
