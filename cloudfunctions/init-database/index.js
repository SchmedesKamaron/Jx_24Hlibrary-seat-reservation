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


// 一次性初始化云函数：建集合 + 写默认规则 / 示例分区 / 示例座位 / 示例公告。
// 幂等：重复执行不会覆盖已有数据。可在云开发控制台直接测试调用，或由首个管理员在小程序端触发。
exports.main = async (event) => {
  try {
    const openid = getOpenid()
    const adminCount = await db.collection(COL.USERS).where({ role: _.in(['admin', 'super_admin']) }).count().catch(() => ({ total: 0 }))
    if (adminCount.total > 0 && !await requireAdmin(openid)) {
      return fail('NO_PERMISSION', '已存在管理员，初始化需管理员权限')
    }

    const created = []
    const collections = ['floors', 'areas', 'seats', 'reservations', 'users', 'rules', 'notices', 'violations', 'operationLogs', 'seatSlotLocks', 'dailyBookingCounters']
    for (const name of collections) {
      try { await db.createCollection(name); created.push(name) } catch (e) { /* 已存在 */ }
    }

    const now = Date.now()
    const result = { createdCollections: created, rules: 0, floors: 0, areas: 0, seats: 0, notices: 0 }

    // 示例楼层（幂等）
    const floorDefs = [
      { code: 'FLOOR-1', name: '一层', sort: 1 },
      { code: 'FLOOR-2', name: '二层', sort: 2 }
    ]
    const floorIds = {}
    for (const f of floorDefs) {
      const exist = await db.collection(COL.FLOORS).where({ code: f.code }).limit(1).get()
      if (exist.data.length) { floorIds[f.code] = exist.data[0]._id; continue }
      const added = await db.collection(COL.FLOORS).add({ data: Object.assign({ enabled: true, createdAt: now }, f) })
      floorIds[f.code] = added._id
      result.floors++
    }

    // 默认规则（与馆内现行制度衔接）
    const ruleRes = await db.collection(COL.RULES).where({ key: 'default' }).limit(1).get()
    if (!ruleRes.data.length) {
      await db.collection(COL.RULES).add({
        data: Object.assign({}, DEFAULT_RULES, {
          updatedAt: now, updatedBy: 'init-database',
          note: '暂离保留 50 分钟，与现场号牌取座、暂离登记制度衔接'
        })
      })
      result.rules = 1
    }

    // 示例自习室（沿用 areas 集合，新增楼层关联与座位配置）
    const areaDefs = [
      { code: 'AREA-A', name: '一层静音阅览区', floor: '一层', floorId: floorIds['FLOOR-1'], prefix: 'A', seatCount: 12, description: '静音区，配备独立电源与台灯', sort: 1, power: true, nearWindow: false, quiet: true },
      { code: 'AREA-B', name: '二层综合阅览区', floor: '二层', floorId: floorIds['FLOOR-2'], prefix: 'B', seatCount: 10, description: '普通阅览席位，靠近期刊架', sort: 2, power: true, nearWindow: true, quiet: false },
      { code: 'AREA-C', name: '24 小时自助区', floor: '一层', floorId: floorIds['FLOOR-1'], prefix: 'C', seatCount: 8, description: '全天候开放，现场号牌取座席位较多', sort: 3, power: false, nearWindow: false, quiet: false }
    ]
    const areaIds = {}
    for (const a of areaDefs) {
      const exist = await db.collection(COL.AREAS).where({ code: a.code }).limit(1).get()
      if (exist.data.length) {
        areaIds[a.code] = exist.data[0]._id
        // 旧数据兼容：补齐楼层与座位配置字段，不覆盖已有业务数据
        const patch = {}
        if (!exist.data[0].floorId) patch.floorId = a.floorId
        if (!exist.data[0].prefix) patch.prefix = a.prefix
        if (exist.data[0].seatCount === undefined) patch.seatCount = a.seatCount
        if (Object.keys(patch).length) await db.collection(COL.AREAS).doc(exist.data[0]._id).update({ data: patch })
        continue
      }
      const added = await db.collection(COL.AREAS).add({ data: Object.assign({ enabled: true, createdAt: now }, a) })
      areaIds[a.code] = added._id
      result.areas++
    }

    // 示例座位
    const seatDefs = [
      { prefix: 'A', count: 12, areaCode: 'AREA-A', power: true, nearWindow: false, quiet: true },
      { prefix: 'B', count: 10, areaCode: 'AREA-B', power: true, nearWindow: true, quiet: false },
      { prefix: 'C', count: 8, areaCode: 'AREA-C', power: false, nearWindow: false, quiet: false }
    ]
    for (const def of seatDefs) {
      const areaId = areaIds[def.areaCode]
      const areaRes = await db.collection(COL.AREAS).doc(areaId).get()
      for (let i = 1; i <= def.count; i++) {
        const code = def.prefix + '-' + pad(i)
        const exist = await db.collection(COL.SEATS).where({ code }).count()
        if (exist.total > 0) continue
        await db.collection(COL.SEATS).add({
          data: {
            code, areaId, areaName: areaRes.data.name, floor: areaRes.data.floor,
            floorId: areaRes.data.floorId || '',
            status: 'free', power: def.power, nearWindow: def.nearWindow, quiet: def.quiet,
            note: '', currentReservationId: '', createdAt: now, updatedAt: now
          }
        })
        result.seats++
      }
    }

    // 示例公告 / 到馆指南
    const noticeDefs = [
      {
        code: 'INIT-GUIDE', type: 'guide', pinned: true, published: true,
        title: '24 小时阅览空间到馆指南',
        content: '一、开放时间：全天候开放。\n二、就座方式：读者可现场领取号牌直接就座；也可通过小程序提前查询实时座位状态并线上预约。线上预约为可选增值服务，不替代现场号牌取座。\n三、暂离登记：离座请办理暂离登记，座位保留 50 分钟，超时未返回将自动释放。\n四、签到规则：线上预约需在预约开始时间后 15 分钟内到馆签到，逾期未签到将自动释放并计入爽约。\n五、便民说明：不熟悉智能设备操作的读者、老年读者可继续使用现场号牌取座，无需线上操作。\n六、安全提示：请勿私带插排、大功率电器，遵守馆内消防安全管理规定。'
      },
      {
        code: 'INIT-NOTICE', type: 'notice', pinned: false, published: true,
        title: '关于线上座位查询与预约功能试运行的说明',
        content: '为进一步推进智慧图书馆建设，现对 24 小时阅览区域座位资源进行数字化展示，实时推送各座位空闲、占用状态；并增设线上预约、到馆签到、主动取消、逾期自动释放的业务闭环。\n本功能与现行号牌取座、暂离登记、50 分钟座位保留及定时巡查清理制度衔接，作为馆方现场管理手段的数字化补充。线上状态仅供出行前研判参考，如与现场实际情况不一致，请以现场为准并联系馆员处理。'
      }
    ]
    for (const n of noticeDefs) {
      const exist = await db.collection(COL.NOTICES).where({ code: n.code }).count()
      if (exist.total > 0) continue
      await db.collection(COL.NOTICES).add({
        data: Object.assign({}, n, {
          summary: n.content.replace(/\n/g, ' ').slice(0, 80),
          createdAt: now, createdBy: 'init-database', updatedAt: now
        })
      })
      result.notices++
    }

    await writeLog(openid, '初始化数据库', JSON.stringify(result))
    return ok(Object.assign({ message: '初始化完成（幂等，已存在的数据不会被覆盖）' }, result))
  } catch (err) { return fail('INTERNAL', err.message || '初始化失败') }
}
