const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS, SEAT_META, LEGEND } = require('../../utils/constants')

const REFRESH_MS = 60000

Page({
  data: {
    state: 'loading',
    errorText: '',
    areas: [],
    floors: [],
    visibleAreas: [],
    visibleFloors: [],
    activeFloorId: '',
    activeFloorName: '全部楼层',
    seats: [],
    visibleSeats: [],
    activeArea: '',
    activeAreaName: '',
    activeAreaDesc: '',
    stats: { total: 0, free: 0, occupied: 0, reserved: 0, temporary: 0, walkIn: 0, maintenance: 0, freeRate: 0, areaCount: 0 },
    rules: { tempLeaveMinutes: 50, checkInGraceMinutes: 15, maxDurationText: '4 小时' },
    legend: LEGEND.map((i) => ({ key: i.key, text: i.text, color: (SEAT_META[i.key] || {}).color || '#9AA5B1' })),
    topNotice: null,
    updatedAtText: '--',
    isAdmin: false
  },

  onLoad() { this.load() },

  onShow() {
    this.setData({ isAdmin: auth.isAdmin() })
    if (this._loaded) this.load(true)
    this.startTimer()
  },

  onHide() { this.stopTimer() },
  onUnload() { this.stopTimer() },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh())
  },

  startTimer() {
    this.stopTimer()
    this._timer = setInterval(() => this.load(true), REFRESH_MS)
  },

  stopTimer() {
    if (this._timer) { clearInterval(this._timer); this._timer = null }
  },

  load(silent) {
    if (!silent) this.setData({ state: 'loading' })
    return cloud.call(CLOUD_FUNCTIONS.SEAT_OVERVIEW, {})
      .then((res) => {
        const areas = res.areas || []
        const seats = res.seats || []
        const rules = res.rules || this.data.rules
        const areaMap = {}
        areas.forEach((a) => { areaMap[a._id] = { ...a, freeCount: 0, totalCount: 0 } })
        seats.forEach((s) => {
          const a = areaMap[s.areaId]
          if (!a) return
          a.totalCount += 1
          if (s.status === 'free') a.freeCount += 1
        })
        const decoratedAreas = areas.map((a) => areaMap[a._id])
        const floors = res.floors || []

        // 楼层筛选：选定楼层后只显示该楼层的自习室
        const activeFloorId = this.data.activeFloorId || ''
        const visibleAreas = activeFloorId
          ? decoratedAreas.filter((a) => a.floorId === activeFloorId)
          : decoratedAreas
        const activeFloor = floors.find((f) => f._id === activeFloorId)

        let activeArea = this.data.activeArea
        if (!activeArea || !visibleAreas.some((a) => a._id === activeArea)) {
          activeArea = visibleAreas.length ? visibleAreas[0]._id : ''
        }
        const current = areaMap[activeArea] || {}
        this.setData({
          state: 'content',
          areas: decoratedAreas,
          floors,
          visibleAreas,
          visibleFloors: floors,
          activeFloorId,
          activeFloorName: activeFloor ? activeFloor.name : '全部楼层',
          seats,
          visibleSeats: seats.filter((s) => s.areaId === activeArea),
          activeArea,
          activeAreaName: current.name || '暂无自习室',
          activeAreaDesc: current.description || '',
          stats: res.stats || this.data.stats,
          rules: { ...rules, maxDurationText: format.durationText(rules.maxDurationMinutes || 240) },
          topNotice: (res.notices || [])[0] || null,
          updatedAtText: format.formatClock(res.updatedAt || Date.now())
        })
        getApp().globalData.rules = rules
        this._loaded = true
      })
      .catch((err) => {
        this.setData({ state: 'error', errorText: err.message || '座位数据加载失败' })
      })
  },

  onFloorTap(e) {
    const floorId = e.currentTarget.dataset.id || ''
    const floor = this.data.floors.find((f) => f._id === floorId)
    const visibleAreas = floorId
      ? this.data.areas.filter((a) => a.floorId === floorId)
      : this.data.areas
    const activeArea = visibleAreas.length ? visibleAreas[0]._id : ''
    const area = visibleAreas.find((a) => a._id === activeArea) || {}
    this.setData({
      activeFloorId: floorId,
      activeFloorName: floor ? floor.name : '全部楼层',
      visibleAreas,
      activeArea,
      activeAreaName: area.name || '暂无自习室',
      activeAreaDesc: area.description || '',
      visibleSeats: activeArea ? this.data.seats.filter((s) => s.areaId === activeArea) : []
    })
  },

  onAreaTap(e) {
    const id = e.currentTarget.dataset.id
    const area = this.data.areas.find((a) => a._id === id) || {}
    this.setData({
      activeArea: id,
      activeAreaName: area.name || '',
      activeAreaDesc: area.description || '',
      visibleSeats: this.data.seats.filter((s) => s.areaId === id)
    })
  },

  onSeatTap(e) {
    const seat = e.detail.seat || {}
    const meta = SEAT_META[seat.status] || { text: '未知' }
    if (seat.status === 'free') {
      wx.navigateTo({ url: '/pages/booking/booking?seatId=' + seat._id })
      return
    }
    const hint = {
      reserved: '该席位已被线上预约，读者到馆签到后将转为「使用中」。',
      occupied: '该席位正在使用中，暂不可预约。',
      temporary: '读者已办理暂离登记，座位在保留时限内不对外开放。',
      walk_in: '该席位由现场号牌取座使用，不纳入线上预约名额。',
      maintenance: '该席位临时维护停用，请联系馆员。'
    }[seat.status] || ''
    wx.showModal({
      title: seat.code + ' ｜ ' + meta.text,
      content: (seat.note ? seat.note + '\n' : '') + hint,
      showCancel: false,
      confirmText: '知道了'
    })
  },

  goBooking() { wx.switchTab({ url: '/pages/booking/booking' }) },
  goCheckin() { wx.navigateTo({ url: '/pages/checkin/checkin' }) },
  goNotices() { wx.navigateTo({ url: '/pages/notices/notices' }) },
  goAdmin() { wx.navigateTo({ url: '/pages/admin/admin' }) },
  goNoticeDetail(e) {
    wx.navigateTo({ url: '/pages/notice-detail/notice-detail?id=' + e.currentTarget.dataset.id })
  }
})
