const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: {
    state: 'loading', errorText: '',
    tempList: [], pendingList: [], walkInList: [], freeList: [],
    rules: { tempLeaveMinutes: 50, checkInGraceMinutes: 15 }
  },

  onLoad() { this.load() },
  onShow() { if (this._loaded) this.load(true) },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load(silent) {
    if (!silent) this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_ORDER, { action: 'patrol' }))
      .then((res) => {
        const now = res.serverTime || Date.now()
        const tempList = (res.tempList || []).map((r) => {
          const left = r.leaveDeadline - now
          return {
            ...r,
            timeText: r.date + ' ' + (r.startClock || ''),
            leftText: format.countdownText(r.leaveDeadline),
            urgent: left < 10 * 60000
          }
        })
        const pendingList = (res.pendingList || []).map((r) => {
          const left = r.checkInDeadline - now
          return {
            ...r,
            timeText: r.date + ' ' + (r.startClock || '') + '—' + (r.endClock || ''),
            deadlineText: format.formatClock(r.checkInDeadline),
            leftText: left > 0 ? '剩余 ' + format.countdownText(r.checkInDeadline) : '已超时，等待清理',
            overdue: left <= 0
          }
        })
        this.setData({
          state: 'content',
          tempList, pendingList,
          walkInList: res.walkInList || [],
          freeList: res.freeList || [],
          rules: res.rules || this.data.rules
        })
        this._loaded = true
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '巡查数据加载失败' }))
  },

  runCleanup() {
    wx.showLoading({ title: '清理中', mask: true })
    cloud.call('release-timer', { action: 'run' })
      .then((res) => {
        wx.hideLoading()
        wx.showModal({
          title: '清理完成',
          content: '释放座位 ' + (res.releasedSeats || 0) + ' 个；爽约 ' + (res.noShows || 0) + ' 条；暂离超时 ' + (res.tempTimeouts || 0) + ' 条。',
          showCancel: false
        })
        this.load(true)
      })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '清理失败', icon: 'none' }) })
  },

  run(action, data, tip) {
    wx.showLoading({ title: tip, mask: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_ORDER, Object.assign({ action }, data))
      .then(() => { wx.hideLoading(); wx.showToast({ title: tip + '成功', icon: 'success' }); this.load(true) })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '操作失败', icon: 'none' }) })
  },

  onRelease(e) {
    wx.showModal({
      title: '释放座位', content: '将终止对应预约并释放座位，确认执行？',
      success: (r) => { if (r.confirm) this.run('forceRelease', { reservationId: e.currentTarget.dataset.id }, '释放') }
    })
  },

  onMarkWalkIn(e) {
    const id = e.currentTarget.dataset.id
    const seat = this.data.freeList.find((s) => s._id === id) || {}
    wx.showModal({
      title: '现场号牌取座', content: '确认已将 ' + (seat.code || '') + ' 的号牌发放给现场读者？',
      success: (r) => { if (r.confirm) this.run('markWalkIn', { seatId: id }, '登记') }
    })
  },

  onReleaseWalkIn(e) {
    wx.showModal({
      title: '清理现场取号', content: '读者离座后执行清座，座位将恢复为「空闲」，确认执行？',
      success: (r) => { if (r.confirm) this.run('releaseWalkIn', { seatId: e.currentTarget.dataset.id }, '清座') }
    })
  }
})
