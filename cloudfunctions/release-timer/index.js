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


// 定时触发器：每 5 分钟执行一次（config.json）。
// 也可由管理端「立即执行逾期清理」以 { action: 'run' } 手动调用。
exports.main = async (event) => {
  try {
    const manual = event.action === 'run'
    if (manual && !await requireAdmin(getOpenid())) {
      return fail('NO_PERMISSION', '当前账号没有管理权限')
    }
    const now = Date.now()
    const rules = await getRules()
    const result = { noShows: 0, tempTimeouts: 0, autoFinished: 0, releasedSeats: 0, blockedUsers: 0 }
    const orders = db.collection(COL.RESERVATIONS)
    const seats = db.collection(COL.SEATS)

    // 1) 逾期未签到 -> 爽约，释放座位并累计违规
    const pending = await orders.where({ status: 'booked', checkInDeadline: _.lt(now) }).limit(100).get()
    for (const r of (pending.data || [])) {
      await orders.doc(r._id).update({ data: { status: 'no_show', cancelAt: now, remark: '逾期未签到，系统自动释放' } })
      await seats.doc(r.seatId).update({ data: { status: 'free', currentReservationId: '', updatedAt: now } })
      await db.collection(COL.VIOLATIONS).add({
        data: {
          openid: r.openid, reservationId: r._id, seatCode: r.seatCode,
          type: 'no_show', detail: r.date + ' ' + r.startClock + ' 预约未签到',
          handled: false, createdAt: now
        }
      })
      const uRes = await db.collection(COL.USERS).where({ openid: r.openid }).limit(1).get()
      if (uRes.data.length) {
        const u = uRes.data[0]
        const count = (u.noShowCount || 0) + 1
        const patch = { noShowCount: count, credit: Math.max(0, (u.credit == null ? 100 : u.credit) - 10) }
        if (count >= (rules.noShowLimit || 3)) {
          patch.blacklisted = true
          patch.blacklistUntil = now + (rules.blacklistDays || 7) * 86400000
          result.blockedUsers++
        }
        await db.collection(COL.USERS).doc(u._id).update({ data: patch })
      }
      result.noShows++
      result.releasedSeats++
    }

    // 2) 暂离超时 -> 自动释放（与馆内「50 分钟座位保留」制度衔接）
    const temps = await orders.where({ status: 'temporary', leaveDeadline: _.lt(now) }).limit(100).get()
    for (const r of (temps.data || [])) {
      await orders.doc(r._id).update({ data: { status: 'expired', finishAt: now, leaveDeadline: 0, remark: '暂离超时，系统自动释放' } })
      await seats.doc(r.seatId).update({ data: { status: 'free', currentReservationId: '', updatedAt: now } })
      await db.collection(COL.VIOLATIONS).add({
        data: {
          openid: r.openid, reservationId: r._id, seatCode: r.seatCode,
          type: 'temp_timeout', detail: '暂离超过 ' + (rules.tempLeaveMinutes || 50) + ' 分钟未返回',
          handled: false, createdAt: now
        }
      })
      result.tempTimeouts++
      result.releasedSeats++
    }

    // 3) 使用时段结束 -> 自动完成并释放
    const ended = await orders.where({ status: 'checked_in', endTs: _.lt(now) }).limit(100).get()
    for (const r of (ended.data || [])) {
      await orders.doc(r._id).update({ data: { status: 'finished', finishAt: now, remark: '使用时段结束，系统自动完成' } })
      await seats.doc(r.seatId).update({ data: { status: 'free', currentReservationId: '', updatedAt: now } })
      result.autoFinished++
      result.releasedSeats++
    }

    if (result.releasedSeats > 0) {
      await writeLog(getOpenid(), '定时清理', '释放 ' + result.releasedSeats + ' 席 / 爽约 ' + result.noShows + ' 条 / 暂离超时 ' + result.tempTimeouts + ' 条')
    }
    return ok(Object.assign({ ranAt: now }, result))
  } catch (err) { return fail('INTERNAL', err.message || '定时清理异常') }
}
