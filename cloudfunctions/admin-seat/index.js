// 微信云开发云函数：统一响应 { ok:true, data } / { ok:false, code, message }
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const TZ_OFFSET = 8 * 3600000 // 统一按北京时间（UTC+8）计算，云函数运行在 UTC
const COL = {
  FLOORS: 'floors', AREAS: 'areas', SEATS: 'seats', RESERVATIONS: 'reservations',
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
    const now = Date.now()

    if (action === 'list') {
      const [floors, areas, seats] = await Promise.all([
        db.collection(COL.FLOORS).limit(100).get().catch(() => ({ data: [] })),
        db.collection(COL.AREAS).limit(100).get(),
        db.collection(COL.SEATS).limit(500).get()
      ])
      const floorMap = {}
      ;(floors.data || []).forEach((f) => { floorMap[f._id] = f })
      const decoratedAreas = (areas.data || []).map((a) => Object.assign({}, a, {
        floorName: floorMap[a.floorId] ? floorMap[a.floorId].name : (a.floor || '未分层')
      }))
      return ok({ floors: floors.data || [], areas: decoratedAreas, seats: seats.data || [] })
    }

    if (action === 'saveArea') {
      const name = String(event.name || '').trim().slice(0, 24)
      if (!name) return fail('RULE_INVALID', '请填写分区名称')
      const exist = await db.collection(COL.AREAS).where({ name }).count()
      if (exist.total > 0) return fail('RULE_INVALID', '同名分区已存在')
      const count = await db.collection(COL.AREAS).count()
      let floorId = String(event.floorId || '').trim()
      let floorName = ''
      if (floorId) {
        const floorRes = await db.collection(COL.FLOORS).doc(floorId).get().catch(() => null)
        if (!floorRes || !floorRes.data) return fail('NOT_FOUND', '所属楼层不存在')
        floorName = floorRes.data.name
      }
      const doc = {
        code: 'AREA-' + Date.now().toString().slice(-6),
        name, floor: floorName || String(event.floor || '').trim().slice(0, 40),
        floorId, floorName,
        prefix: String(event.prefix || '').trim().slice(0, 8).toUpperCase(),
        seatCount: 0,
        description: String(event.description || '').trim().slice(0, 120),
        sort: count.total + 1, enabled: true, createdAt: now
      }
      const added = await db.collection(COL.AREAS).add({ data: doc })
      await writeLog(openid, '新增分区', name)
      return ok({ _id: added._id })
    }

    if (action === 'saveSeat') {
      const code = String(event.code || '').trim().slice(0, 16)
      const areaId = event.areaId || ''
      if (!code || !areaId) return fail('RULE_INVALID', '编号与分区为必填')
      const areaRes = await db.collection(COL.AREAS).doc(areaId).get().catch(() => null)
      if (!areaRes || !areaRes.data) return fail('NOT_FOUND', '所属分区不存在')
      const area = areaRes.data
      const allowed = ['free', 'maintenance', 'walk_in']
      const status = allowed.indexOf(event.status) >= 0 ? event.status : 'free'
      const data = {
        code, areaId, areaName: area.name, floor: area.floor || '',
        status, power: !!event.power, nearWindow: !!event.nearWindow,
        quiet: !!event.quiet, note: String(event.note || '').trim().slice(0, 80),
        updatedAt: now
      }
      if (event._id) {
        const old = await db.collection(COL.SEATS).doc(event._id).get().catch(() => null)
        if (!old || !old.data) return fail('NOT_FOUND', '座位不存在')
        const active = await db.collection(COL.RESERVATIONS)
          .where({ seatId: event._id, status: _.in(ACTIVE_STATUS) }).count()
        if (active.total > 0 && status !== old.data.status) {
          return fail('STATUS_INVALID', '该座位存在进行中的预约，暂不可修改状态')
        }
        await db.collection(COL.SEATS).doc(event._id).update({ data })
        await writeLog(openid, '编辑座位', code + ' ' + status)
        return ok({ _id: event._id, updated: true })
      }
      const dup = await db.collection(COL.SEATS).where({ code }).count()
      if (dup.total > 0) return fail('RULE_INVALID', '座位编号已存在')
      const added = await db.collection(COL.SEATS).add({ data: Object.assign({ currentReservationId: '', createdAt: now }, data) })
      await writeLog(openid, '新增座位', code)
      return ok({ _id: added._id })
    }

    if (action === 'batchCreate') {
      const areaId = event.areaId || ''
      const prefix = String(event.prefix || '').trim().slice(0, 8)
      const count = Number(event.count)
      const startNo = Number(event.startNo) || 1
      if (!areaId || !prefix || !(count >= 1 && count <= 60)) return fail('RULE_INVALID', '参数不合法')
      const areaRes = await db.collection(COL.AREAS).doc(areaId).get().catch(() => null)
      if (!areaRes || !areaRes.data) return fail('NOT_FOUND', '所属分区不存在')
      const area = areaRes.data
      let created = 0
      for (let i = 0; i < count; i++) {
        const no = startNo + i
        const code = prefix + '-' + pad(no)
        const dup = await db.collection(COL.SEATS).where({ code }).count()
        if (dup.total > 0) continue
        await db.collection(COL.SEATS).add({
          data: {
            code, areaId, areaName: area.name, floor: area.floor || '',
            status: 'free', power: !!event.power, nearWindow: !!event.nearWindow,
            quiet: !!event.quiet, note: '', currentReservationId: '',
            createdAt: now, updatedAt: now
          }
        })
        created++
      }
      await writeLog(openid, '批量生成座位', area.name + ' ' + prefix + ' 新增 ' + created + ' 席')
      return ok({ created })
    }

    if (action === 'removeSeat') {
      const id = event._id || ''
      const active = await db.collection(COL.RESERVATIONS)
        .where({ seatId: id, status: _.in(ACTIVE_STATUS) }).count()
      if (active.total > 0) return fail('STATUS_INVALID', '该座位存在进行中的预约，无法删除')
      const old = await db.collection(COL.SEATS).doc(id).get().catch(() => null)
      if (!old || !old.data) return fail('NOT_FOUND', '座位不存在')
      await db.collection(COL.SEATS).doc(id).remove()
      await writeLog(openid, '删除座位', old.data.code)
      return ok({ removed: true })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '操作失败') }
}
