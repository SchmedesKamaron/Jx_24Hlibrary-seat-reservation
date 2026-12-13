const auth = require('./utils/auth')

App({
  globalData: {
    appName: '江西电力职业技术学院图书馆 24 小时阅览空间',
    userInfo: null,
    rules: null,
    cloudReady: false,
    loginError: ''
  },

  onLaunch() {
    if (!wx.cloud) {
      wx.showModal({
        title: '基础库版本过低',
        content: '请将微信客户端或开发者工具基础库升级至 2.17.1 以上后再使用。',
        showCancel: false
      })
      return
    }
    // DYNAMIC_CURRENT_ENV：自动使用当前小程序绑定的云环境，源码无需硬编码 env id
    wx.cloud.init({ env: wx.cloud.DYNAMIC_CURRENT_ENV, traceUser: true })
    this.globalData.cloudReady = true

    auth.ensureLogin()
      .then((user) => {
        this.globalData.userInfo = user
        if (this.userReadyCallback) this.userReadyCallback(user)
      })
      .catch((err) => {
        this.globalData.loginError = err.message || '登录失败'
        if (this.userReadyCallback) this.userReadyCallback(null)
      })
  },

  // 页面可调用：等待登录态就绪
  waitForUser(callback) {
    if (this.globalData.userInfo || this.globalData.loginError) {
      callback(this.globalData.userInfo)
      return
    }
    this.userReadyCallback = callback
  }
})
