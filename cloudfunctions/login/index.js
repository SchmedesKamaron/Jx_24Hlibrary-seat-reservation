// 微信云开发云函数：登录初始化。以 openid 的确定性文档 ID 避免并发创建重复用户。
const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL = { USERS: 'users', LOGS: 'operationLogs' }
const ok = (data) => ({ ok: true, data: data === undefined ? {} : data })
const fail = (code, message) => ({ ok: false, code, message })
function getOpenid() { return cloud.getWXContext().OPENID || '' }
function userId(openid) { return 'user_' + crypto.createHash('sha1').update(openid).digest('hex').slice(0, 32) }
async function writeLog(openid, action, detail) {
  try { await db.collection(COL.LOGS).add({ data: { openid: openid || '', action, detail, createdAt: Date.now() } }) } catch (e) {}
}

exports.main = async (event) => {
  try {
    event = event || {}
    const openid = getOpenid()
    if (!openid) return fail('NOT_LOGIN', '未获取到微信身份')
    const now = Date.now()
    const users = db.collection(COL.USERS)
    let res = await users.where({ openid }).limit(1).get()
    let user = res.data[0]
    const nickName = typeof event.nickName === 'string' ? event.nickName.trim().slice(0, 12) : ''

    if (!user) {
      const doc = {
        openid, nickName: event.action === 'updateProfile' ? (nickName || '读者') : '', avatarUrl: '', role: 'reader',
        credit: 100, noShowCount: 0, totalBookings: 0,
        blacklisted: false, blacklistUntil: 0, createdAt: now, lastLoginAt: now
      }
      try {
        await users.doc(userId(openid)).set({ data: doc })
        user = Object.assign({ _id: userId(openid) }, doc)
      } catch (err) {
        // 并发首次登录时，另一请求可能已经创建了同一个确定性 ID。
        res = await users.where({ openid }).limit(1).get()
        user = res.data[0]
        if (!user) throw err
      }
    }

    const patch = { lastLoginAt: now }
    if (user.blacklisted && user.blacklistUntil && user.blacklistUntil <= now) {
      patch.blacklisted = false
      patch.blacklistUntil = 0
    }
    // 仅用户主动更新资料时同步昵称；普通登录不覆盖已有资料。
    if (event.action === 'updateProfile') patch.nickName = nickName || '读者'
    if (user._id) await users.doc(user._id).update({ data: patch })
    user = Object.assign({}, user, patch)

    if (event.action === 'updateProfile') {
      await writeLog(openid, '更新资料', { operator: openid, field: 'nickName', requestId: event.requestId || '', result: 'success' })
    }
    return ok({
      _id: user._id, openid, nickName: user.nickName || '',
      role: user.role || 'reader', credit: user.credit == null ? 100 : user.credit,
      noShowCount: user.noShowCount || 0, totalBookings: user.totalBookings || 0,
      blacklisted: !!user.blacklisted, shortId: String(openid).slice(-8)
    })
  } catch (err) { return fail('INTERNAL', err.message || '登录异常') }
}
