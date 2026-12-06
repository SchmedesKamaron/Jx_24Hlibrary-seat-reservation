const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

const TYPES = [{ value: 'notice', label: '馆内公告' }, { value: 'guide', label: '到馆指南' }]
const emptyForm = () => ({ _id: '', title: '', content: '', type: 'notice', pinned: false, published: true })

Page({
  data: {
    state: 'loading', errorText: '', list: [],
    showForm: false, form: emptyForm(),
    typeNames: TYPES.map((t) => t.label), typeIndex: 0, typePickedName: '馆内公告'
  },

  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.NOTICE, { action: 'adminList' }))
      .then((res) => {
        const list = (res.list || []).map((n) => ({
          ...n,
          typeText: n.type === 'guide' ? '到馆指南' : '馆内公告',
          createdAtText: format.formatDate(n.createdAt),
          summaryText: (n.content || '').replace(/\n/g, ' ').slice(0, 50) || '（无正文）'
        }))
        this.setData({ state: list.length ? 'content' : 'empty', list })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '公告加载失败' }))
  },

  openCreate() {
    this.setData({ showForm: true, form: emptyForm(), typeIndex: 0, typePickedName: '馆内公告' })
  },

  openEdit(e) {
    const n = this.data.list.find((x) => x._id === e.currentTarget.dataset.id) || {}
    const ti = Math.max(0, TYPES.findIndex((t) => t.value === n.type))
    this.setData({
      showForm: true,
      form: { _id: n._id, title: n.title || '', content: n.content || '', type: n.type || 'notice', pinned: !!n.pinned, published: !!n.published },
      typeIndex: ti, typePickedName: TYPES[ti].label
    })
  },

  closeForm() { this.setData({ showForm: false }) },
  noop() {},
  onInput(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }) },
  onSwitch(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }) },
  onTypePick(e) {
    const i = Number(e.detail.value)
    this.setData({ typeIndex: i, typePickedName: TYPES[i].label, 'form.type': TYPES[i].value })
  },

  onSave() {
    const f = this.data.form
    if (!f.title.trim() || !f.content.trim()) {
      wx.showToast({ title: '请填写标题与正文', icon: 'none' }); return
    }
    const payload = {
      action: 'save', _id: f._id, title: f.title.trim(), content: f.content.trim(),
      type: f.type, pinned: f.pinned, published: f.published
    }
    wx.showLoading({ title: '保存中', mask: true })
    cloud.call(CLOUD_FUNCTIONS.NOTICE, payload)
      .then(() => { wx.hideLoading(); this.setData({ showForm: false }); wx.showToast({ title: '已保存', icon: 'success' }); this.load() })
      .catch((err) => { wx.hideLoading(); wx.showModal({ title: '保存失败', content: err.message || '请稍后重试', showCancel: false }) })
  },

  onTogglePublish(e) {
    const id = e.currentTarget.dataset.id
    const published = e.currentTarget.dataset.published === '0'
    cloud.call(CLOUD_FUNCTIONS.NOTICE, { action: 'setPublished', _id: id, published })
      .then(() => { wx.showToast({ title: published ? '已发布' : '已下线', icon: 'success' }); this.load() })
      .catch((err) => wx.showToast({ title: err.message || '操作失败', icon: 'none' }))
  },

  onDelete(e) {
    wx.showModal({
      title: '删除公告', content: '删除后读者端将不再显示，确认删除？',
      success: (r) => {
        if (!r.confirm) return
        cloud.call(CLOUD_FUNCTIONS.NOTICE, { action: 'remove', _id: e.currentTarget.dataset.id })
          .then(() => { wx.showToast({ title: '已删除', icon: 'success' }); this.load() })
          .catch((err) => wx.showToast({ title: err.message || '删除失败', icon: 'none' }))
      }
    })
  }
})
