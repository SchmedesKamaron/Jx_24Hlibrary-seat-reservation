// 云函数调用统一封装：所有云函数返回 { ok, data } 或 { ok:false, code, message }
const ERROR_TEXT = {
  NOT_LOGIN: '登录状态已失效，请重新进入小程序',
  NO_PERMISSION: '当前账号没有管理权限',
  BLACKLISTED: '账号处于预约限制期，暂无法使用线上预约',
  SEAT_TAKEN: '该座位已被预约，请刷新后重新选择',
  SEAT_UNAVAILABLE: '该座位当前不可预约',
  TIME_INVALID: '所选时段不符合预约规则',
  DAILY_LIMIT: '已达到当日预约次数上限',
  CONFLICT: '该时段与已有预约冲突',
  NOT_FOUND: '记录不存在或已被处理',
  STATUS_INVALID: '当前状态不允许该操作',
  CHECKIN_EXPIRED: '已超过签到宽限时间，座位已自动释放',
  SIGN_CODE_INVALID: '签到码不正确，请核对后重试',
  RULE_INVALID: '规则参数不合法'
}

function normalize(err) {
  const e = new Error(err.message || ERROR_TEXT[err.code] || '网络异常，请稍后重试')
  e.code = err.code || 'UNKNOWN'
  return e
}

function call(name, data) {
  return new Promise((resolve, reject) => {
    if (!wx.cloud) {
      reject(normalize({ code: 'NO_CLOUD', message: '当前环境不支持云开发' }))
      return
    }
    wx.cloud.callFunction({ name, data: data || {} })
      .then((res) => {
        const result = res && res.result ? res.result : {}
        if (result.ok === false) {
          const e = new Error(result.message || ERROR_TEXT[result.code] || '操作失败')
          e.code = result.code || 'UNKNOWN'
          reject(e)
          return
        }
        resolve(result.data === undefined ? result : result.data)
      })
      .catch((err) => reject(normalize(err)))
  })
}

function callWithLoading(name, data, tip) {
  if (tip) wx.showLoading({ title: tip, mask: true })
  return call(name, data)
    .then((res) => {
      if (tip) wx.hideLoading()
      return res
    })
    .catch((err) => {
      if (tip) wx.hideLoading()
      throw err
    })
}

function toastError(err) {
  wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none', duration: 2500 })
}

module.exports = { call, callWithLoading, toastError, normalize, ERROR_TEXT }
