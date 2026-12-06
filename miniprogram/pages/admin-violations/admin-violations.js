const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

const TYPE_TEXT = {
  no_show: '逾期未签到（爽约）',
  temp_timeout: '暂离超时未返回',
  manual: '馆员现场处置',
  force_release: '强制释放'
}

Page({
  data: { state: 'loading', errorText: '', violations: [], blacklist: [] },
  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_VIOLATION, { action: 'list' }))
      .then((res) => {
        const violations = (res.violations || []).map((v) => ({
          ...v,
          typeText: TYPE_TEXT[v.type] || v.type,
          readerText: v.readerName || ('读者 ' + String(v.openid || '').slice(-6)),
          createdAtText: format.formatTime(v.createdAt)
        }))
        const blacklist = (res.blacklist || []).map((u) => ({
          ...u,
          displayName: u.nickName || ('读者 ' + String(u.openid || '').slice(-6)),
          blacklistUntilText: u.blacklistUntil ? format.formatDate(u.blacklistUntil) : '—'
        }))
        this.setData({ state: 'content', violations, blacklist })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '违规记录加载失败' }))
  },

  run(action, data, tip) {
    wx.showLoading({ title: tip, mask: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_VIOLATION, Object.assign({ action }, data))
      .then(() => { wx.hideLoading(); wx.showToast({ title: tip + '成功', icon: 'success' }); this.load() })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '操作失败', icon: 'none' }) })
  },

  onHandle(e) {
    wx.showModal({
      title: '申诉通过', content: '确认撤销该条违规记录并恢复读者信用？',
      success: (r) => { if (r.confirm) this.run('handle', { violationId: e.currentTarget.dataset.id }, '处理') }
    })
  },

  onUnblock(e) {
    wx.showModal({
      title: '解除预约限制', content: '确认提前解除该读者的线上预约限制？',
      success: (r) => { if (r.confirm) this.run('unblock', { openid: e.currentTarget.dataset.openid }, '解除') }
    })
  }
})
