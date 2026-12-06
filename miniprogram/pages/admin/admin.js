const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: {
    state: 'loading', errorText: '',
    stats: {}, areaRows: [], dailyRows: [], logs: [], updatedAtText: '--'
  },

  onLoad() { this.load() },
  onShow() { if (this._loaded) this.load(true) },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load(silent) {
    if (!silent) this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_STATS, { action: 'dashboard' }))
      .then((res) => {
        const stats = res.stats || {}
        const areaRows = (res.areas || []).map((a) => ({
          ...a,
          usedPercent: a.total ? Math.min(100, Math.round(a.used / a.total * 100)) : 0
        }))
        const daily = res.daily || []
        const max = Math.max(1, ...daily.map((d) => d.count || 0))
        const dailyRows = daily.map((d) => ({
          date: d.date,
          label: d.date.slice(5),
          count: d.count || 0,
          percent: Math.round((d.count || 0) / max * 100)
        }))
        const logs = (res.logs || []).map((l) => ({
          ...l, createdAtText: format.formatTime(l.createdAt)
        }))
        this.setData({
          state: 'content', stats, areaRows, dailyRows, logs,
          updatedAtText: format.formatTime(res.serverTime || Date.now())
        })
        this._loaded = true
      })
      .catch((err) => {
        const forbidden = err.code === 'NO_PERMISSION'
        this.setData({
          state: 'error',
          errorText: forbidden
            ? '当前账号没有管理权限。请在云数据库 users 集合中将该 openid 的 role 设为 admin 后重试。'
            : (err.message || '看板数据加载失败')
        })
      })
  },

  go(e) { wx.navigateTo({ url: e.currentTarget.dataset.url }) },

  runCleanup() {
    wx.showModal({
      title: '执行逾期清理',
      content: '将立即扫描并释放逾期未签到、暂离超时及已到期的预约记录，操作会写入日志。确认执行？',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '清理中', mask: true })
        cloud.call('release-timer', { action: 'run' })
          .then((res) => {
            wx.hideLoading()
            wx.showModal({ title: '清理完成', content: '释放座位 ' + (res.releasedSeats || 0) + ' 个，处理爽约 ' + (res.noShows || 0) + ' 条。', showCancel: false })
            this.load(true)
          })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '清理失败', icon: 'none' }) })
      }
    })
  }
})
