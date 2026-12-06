const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS, RESERVATION_META } = require('../../utils/constants')

const FILTERS = [
  { value: 'active', label: '进行中' },
  { value: 'all', label: '全部' },
  { value: 'booked', label: '待签到' },
  { value: 'checked_in', label: '使用中' },
  { value: 'temporary', label: '暂离中' },
  { value: 'finished', label: '已完成' },
  { value: 'no_show', label: '爽约' },
  { value: 'cancelled', label: '已取消' }
]

Page({
  data: { state: 'loading', errorText: '', status: 'active', filters: FILTERS, list: [] },
  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_ORDER, { action: 'list', status: this.data.status, limit: 100 }))
      .then((res) => {
        const now = res.serverTime || Date.now()
        const list = (res.list || []).map((r) => {
          const meta = RESERVATION_META[r.status] || { text: r.status, tag: 'tag-plain' }
          let hintText = ''
          let urgent = false
          if (r.status === 'booked' && r.checkInDeadline) {
            hintText = '签到截止 ' + format.formatClock(r.checkInDeadline) + '，剩余 ' + format.countdownText(r.checkInDeadline)
            urgent = r.checkInDeadline - now < 10 * 60000
          } else if (r.status === 'temporary' && r.leaveDeadline) {
            hintText = '暂离保留至 ' + format.formatClock(r.leaveDeadline) + '，剩余 ' + format.countdownText(r.leaveDeadline)
            urgent = r.leaveDeadline - now < 10 * 60000
          }
          return {
            ...r,
            timeText: r.date + ' ' + (r.startClock || '') + '—' + (r.endClock || ''),
            readerText: r.readerName || ('读者 ' + String(r.openid || '').slice(-6)),
            statusText: meta.text, statusTag: meta.tag,
            canCheckIn: r.status === 'booked',
            canRelease: r.status === 'booked' || r.status === 'checked_in' || r.status === 'temporary',
            hintText, urgent
          }
        })
        this.setData({ state: list.length ? 'content' : 'empty', list })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '订单加载失败' }))
  },

  onFilter(e) { this.setData({ status: e.currentTarget.dataset.value }, () => this.load()) },

  run(action, data, tip) {
    wx.showLoading({ title: tip, mask: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_ORDER, Object.assign({ action }, data))
      .then(() => { wx.hideLoading(); wx.showToast({ title: tip + '成功', icon: 'success' }); this.load() })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '操作失败', icon: 'none' }) })
  },

  onManualCheckIn(e) {
    wx.showModal({
      title: '协助签到', content: '用于读者设备异常时由馆员代为签到，确认该读者已到馆？',
      success: (r) => { if (r.confirm) this.run('manualCheckIn', { reservationId: e.currentTarget.dataset.id }, '签到') }
    })
  },

  onForceRelease(e) {
    wx.showModal({
      title: '强制释放座位', content: '将终止该预约并立即释放座位，用于现场巡查发现违规占座等情形。操作会记入日志。',
      success: (r) => { if (r.confirm) this.run('forceRelease', { reservationId: e.currentTarget.dataset.id }, '释放') }
    })
  },

  goPatrol() { wx.navigateTo({ url: '/pages/admin-patrol/admin-patrol' }) }
})
