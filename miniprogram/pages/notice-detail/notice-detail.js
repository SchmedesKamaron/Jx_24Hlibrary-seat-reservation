const cloud = require('../../utils/cloud')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: { state: 'loading', errorText: '', notice: {}, id: '' },
  onLoad(options) { this.setData({ id: options.id || '' }); this.load() },
  load() {
    return cloud.call(CLOUD_FUNCTIONS.NOTICE, { action: 'detail', id: this.data.id })
      .then((res) => {
        if (!res.notice) { this.setData({ state: 'empty' }); return }
        this.setData({
          state: 'content',
          notice: {
            ...res.notice,
            typeText: res.notice.type === 'guide' ? '到馆指南' : '馆内公告',
            createdAtText: format.formatTime(res.notice.createdAt)
          }
        })
        wx.setNavigationBarTitle({ title: res.notice.type === 'guide' ? '到馆指南' : '公告详情' })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '加载失败' }))
  }
})
