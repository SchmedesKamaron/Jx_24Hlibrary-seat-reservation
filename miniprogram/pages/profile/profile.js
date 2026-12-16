const cloud = require('../../utils/cloud')
const auth = require('../../utils/auth')
const { CLOUD_FUNCTIONS, ROLE_TEXT } = require('../../utils/constants')

Page({
  data: {
    user: {}, avatarText: '读', roleText: '读者', rules: { noShowLimit: 3, blacklistDays: 7 },
    menuGroups: []
  },

  onShow() { this.load() },

  load() {
    auth.ensureLogin()
      .then((user) => {
        const rules = getApp().globalData.rules || this.data.rules
        const isAdmin = auth.isAdmin(user)
        const groups = [
          {
            key: 'service', title: '读者服务', items: [
              { key: 'orders', icon: '▤', text: '我的预约' },
              { key: 'checkin', icon: '◎', text: '到馆签到' },
              { key: 'notices', icon: '▦', text: '公告与到馆指南' },
              { key: 'onsite', icon: '⌂', text: '现场号牌取座说明' }
            ]
          }
        ]
        if (isAdmin) {
          groups.push({
            key: 'admin', title: '馆员工作台', items: [
              { key: 'admin', icon: '⚙', text: '管理者端（数据看板）', badge: '馆员' },
              { key: 'admin-space', icon: '▤', text: '楼层与自习室配置' },
              { key: 'admin-seats', icon: '▣', text: '座位与分区管理' },
              { key: 'admin-orders', icon: '≡', text: '预约订单与巡查' },
              { key: 'admin-rules', icon: '☷', text: '预约规则配置' }
            ]
          })
        }
        groups.push({
          key: 'about', title: '账号与关于', items: [
            { key: 'nickname', icon: '✎', text: '设置昵称' },
            { key: 'about', icon: 'ⓘ', text: '关于本项目' },
            { key: 'license', icon: '§', text: '开源协议' },
            { key: 'cache', icon: '↻', text: '清除本地缓存' }
          ]
        })
        this.setData({
          user, rules,
          avatarText: (user.nickName || '读').slice(0, 1),
          roleText: ROLE_TEXT[user.role] || '读者',
          menuGroups: groups
        })
      })
      .catch((err) => wx.showToast({ title: err.message || '登录失败', icon: 'none' }))
  },

  onMenuTap(e) {
    const key = e.currentTarget.dataset.key
    switch (key) {
      case 'orders': wx.switchTab({ url: '/pages/orders/orders' }); break
      case 'checkin': wx.navigateTo({ url: '/pages/checkin/checkin' }); break
      case 'notices': wx.navigateTo({ url: '/pages/notices/notices' }); break
      case 'onsite':
        wx.showModal({
          title: '现场号牌取座',
          content: '24 小时阅览空间保留现场号牌取座、直接就座模式。读者到馆后按馆内现行制度领取号牌即可使用座位，无需线上预约；暂离登记与 50 分钟座位保留规则同样适用。该功能保障老年群体及不熟悉智能设备操作的读者正常使用。',
          showCancel: false
        })
        break
      case 'admin': wx.navigateTo({ url: '/pages/admin/admin' }); break
      case 'admin-space': wx.navigateTo({ url: '/pages/admin-space/admin-space' }); break
      case 'admin-seats': wx.navigateTo({ url: '/pages/admin-seats/admin-seats' }); break
      case 'admin-orders': wx.navigateTo({ url: '/pages/admin-orders/admin-orders' }); break
      case 'admin-rules': wx.navigateTo({ url: '/pages/admin-rules/admin-rules' }); break
      case 'nickname': this.editNickname(); break
      case 'about':
        wx.showModal({
          title: '关于本项目',
          content: '江西电力职业技术学院图书馆 24 小时阅览空间座位实时查询与线上预约小程序，包含读者端与馆员管理端，基于微信原生小程序 + 云开发构建。源码以 MIT 协议开源。',
          showCancel: false
        })
        break
      case 'license':
        wx.showModal({ title: '开源协议', content: 'MIT License\n\nCopyright (c) 2026 Library Seat Reservation Contributors\n\n详见仓库根目录 LICENSE 文件。', showCancel: false })
        break
      case 'cache':
        wx.showModal({
          title: '清除缓存', content: '将清除本地登录缓存并重新获取账号信息。',
          success: (r) => { if (r.confirm) { auth.logout(); auth.ensureLogin(true).then(() => { wx.showToast({ title: '已刷新', icon: 'success' }); this.load() }) } }
        })
        break
      default: wx.showToast({ title: '功能开发中', icon: 'none' })
    }
  },

  editNickname() {
    wx.showModal({
      title: '设置昵称', editable: true, placeholderText: '请输入昵称（最多 12 字）',
      success: (r) => {
        if (!r.confirm || !r.content) return
        const nickName = String(r.content).trim().slice(0, 12)
        if (!nickName) return
        cloud.call(CLOUD_FUNCTIONS.LOGIN, { action: 'updateProfile', nickName })
          .then((user) => {
            auth.logout()
            auth.ensureLogin(true)
            wx.showToast({ title: '已保存', icon: 'success' })
            this.load()
          })
          .catch((err) => wx.showToast({ title: err.message || '保存失败', icon: 'none' }))
      }
    })
  }
})
