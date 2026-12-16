// 与云函数 cloudfunctions/*/index.js 中的状态机保持一致

const SEAT_STATUS = {
  FREE: 'free',           // 空闲，可预约 / 可现场取号
  RESERVED: 'reserved',   // 已被线上预约，等待签到
  OCCUPIED: 'occupied',   // 在座使用中
  TEMPORARY: 'temporary', // 暂离保留中（默认 50 分钟）
  MAINTENANCE: 'maintenance', // 维护 / 停用
  WALK_IN: 'walk_in'      // 现场号牌取座（不占线上预约名额）
}

const SEAT_META = {
  free:       { text: '空闲',   tag: 'tag-free',      color: '#2E9E6B', bookable: true },
  reserved:   { text: '已预约', tag: 'tag-reserved',  color: '#E39B3A', bookable: false },
  occupied:   { text: '使用中', tag: 'tag-busy',      color: '#D9534F', bookable: false },
  temporary:  { text: '暂离',   tag: 'tag-temporary', color: '#4A90D9', bookable: false },
  maintenance:{ text: '维护',   tag: 'tag-maint',     color: '#9AA5B1', bookable: false },
  walk_in:    { text: '现场',   tag: 'tag-plain',     color: '#8A94A6', bookable: false }
}

const RESERVATION_STATUS = {
  BOOKED: 'booked',
  CHECKED_IN: 'checked_in',
  TEMPORARY: 'temporary',
  FINISHED: 'finished',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',   // 逾期未签到，自动释放
  NO_SHOW: 'no_show'    // 爽约（计入违规）
}

const RESERVATION_META = {
  booked:     { text: '待签到',   tag: 'tag-reserved',  active: true },
  checked_in: { text: '使用中',   tag: 'tag-busy',      active: true },
  temporary:  { text: '暂离中',   tag: 'tag-temporary', active: true },
  finished:   { text: '已完成',   tag: 'tag-free',      active: false },
  cancelled:  { text: '已取消',   tag: 'tag-plain',     active: false },
  expired:    { text: '已过期',   tag: 'tag-plain',     active: false },
  no_show:    { text: '爽约',     tag: 'tag-busy',      active: false }
}

const ROLE = { READER: 'reader', ADMIN: 'admin', SUPER_ADMIN: 'super_admin' }
const ROLE_TEXT = { reader: '读者', admin: '馆员', super_admin: '超级管理员' }

const LEGEND = [
  { key: 'free', text: '空闲可约' },
  { key: 'reserved', text: '已预约' },
  { key: 'occupied', text: '使用中' },
  { key: 'temporary', text: '暂离保留' },
  { key: 'walk_in', text: '现场取号' },
  { key: 'maintenance', text: '维护停用' }
]

const CLOUD_FUNCTIONS = {
  LOGIN: 'login',
  SEAT_OVERVIEW: 'seat-overview',
  RESERVATION_CREATE: 'reservation-create',
  RESERVATION_CANCEL: 'reservation-cancel',
  CHECK_IN: 'check-in',
  LEAVE_TEMP: 'leave-temp',
  RESUME_SEAT: 'resume-seat',
  FINISH_SEAT: 'finish-seat',
  MY_RESERVATIONS: 'my-reservations',
  ADMIN_SEAT: 'admin-seat',
  ADMIN_SPACE: 'admin-space',
  ADMIN_ORDER: 'admin-order',
  ADMIN_STATS: 'admin-stats',
  ADMIN_RULES: 'admin-rules',
  ADMIN_VIOLATION: 'admin-violation',
  NOTICE: 'notice',
  INIT_DATABASE: 'init-database'
}

module.exports = {
  SEAT_STATUS, SEAT_META, RESERVATION_STATUS, RESERVATION_META,
  ROLE, ROLE_TEXT, LEGEND, CLOUD_FUNCTIONS
}
