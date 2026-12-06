// 微信云开发云函数：我的预约。支持分页和严格分页参数校验。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { RESERVATIONS: 'reservations', RULES: 'rules' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
function getOpenid() { return cloud.getWXContext().OPENID || '' }
const DEFAULT_RULES = {
  key: 'default', maxAdvanceDays: 2, slotMinutes: 30, maxDurationMinutes: 240,
  dailyMaxBookings: 2, openMinutes: 0, closeMinutes: 1440,
  checkInGraceMinutes: 15, tempLeaveMinutes: 50, noShowLimit: 3, blacklistDays: 7
}

exports.main = async (event) => {
  try {
    event = event || {}
    const openid = getOpenid()
    if (!openid) return fail('NOT_LOGIN', '未获取到微信身份')
    const page = Number(event.page == null ? 1 : event.page)
    const pageSize = Number(event.pageSize == null ? 100 : event.pageSize)
    if (!Number.isInteger(page) || page < 1 || page > 10000) return fail('RULE_INVALID', '页码必须为正整数')
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return fail('RULE_INVALID', '每页数量必须在 1 到 100 之间')
    const [res, countRes, ruleRes] = await Promise.all([
      db.collection(COL.RESERVATIONS).where({ openid }).orderBy('createdAt', 'desc').skip((page - 1) * pageSize).limit(pageSize).get(),
      db.collection(COL.RESERVATIONS).where({ openid }).count(),
      db.collection(COL.RULES).where({ key: 'default' }).limit(1).get().catch(() => ({ data: [] }))
    ])
    const total = countRes.total || 0
    return ok({
      list: res.data || [],
      rules: ruleRes.data.length ? Object.assign({}, DEFAULT_RULES, ruleRes.data[0]) : DEFAULT_RULES,
      pagination: { page, pageSize, total, hasMore: page * pageSize < total },
      serverTime: Date.now()
    })
  } catch (err) { return fail('INTERNAL', err.message || '预约记录读取失败') }
}
