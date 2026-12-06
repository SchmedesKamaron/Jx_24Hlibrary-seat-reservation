const cloud = require('../../utils/cloud')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: { state: 'loading', errorText: '', list: [] },
  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },
  load() {
    this.setData({ state: 'loading' })
    return cloud.call(CLOUD_FUNCTIONS.NOTICE, { action: 'list' })
      .then((res) => {
        const list = (res.list || []).map((n) => ({
          ...n,
          typeText: n.type === 'guide' ? '到馆指南' : '馆内公告',
          createdAtText: format.formatDate(n.createdAt),
          summary: n.summary || (n.content || '').replace(/\n/g, ' ').slice(0, 60)
        }))
        this.setData({ state: list.length ? 'content' : 'empty', list })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '公告加载失败' }))
  },
  goDetail(e) { wx.navigateTo({ url: '/pages/notice-detail/notice-detail?id=' + e.currentTarget.dataset.id }) }
})
