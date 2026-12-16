// 微信云开发云函数：楼层 / 自习室 / 座位配置管理。
// 统一响应 { ok:true, data } / { ok:false, code, message }
// 设计要点：自习室沿用 areas 集合（新增 floorId / seatCount / prefix / properties），
// 座位沿用 seats 集合（areaId 指向自习室）。这样既有预约、订单、看板逻辑无需改动。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COL = {
  FLOORS: 'floors', AREAS: 'areas', SEATS: 'seats',
  RESERVATIONS: 'reservations', USERS: 'users', LOGS: 'operationLogs'
}
const ACTIVE_STATUS = ['booked', 'checked_in', 'temporary']
const MAX_SEATS_PER_ROOM = 200
const MAX_ROOMS_PER_FLOOR = 100

const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
const pad = (n) => n < 10 ? '0' + n : '' + n
const now = () => Date.now()

async function requireAdmin(openid) {
  if (!openid) return false
  try {
    const res = await db.collection(COL.USERS).where({ openid }).limit(1).get()
    const u = res.data[0]
    return !!u && (u.role === 'admin' || u.role === 'super_admin')
  } catch (e) { return false }
}

async function writeLog(openid, action, detail) {
  try {
    await db.collection(COL.LOGS).add({
      data: { openid: openid || '', action, detail: String(detail || '').slice(0, 200), createdAt: now() }
    })
  } catch (e) { /* 日志失败不影响主流程 */ }
}

// 分页读取整个集合，规避云数据库单次 100 条上限
async function getAll(name, orderField, direction) {
  const result = []
  const pageSize = 100
  for (let page = 0; page < 1000; page++) {
    let q = db.collection(name)
    if (orderField) q = q.orderBy(orderField, direction || 'asc')
    const res = await q.skip(page * pageSize).limit(pageSize).get()
    const list = res.data || []
    result.push(...list)
    if (list.length < pageSize) return result
  }
  throw new Error(name + ' 数据量超过安全读取上限')
}

async function getFloorMap() {
  const list = await getAll(COL.FLOORS, 'sort', 'asc')
  const map = {}
  list.forEach((f) => { map[f._id] = f })
  return map
}

// 统计每个自习室的实际席位数量与楼层名称
function decorate(areas, seats, floorMap) {
  const stat = {}
  seats.forEach((s) => {
    const key = s.areaId
    stat[key] = stat[key] || { seatCountActual: 0, freeCount: 0 }
    stat[key].seatCountActual++
    if (s.status === 'free') stat[key].freeCount++
  })
  return areas.map((a) => {
    const c = stat[a._id] || { seatCountActual: 0, freeCount: 0 }
    const floor = floorMap[a.floorId] || null
    const configured = !!String(a.prefix || '').trim()
    return Object.assign({}, a, {
      floorName: floor ? floor.name : (a.floorName || '未分层'),
      actualCount: c.seatCountActual,
      freeCount: c.freeCount,
      configured,
      needSync: configured && Number(a.seatCount || 0) !== c.seatCountActual
    })
  })
}

// 生成座位编号：prefix + '-' + 两位序号（超过 99 自然扩展三位）
function seatCode(prefix, no) { return prefix + '-' + pad(no) }

// 让自习室的实际座位数与配置一致。
// - 缺少的座位：按配置前缀补齐
// - 多余的座位：仅删除无进行中预约的座位，避免影响读者
async function syncRoomSeats(room, openid) {
  const target = Math.max(0, Math.min(MAX_SEATS_PER_ROOM, Number(room.seatCount) || 0))
  const prefix = String(room.prefix || '').trim().slice(0, 8).toUpperCase() || 'S'
  const floorMap = await getFloorMap()
  const floor = floorMap[room.floorId]
  const allSeats = await getAll(COL.SEATS, 'code', 'asc')
  const roomSeats = allSeats.filter((s) => s.areaId === room._id)
  const expected = {}
  for (let i = 1; i <= target; i++) expected[seatCode(prefix, i)] = true

  const existedCodes = {}
  roomSeats.forEach((s) => { existedCodes[s.code] = s })
  let created = 0
  let removed = 0
  let keptDueToReservation = 0
  let conflicts = 0

  // 1) 补齐缺失座位
  const stamp = now()
  for (let i = 1; i <= target; i++) {
    const code = seatCode(prefix, i)
    if (existedCodes[code]) continue
    // 全局座位编号唯一（沿用既有约束）
    const dup = allSeats.some((s) => s.code === code)
    if (dup) { conflicts++; continue }
    const seat = {
      code, areaId: room._id, areaName: room.name,
      floor: floor ? floor.name : (room.floor || ''),
      floorId: room.floorId || '',
      status: 'free',
      power: !!room.power, nearWindow: !!room.nearWindow, quiet: !!room.quiet,
      note: '', currentReservationId: '', createdAt: stamp, updatedAt: stamp,
      generatedBy: 'admin-space'
    }
    try {
      await db.collection(COL.SEATS).add({ data: seat })
      allSeats.push(Object.assign({ _id: '' }, seat))
      existedCodes[code] = seat
      created++
    } catch (e) { conflicts++ }
  }

  // 2) 清理超出配置数量的座位（有进行中预约的保留）
  const toRemove = roomSeats.filter((s) => !expected[s.code])
  for (const s of toRemove) {
    const active = await db.collection(COL.RESERVATIONS)
      .where({ seatId: s._id, status: _.in(ACTIVE_STATUS) }).count()
    if (active.total > 0) { keptDueToReservation++; continue }
    try {
      await db.collection(COL.SEATS).doc(s._id).remove()
      removed++
    } catch (e) { /* 单条删除失败不影响整体 */ }
  }

  // 3) 回写同步时间
  try {
    await db.collection(COL.AREAS).doc(room._id).update({
      data: { seatCount: target, prefix, lastSyncedAt: stamp, updatedAt: stamp }
    })
  } catch (e) { /* 忽略 */ }

  await writeLog(openid, '同步自习室座位', room.name + ' 配置 ' + target + ' 席，新增 ' + created + '，删除 ' + removed)
  return { created, removed, keptDueToReservation, conflicts, target }
}

exports.main = async (event) => {
  try {
    const openid = cloud.getWXContext().OPENID || ''
    if (!await requireAdmin(openid)) return fail('NO_PERMISSION', '当前账号没有管理权限')
    const action = event.action || 'list'
    const stamp = now()

    if (action === 'list') {
      const [floors, areas, seats] = await Promise.all([
        getAll(COL.FLOORS, 'sort', 'asc'),
        getAll(COL.AREAS, 'sort', 'asc'),
        getAll(COL.SEATS, 'code', 'asc')
      ])
      const floorMap = {}
      floors.forEach((f) => { floorMap[f._id] = f })
      const decorated = decorate(areas, seats, floorMap)
      const floorRows = floors.map((f) => ({
        ...f,
        roomCount: decorated.filter((a) => a.floorId === f._id).length,
        seatCount: decorated.filter((a) => a.floorId === f._id)
          .reduce((sum, a) => sum + a.actualCount, 0)
      }))
      const unassigned = decorated.filter((a) => !a.floorId || !floorMap[a.floorId])
      return ok({ floors: floorRows, rooms: decorated, unassigned, seats })
    }

    if (action === 'saveFloor') {
      const name = String(event.name || '').trim().slice(0, 30)
      if (!name) return fail('RULE_INVALID', '请填写楼层名称')
      const all = await getAll(COL.FLOORS, 'sort', 'asc')
      const dup = all.find((f) => f.name === name && f._id !== event._id)
      if (dup) return fail('RULE_INVALID', '同名楼层已存在')
      if (event._id) {
        const old = await db.collection(COL.FLOORS).doc(event._id).get().catch(() => null)
        if (!old) return fail('NOT_FOUND', '楼层不存在')
        await db.collection(COL.FLOORS).doc(event._id).update({
          data: { name, sort: Number(event.sort) || old.data.sort || all.length + 1, updatedAt: stamp }
        })
        await writeLog(openid, '编辑楼层', name)
        return ok({ _id: event._id, updated: true })
      }
      const added = await db.collection(COL.FLOORS).add({
        data: {
          code: 'FLOOR-' + stamp.toString().slice(-6), name,
          sort: Number(event.sort) || all.length + 1, enabled: true, createdAt: stamp
        }
      })
      await writeLog(openid, '新增楼层', name)
      return ok({ _id: added._id })
    }

    if (action === 'removeFloor') {
      const id = event._id || ''
      const rooms = await getAll(COL.AREAS)
      const used = rooms.filter((a) => a.floorId === id)
      if (used.length) return fail('STATUS_INVALID', '该楼层下仍有 ' + used.length + ' 个自习室，请先删除或移动')
      const old = await db.collection(COL.FLOORS).doc(id).get().catch(() => null)
      if (!old) return fail('NOT_FOUND', '楼层不存在')
      await db.collection(COL.FLOORS).doc(id).remove()
      await writeLog(openid, '删除楼层', old.data.name)
      return ok({ removed: true })
    }

    if (action === 'saveRoom') {
      const name = String(event.name || '').trim().slice(0, 30)
      const floorId = event.floorId || ''
      const prefix = String(event.prefix || '').trim().slice(0, 8).toUpperCase()
      const seatCount = Math.max(0, Math.min(MAX_SEATS_PER_ROOM, Number(event.seatCount) || 0))
      if (!name || !floorId || !prefix) return fail('RULE_INVALID', '自习室名称、楼层与编号前缀为必填')
      const floor = await db.collection(COL.FLOORS).doc(floorId).get().catch(() => null)
      if (!floor || !floor.data) return fail('NOT_FOUND', '所属楼层不存在')

      const allRooms = await getAll(COL.AREAS)
      const conflict = allRooms.find((a) => a.floorId === floorId && a.name === name && a._id !== event._id)
      if (conflict) return fail('RULE_INVALID', '该楼层下同名自习室已存在')
      const prefixConflict = allRooms.find((a) => a.prefix === prefix && a._id !== event._id)
      if (prefixConflict) return fail('RULE_INVALID', '编号前缀已被其他自习室占用：' + prefixConflict.name)
      const onFloor = allRooms.filter((a) => a.floorId === floorId && a._id !== event._id).length
      if (onFloor >= MAX_ROOMS_PER_FLOOR) return fail('RULE_INVALID', '该楼层自习室数量已达上限')

      const data = {
        name, floorId, floorName: floor.data.name, floor: floor.data.name,
        prefix, seatCount, description: String(event.description || '').trim().slice(0, 120),
        power: !!event.power, nearWindow: !!event.nearWindow, quiet: !!event.quiet,
        updatedAt: stamp
      }
      let roomId = event._id
      if (roomId) {
        const old = await db.collection(COL.AREAS).doc(roomId).get().catch(() => null)
        if (!old) return fail('NOT_FOUND', '自习室不存在')
        // 前缀变更时旧座位编号不再匹配，先清理无预约的旧座位
        if (old.data.prefix !== prefix || old.data.floorId !== floorId) {
          const seats = (await getAll(COL.SEATS)).filter((s) => s.areaId === roomId)
          for (const s of seats) {
            const active = await db.collection(COL.RESERVATIONS)
              .where({ seatId: s._id, status: _.in(ACTIVE_STATUS) }).count()
            if (active.total === 0) await db.collection(COL.SEATS).doc(s._id).remove()
          }
          // 同步更新座位冗余字段
          await db.collection(COL.SEATS).where({ areaId: roomId }).update({
            data: { floorId, floor: floor.data.name, areaName: name,
              power: !!event.power, nearWindow: !!event.nearWindow, quiet: !!event.quiet }
          }).catch(() => {})
        }
        await db.collection(COL.AREAS).doc(roomId).update({ data })
        await writeLog(openid, '编辑自习室', name)
      } else {
        const added = await db.collection(COL.AREAS).add({
          data: Object.assign({
            code: 'ROOM-' + stamp.toString().slice(-6), sort: allRooms.length + 1,
            enabled: true, createdAt: stamp
          }, data)
        })
        roomId = added._id
        await writeLog(openid, '新增自习室', name)
      }

      const room = Object.assign({ _id: roomId }, data)
      const sync = await syncRoomSeats(room, openid)
      return ok({ _id: roomId, sync })
    }

    if (action === 'syncSeats') {
      const id = event._id || ''
      const roomRes = await db.collection(COL.AREAS).doc(id).get().catch(() => null)
      if (!roomRes || !roomRes.data) return fail('NOT_FOUND', '自习室不存在')
      // 安全护栏：旧版创建、未配置前缀的自习室不允许直接同步（避免误删历史座位）
      const existing = (await getAll(COL.SEATS)).filter((s) => s.areaId === id)
      if (!String(roomRes.data.prefix || '').trim() && existing.length) {
        return fail('STATUS_INVALID', '该自习室尚未配置编号前缀，请先编辑并填写前缀与座位数后再同步')
      }
      const sync = await syncRoomSeats(roomRes.data, openid)
      return ok({ _id: id, sync })
    }

    if (action === 'removeRoom') {
      const id = event._id || ''
      const roomRes = await db.collection(COL.AREAS).doc(id).get().catch(() => null)
      if (!roomRes || !roomRes.data) return fail('NOT_FOUND', '自习室不存在')
      const seats = (await getAll(COL.SEATS)).filter((s) => s.areaId === id)
      for (const s of seats) {
        const active = await db.collection(COL.RESERVATIONS)
          .where({ seatId: s._id, status: _.in(ACTIVE_STATUS) }).count()
        if (active.total > 0) return fail('STATUS_INVALID', '该自习室存在进行中的预约，暂不可删除')
      }
      for (const s of seats) await db.collection(COL.SEATS).doc(s._id).remove()
      await db.collection(COL.AREAS).doc(id).remove()
      await writeLog(openid, '删除自习室', roomRes.data.name + '（含 ' + seats.length + ' 席）')
      return ok({ removed: true, seatsRemoved: seats.length })
    }

    return fail('RULE_INVALID', '未知操作')
  } catch (err) { return fail('INTERNAL', err.message || '操作失败') }
}
