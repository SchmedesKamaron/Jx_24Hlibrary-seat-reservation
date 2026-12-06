const cloud = require('./cloud')
const { CLOUD_FUNCTIONS, ROLE } = require('./constants')

const CACHE_KEY = 'library_seat_user'
let pending = null

function getAppGlobal() { return getApp().globalData }

function cacheUser(user) {
  getAppGlobal().userInfo = user
  try { wx.setStorageSync(CACHE_KEY, user) } catch (e) {}
}

function cachedUser() {
  try { return wx.getStorageSync(CACHE_KEY) || null } catch (e) { return null }
}

function ensureLogin(force) {
  if (!force) {
    const cached = cachedUser()
    if (cached && cached.openid) {
      getAppGlobal().userInfo = cached
      return Promise.resolve(cached)
    }
  }
  if (pending) return pending
  pending = cloud.call(CLOUD_FUNCTIONS.LOGIN, {})
    .then((user) => { cacheUser(user); return user })
    .finally(() => { pending = null })
  return pending
}

function currentUser() { return getAppGlobal().userInfo || cachedUser() }

function isAdmin(user) {
  const u = user || currentUser()
  return !!u && (u.role === ROLE.ADMIN || u.role === ROLE.SUPER_ADMIN)
}

function requireAdmin() {
  return ensureLogin().then((user) => {
    if (!isAdmin(user)) {
      const e = new Error('当前账号没有管理权限')
      e.code = 'NO_PERMISSION'
      throw e
    }
    return user
  })
}

function logout() {
  getAppGlobal().userInfo = null
  try { wx.removeStorageSync(CACHE_KEY) } catch (e) {}
}

module.exports = { ensureLogin, currentUser, cachedUser, isAdmin, requireAdmin, logout }
