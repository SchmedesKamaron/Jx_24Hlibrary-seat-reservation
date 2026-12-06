const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: {
    reservationId: '',
    seat: '',
    signCode: '',
    submitting: false,
    rules: { checkInGraceMinutes: 15, noShowLimit: 3, blacklistDays: 7 }
  },

  onLoad(options) {
    this.setData({ reservationId: options.reservationId || '', seat: options.seat || '' })
    const rules = getApp().globalData.rules
    if (rules) this.setData({ rules })
  },

  onCodeInput(e) { this.setData({ signCode: e.detail.value }) },

  scanCode() {
    wx.scanCode({
      onlyFromCamera: false,
      success: (res) => {
        const code = String(res.result || '').replace(/\D/g, '').slice(0, 6)
        if (!code) {
          wx.showToast({ title: '未识别到签到码', icon: 'none' })
          return
        }
        this.setData({ signCode: code })
      },
      fail: () => wx.showToast({ title: '已取消扫码', icon: 'none' })
    })
  },

  submitByReservation() { this.doCheckIn({ reservationId: this.data.reservationId }) },
  submitByCode() { this.doCheckIn({ signCode: this.data.signCode }) },

  doCheckIn(payload) {
    if (this.data.submitting) return
    this.setData({ submitting: true })
    auth.ensureLogin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.CHECK_IN, payload))
      .then((res) => {
        this.setData({ submitting: false })
        wx.showModal({
          title: '签到成功',
          content: '座位 ' + (res.seatCode || this.data.seat) + ' 已转为使用中。离开时请在我的预约中登记暂离或结束使用。',
          showCancel: false,
          success: () => wx.redirectTo({ url: '/pages/orders/orders' })
        })
      })
      .catch((err) => {
        this.setData({ submitting: false })
        wx.showModal({ title: '签到失败', content: err.message || '请核对签到码', showCancel: false })
      })
  },

  goOrders() { wx.switchTab({ url: '/pages/orders/orders' }) }
})
