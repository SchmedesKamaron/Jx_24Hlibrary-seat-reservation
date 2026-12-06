const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const format = require('../../utils/format')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

// 与函件建议及馆内现行制度衔接的默认规则
const DEFAULTS = {
  maxAdvanceDays: 2,
  slotMinutes: 30,
  maxDurationMinutes: 240,
  dailyMaxBookings: 2,
  openMinutes: 0,
  closeMinutes: 1440,
  checkInGraceMinutes: 15,
  tempLeaveMinutes: 50,
  noShowLimit: 3,
  blacklistDays: 7
}

Page({
  data: {
    state: 'loading', errorText: '', form: { ...DEFAULTS }, saving: false,
    updatedAtText: '—', updatedByText: '—'
  },

  onLoad() { this.load() },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_RULES, { action: 'get' }))
      .then((res) => {
        const r = res.rules || {}
        const form = {}
        Object.keys(DEFAULTS).forEach((k) => { form[k] = r[k] === undefined ? DEFAULTS[k] : r[k] })
        this.setData({
          state: 'content', form,
          updatedAtText: r.updatedAt ? format.formatTime(r.updatedAt) : '尚未自定义',
          updatedByText: r.updatedBy || '系统默认'
        })
        getApp().globalData.rules = { ...DEFAULTS, ...r }
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '规则加载失败' }))
  },

  onInput(e) {
    this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value })
  },

  resetDefault() {
    wx.showModal({
      title: '恢复默认值', content: '将表单恢复为函件建议默认值（含暂离保留 50 分钟），保存后生效。',
      success: (r) => { if (r.confirm) this.setData({ form: { ...DEFAULTS } }) }
    })
  },

  onSave() {
    const raw = this.data.form
    const rules = {}
    Object.keys(DEFAULTS).forEach((k) => { rules[k] = Number(raw[k]) })
    if (rules.maxAdvanceDays < 0 || rules.maxAdvanceDays > 7 ||
        rules.slotMinutes < 10 || rules.slotMinutes > 120 ||
        rules.maxDurationMinutes < 30 || rules.maxDurationMinutes > 720 ||
        rules.closeMinutes <= rules.openMinutes || rules.closeMinutes > 1440 ||
        rules.checkInGraceMinutes < 0 || rules.checkInGraceMinutes > 60 ||
        rules.tempLeaveMinutes < 10 || rules.tempLeaveMinutes > 180 ||
        rules.noShowLimit < 1 || rules.blacklistDays < 1 ||
        rules.dailyMaxBookings < 1) {
      wx.showModal({ title: '参数不合法', content: '请检查各数值范围：开放时段需在 0—1440 内且结束大于开始，单次时长 30—720 分钟，暂离 10—180 分钟。', showCancel: false })
      return
    }
    this.setData({ saving: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_RULES, { action: 'save', rules })
      .then(() => {
        this.setData({ saving: false })
        getApp().globalData.rules = rules
        wx.showToast({ title: '规则已生效', icon: 'success' })
        this.load()
      })
      .catch((err) => {
        this.setData({ saving: false })
        wx.showModal({ title: '保存失败', content: err.message || '请稍后重试', showCancel: false })
      })
  }
})
