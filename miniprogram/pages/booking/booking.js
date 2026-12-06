const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS, SEAT_META } = require('../../utils/constants')

Page({
  data: {
    state: 'loading',
    errorText: '',
    seatId: '',
    seat: {},
    rules: {},
    dates: [],
    date: '',
    dateText: '',
    timePoints: [],
    startMinutes: -1,
    durations: [],
    durationMinutes: 120,
    rangeText: '请选择开始时间',
    canSubmit: false,
    submitting: false,
    allSeats: []
  },

  onLoad(options) {
    this.setData({ seatId: options.seatId || '' })
    this.load()
  },

  onShow() {
    // 轻量刷新：只更新座位状态，保留用户已选的日期与时段
    if (!this._loaded || !this.data.seatId) return
    cloud.call(CLOUD_FUNCTIONS.SEAT_OVERVIEW, {})
      .then((res) => {
        const seat = (res.seats || []).find((s) => s._id === this.data.seatId)
        if (seat) this.setData({ seat: this.decorateSeat(seat) }, () => this.refreshSummary())
      })
      .catch(() => {})
  },

  load(silent) {
    if (!silent) this.setData({ state: 'loading' })
    return cloud.call(CLOUD_FUNCTIONS.SEAT_OVERVIEW, {})
      .then((res) => {
        const rules = res.rules || {}
        const seats = res.seats || []
        this._allSeats = seats
        this._rules = rules
        getApp().globalData.rules = rules

        // 未带 seatId 时，默认选中第一个空闲席位
        let seatId = this.data.seatId
        let seat = seats.find((s) => s._id === seatId)
        if (!seat) seat = seats.find((s) => s.status === 'free')
        if (!seat) {
          this.setData({ state: 'empty', errorText: '当前没有可预约席位' })
          return
        }
        seatId = seat._id
        const dates = format.buildDates(rules.maxAdvanceDays || 2)
        const firstDate = dates[0].value
        const durations = [60, 120, 180, 240]
          .filter((d) => d <= (rules.maxDurationMinutes || 240))
          .map((d) => ({ value: d, label: format.durationText(d), disabled: false }))
        const maxDuration = rules.maxDurationMinutes || 240
        const durationMinutes = Math.min(this.data.durationMinutes || 120, maxDuration)

        this.setData({
          state: 'content',
          seatId,
          seat: this.decorateSeat(seat),
          rules: { ...rules, maxDurationText: format.durationText(maxDuration) },
          dates,
          date: firstDate,
          durations,
          durationMinutes
        })
        this.buildTimePoints(firstDate, rules)
        this._loaded = true
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '预约信息加载失败' }))
  },

  decorateSeat(seat) {
    const meta = SEAT_META[seat.status] || {}
    const features = []
    if (seat.power) features.push('电源')
    if (seat.nearWindow) features.push('靠窗')
    if (seat.quiet) features.push('静音区')
    return {
      ...seat,
      statusText: meta.text || '未知',
      statusTag: meta.tag || 'tag-plain',
      featureText: features.length ? features.join(' · ') : '普通席位'
    }
  },

  buildTimePoints(date, rules) {
    const slot = rules.slotMinutes || 30
    const open = rules.openMinutes === undefined ? 0 : rules.openMinutes
    const close = rules.closeMinutes === undefined ? 1440 : rules.closeMinutes
    const now = new Date()
    const today = format.formatDate(now)
    const nowMinutes = now.getHours() * 60 + now.getMinutes()
    const points = []
    for (let t = open; t + slot <= close; t += slot) {
      points.push({
        value: t,
        label: format.minutesToClock(t),
        disabled: date === today && t < nowMinutes + 10
      })
    }
    let start = this.data.startMinutes
    if (start < 0 || (points.find((p) => p.value === start) || {}).disabled) {
      const first = points.find((p) => !p.disabled)
      start = first ? first.value : -1
    }
    this.setData({ timePoints: points, startMinutes: start }, () => this.refreshSummary())
  },

  onDateTap(e) {
    const value = e.currentTarget.dataset.value
    this.setData({ date: value, startMinutes: -1 })
    this.buildTimePoints(value, this._rules || {})
  },

  onTimeTap(e) {
    if (e.currentTarget.dataset.disabled) {
      wx.showToast({ title: '该时间已过', icon: 'none' })
      return
    }
    this.setData({ startMinutes: Number(e.currentTarget.dataset.value) }, () => this.refreshSummary())
  },

  onDurationTap(e) {
    if (e.currentTarget.dataset.disabled) return
    this.setData({ durationMinutes: Number(e.currentTarget.dataset.value) }, () => this.refreshSummary())
  },

  refreshSummary() {
    const { date, startMinutes, durationMinutes, dates } = this.data
    const d = dates.find((x) => x.value === date) || {}
    const close = (this._rules && this._rules.closeMinutes) || 1440
    const valid = startMinutes >= 0 && durationMinutes > 0 && startMinutes + durationMinutes <= close
    const durations = (this.data.durations || []).map((x) => ({
      ...x, disabled: startMinutes >= 0 && startMinutes + x.value > close
    }))
    this.setData({
      dateText: (d.label || date) + ' ' + (d.week || ''),
      rangeText: valid
        ? format.minutesToClock(startMinutes) + ' — ' + format.minutesToClock(startMinutes + durationMinutes)
        : '请选择开始时间',
      canSubmit: valid && this.data.seat.status === 'free',
      durations
    })
  },

  submit() {
    if (!this.data.canSubmit || this.data.submitting) return
    const { seatId, date, startMinutes, durationMinutes } = this.data
    this.setData({ submitting: true })
    auth.ensureLogin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.RESERVATION_CREATE, {
        seatId, date, startMinutes, endMinutes: startMinutes + durationMinutes
      }))
      .then((res) => {
        this.setData({ submitting: false })
        wx.showModal({
          title: '预约成功',
          content: '座位 ' + (res.seatCode || this.data.seat.code) + '\n签到码：' + res.signCode + '\n请在开始时间后 ' + this.data.rules.checkInGraceMinutes + ' 分钟内到馆签到。',
          confirmText: '查看预约',
          showCancel: false,
          success: () => wx.switchTab({ url: '/pages/orders/orders' })
        })
      })
      .catch((err) => {
        this.setData({ submitting: false })
        wx.showModal({ title: '预约失败', content: err.message || '请稍后重试', showCancel: false })
      })
  },

  goIndex() { wx.switchTab({ url: '/pages/index/index' }) }
})
