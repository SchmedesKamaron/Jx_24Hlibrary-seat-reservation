// 微信云开发云函数：定时释放。条件更新取得处理权，事务内完成座位、违规和信用变更。
const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = {
  RESERVATIONS: 'reservations', SEATS: 'seats', USERS: 'users', RULES: 'rules',
  VIOLATIONS: 'violations', LOGS: 'operationLogs', SLOT_LOCKS: 'seatSlotLocks'
}
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
function getOpenid() { return cloud.getWXContext().OPENID || '' }
function lockId(seatId, date, minute) {
  return 'slot_' + crypto.createHash('sha1').update(seatId + '|' + date + '|' + minute).digest('hex').slice(0, 32)
}
function violationId(reservationId, type) {
  return 'vio_' + crypto.createHash('sha1').update(reservationId + '|' + type).digest('hex').slice(0, 32)
}
async function getRules() {
  const defaults = { noShowLimit: 3, blacklistDays: 7, tempLeaveMinutes: 50 }
  try {
    const res = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
    return res.data.length ? Object.assign(defaults, res.data[0]) : defaults
  } catch (e) { return defaults }
}
async function requireAdmin(openid) {
  if (!openid) return false
  try {
    const res = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const u = res.data[0]
    return !!u && (u.role === 'admin' || u.role === 'super_admin')
  } catch (e) { return false }
}
async function writeLog(openid, action, detail) {
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}

async function processReservation(r, job, rules, now) {
  const transaction = await db.startTransaction()
  try {
    const changed = await transaction.collection(COL.RESERVATIONS)
      .where({ _id: r._id, status: job.from })
      .update({ data: job.patch(now) })
    if (!changed.stats || changed.stats.updated !== 1) {
      await transaction.rollback()
      return { processed: false, reason: 'already_changed' }
    }

    await transaction.collection(COL.SEATS).where({ _id: r.seatId, currentReservationId: r._id }).update({
      data: { status: 'free', currentReservationId: '', updatedAt: now }
    })
    const slotSize = Number(r.slotMinutes) || 30
    for (let minute = r.startMinutes; minute < r.endMinutes; minute += slotSize) {
      await transaction.collection(COL.SLOT_LOCKS).doc(lockId(r.seatId, r.date, minute)).remove()
    }

    let blocked = false
    if (job.violation) {
      const userRes = await transaction.collection(COL.USERS).where({ openid: r.openid }).limit(1).get()
      const user = userRes.data[0]
      if (job.type === 'no_show') {
        const count = (user ? Number(user.noShowCount || 0) : 0) + 1
        const patch = { noShowCount: _.inc(1), credit: _.inc(-10) }
        if (user && count >= Number(rules.noShowLimit || 3)) {
          patch.blacklisted = true
          patch.blacklistUntil = now + Number(rules.blacklistDays || 7) * 86400000
          blocked = !user.blacklisted || !user.blacklistUntil || user.blacklistUntil <= now
        }
        if (user) await transaction.collection(COL.USERS).doc(user._id).update({ data: patch })
      }
      await transaction.collection(COL.VIOLATIONS).doc(violationId(r._id, job.type)).set({
        data: {
          openid: r.openid, reservationId: r._id, seatCode: r.seatCode,
          type: job.type, detail: job.detail(r), handled: false, handledBy: '', handledAt: 0,
          creditDelta: job.type === 'no_show' ? -10 : 0,
          noShowDelta: job.type === 'no_show' ? 1 : 0,
          blacklistApplied: blocked, createdAt: now
        }
      })
    }
    await transaction.commit()
    return { processed: true, blocked }
  } catch (err) {
    await transaction.rollback().catch(() => {})
    throw err
  }
}

async function scanAndProcess(baseWhere, job, rules, now, result, errors) {
  let lastId = ''
  let pages = 0
  while (pages < 100) {
    pages++
    const where = Object.assign({}, baseWhere)
    if (lastId) where._id = _.gt(lastId)
    let res
    try {
      res = await db.collection(COL.RESERVATIONS).where(where).orderBy('_id', 'asc').limit(100).get()
    } catch (err) {
      errors.push({ stage: job.name, message: err.message || String(err) })
      break
    }
    const list = res.data || []
    for (const r of list) {
      lastId = r._id
      try {
        const outcome = await processReservation(r, job, rules, now)
        if (outcome.processed) {
          result[job.resultKey]++
          result.releasedSeats++
          if (outcome.blocked) result.blockedUsers++
        } else result.skipped++
      } catch (err) {
        result.failed++
        if (errors.length < 20) errors.push({ stage: job.name, reservationId: r._id, message: err.message || String(err) })
      }
    }
    if (list.length < 100) break
  }
  if (pages >= 100) errors.push({ stage: job.name, message: '达到单轮最大页数，剩余记录下轮继续' })
}

// 定时触发器：每 5 分钟执行一次（config.json）。管理端可以 { action: 'run' } 手动调用。
exports.main = async (event) => {
  try {
    event = event || {}
    if (event.action === 'run' && !await requireAdmin(getOpenid())) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const now = Date.now()
    const rules = await getRules()
    const result = { noShows: 0, tempTimeouts: 0, autoFinished: 0, releasedSeats: 0, blockedUsers: 0, skipped: 0, failed: 0 }
    const errors = []

    await scanAndProcess({ status: 'booked', checkInDeadline: _.lt(now) }, {
      name: 'no_show', from: 'booked', type: 'no_show', resultKey: 'noShows',
      patch: (ts) => ({ status: 'no_show', cancelAt: ts, remark: '逾期未签到，系统自动释放' }),
      detail: (r) => r.date + ' ' + r.startClock + ' 预约未签到',
      violation: true
    }, rules, now, result, errors)

    await scanAndProcess({ status: 'temporary', leaveDeadline: _.lt(now), endTs: _.gt(now) }, {
      name: 'temp_timeout', from: 'temporary', type: 'temp_timeout', resultKey: 'tempTimeouts',
      patch: (ts) => ({ status: 'expired', finishAt: ts, leaveDeadline: 0, remark: '暂离超时，系统自动释放' }),
      detail: () => '暂离超过 ' + (rules.tempLeaveMinutes || 50) + ' 分钟未返回',
      violation: true
    }, rules, now, result, errors)

    await scanAndProcess({ status: 'checked_in', endTs: _.lt(now) }, {
      name: 'finished', from: 'checked_in', resultKey: 'autoFinished',
      patch: (ts) => ({ status: 'finished', finishAt: ts, leaveDeadline: 0, remark: '使用时段结束，系统自动完成' }),
      violation: false
    }, rules, now, result, errors)

    // 暂离状态跨过预约结束时间时按正常结束处理，不产生暂离超时违规。
    await scanAndProcess({ status: 'temporary', endTs: _.lte(now) }, {
      name: 'temporary_finished', from: 'temporary', resultKey: 'autoFinished',
      patch: (ts) => ({ status: 'finished', finishAt: ts, leaveDeadline: 0, remark: '预约时段结束，系统自动完成' }),
      violation: false
    }, rules, now, result, errors)

    await writeLog(getOpenid(), '定时清理', {
      ranAt: now, result, errors, operator: getOpenid() || 'system', result: errors.length ? 'partial' : 'success'
    })
    return ok(Object.assign({ ranAt: now }, result, { errors }))
  } catch (err) { return fail('INTERNAL', err.message || '定时清理异常') }
}
