// 微信云开发云函数：座位总览。分页读取全量座位，避免单次 100/500 条上限导致统计不完整。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { FLOORS: 'floors', AREAS: 'areas', SEATS: 'seats', RULES: 'rules', NOTICES: 'notices' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
const DEFAULT_RULES = {
  key: 'default', maxAdvanceDays: 2, slotMinutes: 30, maxDurationMinutes: 240,
  dailyMaxBookings: 2, openMinutes: 0, closeMinutes: 1440,
  checkInGraceMinutes: 15, tempLeaveMinutes: 50, noShowLimit: 3, blacklistDays: 7
}
async function getAll(collectionName, orderField, direction) {
  const result = []
  const pageSize = 100
  for (let page = 0; page < 1000; page++) {
    const res = await db.collection(collectionName).orderBy(orderField, direction).skip(page * pageSize).limit(pageSize).get()
    const list = res.data || []
    result.push(...list)
    if (list.length < pageSize) return result
  }
  throw new Error(collectionName + ' 数据量超过安全读取上限')
}

exports.main = async () => {
  try {
    const [floors, areas, seats, noticeRes] = await Promise.all([
      getAll(COL.FLOORS, 'sort', 'asc').catch(() => []),
      getAll(COL.AREAS, 'sort', 'asc'),
      getAll(COL.SEATS, 'code', 'asc'),
      db.collection(COL.NOTICES).where({ published: true }).orderBy('pinned', 'desc').orderBy('createdAt', 'desc').limit(1).get()
    ])
    const stats = {
      total: seats.length, free: 0, reserved: 0, occupied: 0,
      temporary: 0, walkIn: 0, maintenance: 0, freeRate: 0, areaCount: areas.length, floorCount: floors.length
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
    const floorMap = {}
    floors.forEach((f) => { floorMap[f._id] = f })
    const decoratedAreas = areas.map((a) => Object.assign({}, a, areaCount[a._id] || { total: 0, free: 0 }, {
      floorName: floorMap[a.floorId] ? floorMap[a.floorId].name : (a.floor || '未分层')
    }))
    const decoratedFloors = floors.map((f) => ({
      _id: f._id, name: f.name, sort: f.sort,
      roomCount: decoratedAreas.filter((a) => a.floorId === f._id).length,
      seatCount: decoratedAreas.filter((a) => a.floorId === f._id).reduce((s, a) => s + a.total, 0)
    }))
    const ruleRes = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get().catch(() => ({ data: [] }))
    const rules = ruleRes.data.length ? Object.assign({}, DEFAULT_RULES, ruleRes.data[0]) : DEFAULT_RULES
    return ok({
      floors: decoratedFloors,
      areas: decoratedAreas,
      seats: seats.map((s) => ({
        _id: s._id, areaId: s.areaId, areaName: s.areaName || '', code: s.code,
        status: s.status, power: !!s.power, nearWindow: !!s.nearWindow,
        quiet: !!s.quiet, floor: s.floor || '', floorId: s.floorId || '',
        note: s.note || '', updatedAt: s.updatedAt || 0
      })),
      stats, rules, notices: noticeRes.data || [],
      pagination: { page: 1, pageSize: seats.length, total: seats.length, hasMore: false },
      updatedAt: Date.now()
    })
  } catch (err) { return fail('INTERNAL', err.message || '座位数据读取失败') }
}
