const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

const emptyFloor = () => ({ mode: 'floor', _id: '', name: '', sort: '' })
const emptyRoom = () => ({
  mode: 'room', _id: '', name: '', floorId: '', prefix: '', seatCount: '20',
  description: '', power: false, nearWindow: false, quiet: false
})

Page({
  data: {
    state: 'loading', errorText: '',
    floors: [], rooms: [], groupedFloors: [], unassigned: [],
    activeFloorId: '', activeRooms: [], activeFloorName: '全部楼层',
    floorNames: [], floorIndex: 0, floorPickedName: '请选择楼层',
    showForm: false, formTitle: '', form: emptyFloor()
  },

  onLoad() { this.load() },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh()) },

  load() {
    this.setData({ state: 'loading' })
    return auth.requireAdmin()
      .then(() => cloud.call(CLOUD_FUNCTIONS.ADMIN_SPACE, { action: 'list' }))
      .then((res) => {
        const floors = res.floors || []
        const rooms = res.rooms || []
        const unassigned = res.unassigned || []
        const groupedFloors = floors.map((f) => ({
          ...f,
          rooms: rooms.filter((r) => r.floorId === f._id)
        }))
        const activeFloorId = this.data.activeFloorId || ''
        const activeFloor = floors.find((f) => f._id === activeFloorId)
        const activeRooms = activeFloorId
          ? rooms.filter((r) => r.floorId === activeFloorId)
          : rooms
        const floorNames = floors.map((f) => f.name)
        this.setData({
          state: 'content', floors, rooms, unassigned, groupedFloors,
          activeRooms,
          activeFloorName: activeFloor ? activeFloor.name : '全部楼层',
          floorNames
        })
      })
      .catch((err) => this.setData({ state: 'error', errorText: err.message || '空间配置加载失败' }))
  },

  onFloorTap(e) {
    const id = e.currentTarget.dataset.id || ''
    const activeFloor = this.data.floors.find((f) => f._id === id)
    this.setData({
      activeFloorId: id,
      activeFloorName: activeFloor ? activeFloor.name : '全部楼层',
      activeRooms: id ? this.data.rooms.filter((r) => r.floorId === id) : this.data.rooms
    })
  },

  syncFloorPicker(floorId) {
    const idx = this.data.floors.findIndex((f) => f._id === floorId)
    const i = idx >= 0 ? idx : 0
    const picked = this.data.floors[i]
    this.setData({
      floorIndex: i,
      floorPickedName: picked ? picked.name : '请先创建楼层',
      'form.floorId': picked ? picked._id : ''
    })
  },

  openFloor(e) {
    const id = e.currentTarget.dataset.id || ''
    const floor = this.data.floors.find((f) => f._id === id)
    const form = floor
      ? { ...emptyFloor(), _id: floor._id, name: floor.name, sort: String(floor.sort || '') }
      : emptyFloor()
    this.setData({ showForm: true, formTitle: floor ? '编辑楼层' : '新增楼层', form })
  },

  openRoom(e) {
    const id = e.currentTarget.dataset.id || ''
    const room = this.data.rooms.find((r) => r._id === id)
    const form = room
      ? {
          ...emptyRoom(), _id: room._id, name: room.name, floorId: room.floorId,
          prefix: room.prefix || '', seatCount: String(room.seatCount || 0),
          description: room.description || '',
          power: !!room.power, nearWindow: !!room.nearWindow, quiet: !!room.quiet
        }
      : { ...emptyRoom(), floorId: this.data.activeFloorId }
    this.setData({ showForm: true, formTitle: room ? '编辑自习室' : '新增自习室', form }, () => this.syncFloorPicker(form.floorId))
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

  onFloorPick(e) {
    const i = Number(e.detail.value)
    const picked = this.data.floors[i]
    this.setData({ floorIndex: i, floorPickedName: picked ? picked.name : '', 'form.floorId': picked ? picked._id : '' })
  },

  onSave() {
    const f = this.data.form
    let payload
    if (f.mode === 'floor') {
      payload = { action: 'saveFloor', _id: f._id, name: f.name.trim(), sort: Number(f.sort) || 0 }
      if (!payload.name) { wx.showToast({ title: '请填写楼层名称', icon: 'none' }); return }
    } else {
      const count = Number(f.seatCount)
      payload = {
        action: 'saveRoom', _id: f._id, name: f.name.trim(), floorId: f.floorId,
        prefix: f.prefix.trim().toUpperCase(), seatCount: count,
        description: f.description.trim(),
        power: f.power, nearWindow: f.nearWindow, quiet: f.quiet
      }
      if (!payload.name || !payload.floorId || !payload.prefix) {
        wx.showToast({ title: '请填写名称、选择楼层并填写编号前缀', icon: 'none' }); return
      }
      if (!(count >= 0 && count <= 200)) {
        wx.showToast({ title: '座位数需在 0-200 之间', icon: 'none' }); return
      }
    }
    wx.showLoading({ title: '保存中', mask: true })
    cloud.call(CLOUD_FUNCTIONS.ADMIN_SPACE, payload)
      .then((res) => {
        wx.hideLoading()
        this.setData({ showForm: false })
        const sync = res && res.sync
        if (sync) {
          wx.showModal({
            title: '保存成功',
            content: '已按配置同步座位：新增 ' + sync.created + ' 席，删除 ' + sync.removed + ' 席' +
              (sync.keptDueToReservation ? '，' + sync.keptDueToReservation + ' 席因有预约保留' : '') +
              (sync.conflicts ? '，' + sync.conflicts + ' 个编号冲突已跳过' : '') + '。',
            showCancel: false
          })
        } else {
          wx.showToast({ title: '已保存', icon: 'success' })
        }
        this.load()
      })
      .catch((err) => { wx.hideLoading(); wx.showModal({ title: '保存失败', content: err.message || '请稍后重试', showCancel: false }) })
  },

  onSyncSeats(e) {
    const id = e.currentTarget.dataset.id
    const room = this.data.rooms.find((r) => r._id === id) || {}
    wx.showModal({
      title: '同步座位',
      content: '将按「' + (room.name || '该自习室') + '」的配置（' + (room.seatCount || 0) + ' 席，前缀 ' + (room.prefix || '') + '）补齐缺失座位，并删除多余且无预约的座位。确认执行？',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '同步中', mask: true })
        cloud.call(CLOUD_FUNCTIONS.ADMIN_SPACE, { action: 'syncSeats', _id: id })
          .then((res) => {
            wx.hideLoading()
            const s = res.sync || {}
            wx.showModal({
              title: '同步完成',
              content: '新增 ' + (s.created || 0) + ' 席，删除 ' + (s.removed || 0) + ' 席' +
                (s.keptDueToReservation ? '，' + s.keptDueToReservation + ' 席因有预约保留' : '') + '。',
              showCancel: false
            })
            this.load()
          })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: err.message || '同步失败', icon: 'none' }) })
      }
    })
  },

  onDelete() {
    const f = this.data.form
    const isFloor = f.mode === 'floor'
    wx.showModal({
      title: isFloor ? '删除楼层' : '删除自习室',
      content: isFloor
        ? '仅当该楼层下没有自习室时才可删除。确认删除？'
        : '将同时删除该自习室下所有无预约的座位，操作不可恢复。确认删除？',
      success: (r) => {
        if (!r.confirm) return
        const action = isFloor ? 'removeFloor' : 'removeRoom'
        cloud.call(CLOUD_FUNCTIONS.ADMIN_SPACE, { action, _id: f._id })
          .then(() => { this.setData({ showForm: false }); wx.showToast({ title: '已删除', icon: 'success' }); this.load() })
          .catch((err) => wx.showModal({ title: '删除失败', content: err.message || '请稍后重试', showCancel: false }))
      }
    })
  }
})
