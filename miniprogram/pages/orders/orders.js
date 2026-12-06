const cloud = require('../../utils/cloud')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS, RESERVATION_META } = require('../../utils/constants')

Page({
  data: {
    state: 'loading',
    errorText: '',
    tab: 'active',
    list: [],
    activeList: [],
    historyList: [],
    visibleList: [],
    activeCount: 0,
    historyCount: 0,
    rules: { tempLeaveMinutes: 50, noShowLimit: 3, blacklistDays: 7 }
  },

  onLoad() { this.load() },
  onShow() { if (this._loaded) this.load(true); this.startTimer() },
  onHide() { this.stopTimer() },
  onUnload() { this.stopTimer() },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  startTimer() {
    this.stopTimer()
    this._timer = setInterval(() => this.decorate(Date.now()), 30000)
  },
  stopTimer() { if (this._timer) { clearInterval(this._timer); this._timer = null } },

  load(silent) {
    if (!silent) this.setData({ state: 'loading' })
    return cloud.call(CLOUD_FUNCTIONS.MY_RESERVATIONS, {})
      .then((res) => {
        this._raw = res.list || []
        this._serverTime = res.serverTime || Date.now()
        this._offset = this._serverTime - Date.now()
        this.setData({ rules: res.rules || this.data.rules }, () => this.decorate())
        this._loaded = true
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '预约记录加载失败' }))
  },

  decorate() {
    const now = Date.now() + (this._offset || 0)
    const list = (this._raw || []).map((r) => {
      const meta = RESERVATION_META[r.status] || { text: r.status, tag: 'tag-plain', active: false }
      const canCheckIn = r.status === 'booked'
      const canCancel = r.status === 'booked'
      const canLeave = r.status === 'checked_in'
      const canResume = r.status === 'temporary'
      const canFinish = r.status === 'checked_in' || r.status === 'temporary'
      let countdownText = ''
      let urgent = false
      if (r.status === 'booked' && r.checkInDeadline) {
        const left = Math.floor((r.checkInDeadline - now) / 60000)
        countdownText = left > 0
          ? '请在 ' + format.countdownText(r.checkInDeadline) + '内到馆签到（' + format.formatClock(r.checkInDeadline) + ' 前）'
          : '签到时限已过，系统将自动释放座位'
        urgent = left <= 15
      } else if (r.status === 'temporary' && r.leaveDeadline) {
        countdownText = '暂离保留剩余 ' + format.countdownText(r.leaveDeadline) + '，超时自动释放'
        urgent = r.leaveDeadline - now < 10 * 60000
      } else if (r.status === 'checked_in' && r.endTime) {
        countdownText = '预计使用至 ' + format.formatClock(r.endTime)
      }
      return {
        ...r,
        timeText: r.date + ' ' + (r.startClock || '') + '—' + (r.endClock || ''),
        statusText: meta.text,
        statusTag: meta.tag,
        active: meta.active,
        canCheckIn, canCancel, canLeave, canResume, canFinish,
        hasAction: canCheckIn || canCancel || canLeave || canResume || canFinish,
        countdownText, urgent
      }
    })
    const activeList = list.filter((x) => x.active)
    const historyList = list.filter((x) => !x.active)
    this.setData({
      state: 'content',
      list, activeList, historyList,
      visibleList: this.data.tab === 'active' ? activeList : historyList,
      activeCount: activeList.length,
      historyCount: historyList.length
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab
    this.setData({ tab, visibleList: tab === 'active' ? this.data.activeList : this.data.historyList })
  },

  runAction(name, data, tip) {
    wx.showLoading({ title: tip, mask: true })
    return cloud.call(name, data)
      .then(() => {
        wx.hideLoading()
        wx.showToast({ title: tip + '成功', icon: 'success' })
        return this.load(true)
      })
      .catch((err) => {
        wx.hideLoading()
        wx.showModal({ title: '操作未成功', content: err.message || '请稍后重试', showCancel: false })
      })
  },

  onCheckIn(e) {
    wx.navigateTo({
      url: '/pages/checkin/checkin?reservationId=' + e.currentTarget.dataset.id + '&seat=' + e.currentTarget.dataset.seat
    })
  },

  onCancel(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '取消预约', content: '取消后座位将立即释放给其他读者，确认取消？',
      success: (r) => { if (r.confirm) this.runAction(CLOUD_FUNCTIONS.RESERVATION_CANCEL, { reservationId: id }, '取消') }
    })
  },

  onLeave(e) {
    const id = e.currentTarget.dataset.id
    const mins = this.data.rules.tempLeaveMinutes || 50
    wx.showModal({
      title: '暂离登记', content: '登记后座位保留 ' + mins + ' 分钟，超时未返回将自动释放。',
      success: (r) => { if (r.confirm) this.runAction(CLOUD_FUNCTIONS.LEAVE_TEMP, { reservationId: id }, '暂离登记') }
    })
  },

  onResume(e) { this.runAction(CLOUD_FUNCTIONS.RESUME_SEAT, { reservationId: e.currentTarget.dataset.id }, '返回座位') },

  onFinish(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '结束使用', content: '结束后座位将立即恢复为空闲，确认结束？',
      success: (r) => { if (r.confirm) this.runAction(CLOUD_FUNCTIONS.FINISH_SEAT, { reservationId: id }, '结束使用') }
    })
  },

  goBooking() { wx.switchTab({ url: '/pages/booking/booking' }) }
})
