const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const { CLOUD_FUNCTIONS, SEAT_META } = require('../../utils/constants')

const STATUS_OPTIONS = [
  { value: 'free', label: '空闲' },
  { value: 'maintenance', label: '维护停用' },
  { value: 'walk_in', label: '现场取号（占用）' }
]

const emptyForm = () => ({
  mode: 'seat', _id: '', code: '', areaId: '', status: 'free',
  power: false, nearWindow: false, quiet: false, note: '',
  name: '', floor: '', description: '',
  prefix: 'A', count: '10', startNo: '1'
})

Page({
  data: {
    state: 'loading', errorText: '',
    areas: [], seats: [], visibleSeats: [], activeArea: '',
    areaNames: [], areaIndex: 0, areaPickedName: '请选择分区',
    statusNames: STATUS_OPTIONS.map((x) => x.label), statusIndex: 0, statusPickedName: '空闲',
    showForm: false, formTitle: '', form: emptyForm()
  },

  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_SEAT, { action: 'list' }))
      .then((res) => {
        const areas = (res.areas || []).map((a) => ({
          ...a, count: (res.seats || []).filter((s) => s.areaId === a._id).length
        }))
        const seats = (res.seats || []).map((s) => {
          const meta = SEAT_META[s.status] || {}
          const area = areas.find((a) => a._id === s.areaId) || {}
          const features = []
          if (s.power) features.push('电源')
          if (s.nearWindow) features.push('靠窗')
          if (s.quiet) features.push('静音')
          return {
            ...s,
            areaName: area.name || '未分区',
            featureText: features.join(' · ') || '普通席位',
            statusText: meta.text || s.status,
            statusTag: meta.tag || 'tag-plain'
          }
        })
        this.setData({
          state: seats.length ? 'content' : 'empty',
          areas, seats, visibleSeats: seats, activeArea: '',
          areaNames: areas
        })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '座位数据加载失败' }))
  },

  onAreaTap(e) {
    const id = e.currentTarget.dataset.id
    this.setData({ activeArea: id, visibleSeats: id ? this.data.seats.filter((s) => s.areaId === id) : this.data.seats })
  },

  syncAreaPicker(areaId) {
    const idx = this.data.areaNames.findIndex((a) => a._id === areaId)
    const i = idx >= 0 ? idx : 0
    const picked = this.data.areaNames[i]
    this.setData({
      areaIndex: i,
      areaPickedName: picked ? picked.name : '请先创建分区',
      'form.areaId': picked ? picked._id : ''
    })
  },

  openArea() {
    this.setData({ showForm: true, formTitle: '新增 / 编辑分区', form: { ...emptyForm(), mode: 'area' } })
  },

  openBatch() {
    const form = { ...emptyForm(), mode: 'batch' }
    this.setData({ showForm: true, formTitle: '批量生成座位', form }, () => this.syncAreaPicker(''))
  },

  openSeat(e) {
    const id = e.currentTarget.dataset.id || ''
    const seat = this.data.seats.find((s) => s._id === id)
    const form = seat
      ? {
          ...emptyForm(), mode: 'seat', _id: seat._id, code: seat.code, areaId: seat.areaId,
          status: seat.status === 'maintenance' ? 'maintenance' : (seat.status === 'walk_in' ? 'walk_in' : 'free'),
          power: !!seat.power, nearWindow: !!seat.nearWindow, quiet: !!seat.quiet, note: seat.note || ''
        }
      : { ...emptyForm(), mode: 'seat' }
    this.setData({ showForm: true, formTitle: seat ? '编辑座位 ' + seat.code : '新增座位', form }, () => this.syncAreaPicker(form.areaId))
    if (seat) {
      const si = STATUS_OPTIONS.findIndex((x) => x.value === form.status)
      this.setData({ statusIndex: si < 0 ? 0 : si, statusPickedName: STATUS_OPTIONS[si < 0 ? 0 : si].label })
    }
  },

  closeForm() { this.setData({ showForm: false }) },
  noop() {},

  onInput(e) {
    this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value })
  },

  toggleFlag(e) {
    const key = 'form.' + e.currentTarget.dataset.field
    this.setData({ [key]: !this.data.form[e.currentTarget.dataset.field] })
  },

  onAreaPick(e) {
    const i = Number(e.detail.value)
    const picked = this.data.areaNames[i]
    this.setData({ areaIndex: i, areaPickedName: picked ? picked.name : '', 'form.areaId': picked ? picked._id : '' })
  },

  onStatusPick(e) {
    const i = Number(e.detail.value)
    this.setData({ statusIndex: i, statusPickedName: STATUS_OPTIONS[i].label, 'form.status': STATUS_OPTIONS[i].value })
  },

  onSave() {
    const f = this.data.form
    let payload
    if (f.mode === 'area') {
      payload = { action: 'saveArea', name: f.name.trim(), floor: f.floor.trim(), description: f.description.trim() }
      if (!payload.name) { wx.showToast({ title: '请填写分区名称', icon: 'none' }); return }
    } else if (f.mode === 'batch') {
      payload = {
        action: 'batchCreate',
        areaId: f.areaId, prefix: f.prefix.trim(),
        count: Number(f.count), startNo: Number(f.startNo),
        power: f.power, nearWindow: f.nearWindow, quiet: f.quiet
      }
      if (!payload.areaId || !payload.prefix || !(payload.count > 0 && payload.count <= 60)) {
        wx.showToast({ title: '请检查分区、前缀与数量', icon: 'none' }); return
      }
    } else {
      payload = {
        action: 'saveSeat', _id: f._id, code: f.code.trim(), areaId: f.areaId,
        status: f.status, power: f.power, nearWindow: f.nearWindow, quiet: f.quiet, note: f.note.trim()
      }
      if (!payload.code || !payload.areaId) { wx.showToast({ title: '请填写编号并选择分区', icon: 'none' }); return }
    }
    wx.showLoading({ title: '保存中', mask: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_SEAT, payload)
      .then(() => { wx.hideLoading(); this.setData({ showForm: false }); wx.showToast({ title: '已保存', icon: 'success' }); this.load() })
      .catch((err) => { wx.hideLoading(); wx.showModal({ title: '保存失败', content: err.message || '请稍后重试', showCancel: false }) })
  },

  onDelete() {
    wx.showModal({
      title: '删除座位', content: '删除后不可恢复，若该座位存在进行中的预约请先处理。确认删除？',
      success: (r) => {
        if (!r.confirm) return
        cloud.call(CLOUD_FUNCTIONS.ADMIN_SEAT, { action: 'removeSeat', _id: this.data.form._id })
          .then(() => { this.setData({ showForm: false }); wx.showToast({ title: '已删除', icon: 'success' }); this.load() })
          .catch((err) => wx.showToast({ title: err.message || '删除失败', icon: 'none' }))
      }
    })
  }
})
