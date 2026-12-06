const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createMockDb, loadFunction } = require('./helpers/mock-cloud')

const root = path.resolve(__dirname, '..')
const realNow = Date.now
const NOW = Date.parse('2026-12-06T04:00:00+08:00')
const rules = {
  _id: 'rules-default', key: 'default', maxAdvanceDays: 2, slotMinutes: 30,
  maxDurationMinutes: 240, dailyMaxBookings: 2, openMinutes: 0, closeMinutes: 1440,
  checkInGraceMinutes: 15, tempLeaveMinutes: 50, noShowLimit: 3, blacklistDays: 7
}

function setup(extra) {
  const mock = createMockDb(Object.assign({
    users: [{ _id: 'u1', openid: 'openid-user', nickName: '测试读者', role: 'reader', credit: 100, noShowCount: 0, totalBookings: 0, blacklisted: false }],
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', areaName: '一层', status: 'free', currentReservationId: '' }],
    rules: [rules],
    reservations: [], violations: [], operationLogs: [], seatSlotLocks: [], dailyBookingCounters: []
  }, extra || {}))
  mock.mockState.openid = 'openid-user'
  Date.now = () => NOW
  return mock
}

function load(name, mock) {
  return loadFunction(path.join(root, 'cloudfunctions', name, 'index.js'), mock)
}

function booking(overrides) {
  return Object.assign({
    seatId: 's1', date: '2026-12-06', startMinutes: 840, endMinutes: 900, requestId: 'req-1'
  }, overrides || {})
}

test.beforeEach(() => { Date.now = () => NOW })
test.afterEach(() => { Date.now = realNow })

test('非重叠时段可预约，重叠时段被拒绝', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const first = await create.main(booking())
  assert.equal(first.ok, true)
  assert.ok(first.data.reservationId)
  const second = await create.main(booking({ startMinutes: 900, endMinutes: 960, requestId: 'req-2' }))
  assert.equal(second.ok, true)
  const overlap = await create.main(booking({ startMinutes: 870, endMinutes: 930, requestId: 'req-3' }))
  assert.equal(overlap.ok, false)
  assert.equal(overlap.code, 'CONFLICT')
})

test('同一槽位并发创建只允许一个请求成功', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const results = await Promise.all([
    create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'race-a' })),
    create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'race-b' }))
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(mock.data.reservations && Object.keys(mock.data.reservations).length, 1)
})

test('相同 requestId 重复提交返回同一预约且不重复计数', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const first = await create.main(booking())
  const second = await create.main(booking())
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(second.data.idempotent, true)
  assert.equal(second.data.reservationId, first.data.reservationId)
  assert.equal(Object.keys(mock.data.reservations).length, 1)
  assert.equal(mock.data.dailyBookingCounters[Object.keys(mock.data.dailyBookingCounters)[0]].count, 1)
})

test('非法公历日期被拒绝', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const result = await create.main(booking({ date: '2026-02-30' }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'TIME_INVALID')
})

test('取消预约仍计入每日次数，不能通过取消绕过限制', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const cancel = load('reservation-cancel', mock)
  const first = await create.main(booking())
  assert.equal(first.ok, true)
  const second = await create.main(booking({ startMinutes: 900, endMinutes: 960, requestId: 'req-2' }))
  assert.equal(second.ok, true)
  const cancelled = await cancel.main({ reservationId: first.data.reservationId })
  assert.equal(cancelled.ok, true)
  const third = await create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'req-3' }))
  assert.equal(third.ok, false)
  assert.equal(third.code, 'DAILY_LIMIT')
})

test('取消与签到并发只能有一个合法操作成功，重复签到幂等', async () => {
  const mock = setup()
  const create = load('reservation-create', mock)
  const created = await create.main(booking({ startMinutes: 780, endMinutes: 840 }))
  assert.equal(created.ok, true)
  const id = created.data.reservationId
  const checkIn = load('check-in', mock)
  const cancel = load('reservation-cancel', mock)
  const results = await Promise.all([
    checkIn.main({ reservationId: id }),
    cancel.main({ reservationId: id })
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  const final = mock.data.reservations[id]
  assert.ok(final.status === 'checked_in' || final.status === 'cancelled')
  if (final.status === 'checked_in') {
    const again = await checkIn.main({ reservationId: id })
    assert.equal(again.ok, true)
    assert.equal(again.data.idempotent, true)
  }
})

test('暂离截止时间自动截断到预约结束时间', async () => {
  const endTs = NOW + 10 * 60000
  const mock = setup({
    reservations: [{
      _id: 'r-temp', openid: 'openid-user', seatId: 's1', seatCode: 'A-01', status: 'checked_in',
      startMinutes: 720, endMinutes: 790, startTs: NOW - 60 * 60000, endTs, checkInDeadline: NOW - 45 * 60000,
      date: '2026-12-06', slotMinutes: 30
    }],
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', status: 'occupied', currentReservationId: 'r-temp' }]
  })
  const leave = load('leave-temp', mock)
  const result = await leave.main({ reservationId: 'r-temp' })
  assert.equal(result.ok, true)
  assert.equal(result.data.leaveDeadline, endTs)
})

test('定时任务重复执行只产生一次爽约处罚', async () => {
  const mock = setup({
    users: [{ _id: 'u1', openid: 'openid-user', role: 'reader', credit: 100, noShowCount: 0, blacklisted: false }],
    reservations: [{
      _id: 'r-noshow', openid: 'openid-user', seatId: 's1', seatCode: 'A-01', status: 'booked',
      startMinutes: 600, endMinutes: 660, startTs: NOW - 120 * 60000, endTs: NOW - 60 * 60000,
      checkInDeadline: NOW - 105 * 60000, date: '2026-12-06', startClock: '10:00', slotMinutes: 30
    }],
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', status: 'reserved', currentReservationId: 'r-noshow' }]
  })
  const timer = load('release-timer', mock)
  const first = await timer.main({})
  const second = await timer.main({})
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(first.data.noShows, 1)
  assert.equal(second.data.noShows, 0)
  assert.equal(mock.data.users.u1.noShowCount, 1)
  assert.equal(mock.data.users.u1.credit, 90)
  assert.equal(Object.keys(mock.data.violations).length, 1)
})

test('暂离超时只释放座位并记录违规，不扣信用', async () => {
  const mock = setup({
    users: [{ _id: 'u1', openid: 'openid-user', role: 'reader', credit: 100, noShowCount: 0, blacklisted: false }],
    reservations: [{
      _id: 'r-timeout', openid: 'openid-user', seatId: 's1', seatCode: 'A-01', status: 'temporary',
      startMinutes: 600, endMinutes: 900, startTs: NOW - 180 * 60000, endTs: NOW + 60 * 60000,
      leaveDeadline: NOW - 60000, date: '2026-12-06', slotMinutes: 30
    }],
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', status: 'temporary', currentReservationId: 'r-timeout' }]
  })
  const timer = load('release-timer', mock)
  const result = await timer.main({})
  assert.equal(result.ok, true)
  assert.equal(result.data.tempTimeouts, 1)
  assert.equal(mock.data.users.u1.credit, 100)
  assert.equal(mock.data.users.u1.noShowCount, 0)
  assert.equal(Object.keys(mock.data.violations).length, 1)
})

test('申诉按实际变更回退，暂离超时不会错误增加信用或减少爽约', async () => {
  const mock = setup({
    users: [{ _id: 'u1', openid: 'openid-user', role: 'super_admin', credit: 80, noShowCount: 2, blacklisted: false }],
    violations: [
      { _id: 'v-temp', openid: 'openid-user', type: 'temp_timeout', handled: false, creditDelta: 0, noShowDelta: 0 },
      { _id: 'v-no', openid: 'openid-user', type: 'no_show', handled: false, creditDelta: -10, noShowDelta: 1 }
    ]
  })
  const adminViolation = load('admin-violation', mock)
  const temp = await adminViolation.main({ action: 'handle', violationId: 'v-temp' })
  assert.equal(temp.ok, true)
  assert.equal(mock.data.users.u1.credit, 80)
  assert.equal(mock.data.users.u1.noShowCount, 2)
  const noShow = await adminViolation.main({ action: 'handle', violationId: 'v-no' })
  assert.equal(noShow.ok, true)
  assert.equal(mock.data.users.u1.credit, 90)
  assert.equal(mock.data.users.u1.noShowCount, 1)
  const again = await adminViolation.main({ action: 'handle', violationId: 'v-no' })
  assert.equal(again.ok, true)
  assert.equal(again.data.idempotent, true)
  assert.equal(mock.data.users.u1.credit, 90)
})

test('普通管理员不能封禁或解封用户', async () => {
  const mock = setup({
    users: [
      { _id: 'admin', openid: 'openid-user', role: 'admin' },
      { _id: 'target', openid: 'target-user', role: 'reader', blacklisted: false }
    ]
  })
  const adminViolation = load('admin-violation', mock)
  const denied = await adminViolation.main({ action: 'block', openid: 'target-user', days: 7 })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'NO_PERMISSION')
  mock.data.users.admin.role = 'super_admin'
  const allowed = await adminViolation.main({ action: 'block', openid: 'target-user', days: 7 })
  assert.equal(allowed.ok, true)
})

test('座位总览可读取超过 500 条座位记录', async () => {
  const seats = Array.from({ length: 505 }, (_, i) => ({
    _id: 's' + i, code: 'S-' + String(i).padStart(3, '0'), areaId: 'a1', status: i % 2 ? 'free' : 'occupied'
  }))
  const mock = setup({ seats })
  const overview = load('seat-overview', mock)
  const result = await overview.main({})
  assert.equal(result.ok, true)
  assert.equal(result.data.stats.total, 505)
  assert.equal(result.data.seats.length, 505)
})

test('我的预约支持分页并拒绝非法分页参数', async () => {
  const reservations = Array.from({ length: 3 }, (_, i) => ({
    _id: 'r' + i, openid: 'openid-user', createdAt: NOW - i * 1000, status: 'booked'
  }))
  const mock = setup({ reservations })
  const mine = load('my-reservations', mock)
  const result = await mine.main({ page: 1, pageSize: 2 })
  assert.equal(result.ok, true)
  assert.equal(result.data.list.length, 2)
  assert.equal(result.data.pagination.hasMore, true)
  const invalid = await mine.main({ page: 0, pageSize: 2 })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'RULE_INVALID')
})

test('并发首次登录最终只保留一条用户记录', async () => {
  const mock = setup({ users: [] })
  const login = load('login', mock)
  const results = await Promise.all([login.main({}), login.main({})])
  assert.equal(results.every((r) => r.ok), true)
  assert.equal(Object.keys(mock.data.users).length, 1)
})

test('预约创建中途失败时事务完整回滚', async () => {
  const mock = setup()
  mock.mockState.failCollection = 'users'
  const create = load('reservation-create', mock)
  const result = await create.main(booking())
  assert.equal(result.ok, false)
  assert.equal(Object.keys(mock.data.reservations).length, 0)
  assert.equal(Object.keys(mock.data.seatSlotLocks).length, 0)
  assert.equal(Object.keys(mock.data.dailyBookingCounters).length, 0)
  assert.equal(mock.data.seats.s1.status, 'free')
})

test('Mock set 为覆盖语义，add 自定义 _id 才拒绝重复创建', async () => {
  const mock = setup()
  await mock.db.collection('test').doc('same').set({ data: { value: 1 } })
  await mock.db.collection('test').doc('same').set({ data: { value: 2 } })
  assert.equal(mock.data.test.same.value, 2)
  await mock.db.collection('test').add({ data: { _id: 'same', value: 3 } }).then(
    () => assert.fail('重复 add 应失败'),
    (err) => assert.match(err.message, /duplicate/)
  )
  assert.equal(mock.data.test.same.value, 2)
})

test('两个不同用户并发预约同一座位时段只允许一个成功且无残留写入', async () => {
  const mock = setup({
    users: [
      { _id: 'u1', openid: 'openid-a', role: 'reader', blacklisted: false },
      { _id: 'u2', openid: 'openid-b', role: 'reader', blacklisted: false }
    ]
  })
  const create = load('reservation-create', mock)
  const results = await Promise.all([
    mock.runAs('openid-a', () => create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'a' }))),
    mock.runAs('openid-b', () => create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'b' })))
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(Object.keys(mock.data.reservations).length, 1)
  assert.equal(Object.keys(mock.data.seatSlotLocks).length, 2)
  const winner = results.find((r) => r.ok).data.reservationId
  assert.ok(Object.values(mock.data.seatSlotLocks).every((lock) => lock.reservationId === winner))
  assert.equal(Object.values(mock.data.dailyBookingCounters).reduce((sum, item) => sum + item.count, 0), 1)
})

test('两个用户并发预约不同座位均可成功', async () => {
  const mock = setup({
    users: [
      { _id: 'u1', openid: 'openid-a', role: 'reader', blacklisted: false },
      { _id: 'u2', openid: 'openid-b', role: 'reader', blacklisted: false }
    ],
    seats: [
      { _id: 's1', code: 'A-01', areaId: 'a1', status: 'free', currentReservationId: '' },
      { _id: 's2', code: 'A-02', areaId: 'a1', status: 'free', currentReservationId: '' }
    ]
  })
  const create = load('reservation-create', mock)
  const results = await Promise.all([
    mock.runAs('openid-a', () => create.main(booking({ requestId: 'a' }))),
    mock.runAs('openid-b', () => create.main(booking({ seatId: 's2', requestId: 'b' })))
  ])
  assert.equal(results.every((r) => r.ok), true)
  assert.equal(Object.keys(mock.data.reservations).length, 2)
})

test('每日次数按创建日期统计，预约未来日期不能绕过上限', async () => {
  const mock = setup({
    reservations: [
      { _id: 'old-target', openid: 'openid-user', seatId: 's1', date: '2026-12-07', status: 'cancelled', createdAt: NOW - 1000 },
      { _id: 'old-created', openid: 'openid-user', seatId: 's1', date: '2026-12-06', status: 'finished', createdAt: NOW - 86400000 }
    ]
  })
  const create = load('reservation-create', mock)
  const first = await create.main(booking({ date: '2026-12-07', startMinutes: 960, endMinutes: 1020, requestId: 'tomorrow' }))
  assert.equal(first.ok, true)
  const second = await create.main(booking({ date: '2026-12-08', startMinutes: 960, endMinutes: 1020, requestId: 'day-after' }))
  assert.equal(second.ok, false)
  assert.equal(second.code, 'DAILY_LIMIT')
  const counter = Object.values(mock.data.dailyBookingCounters)[0]
  assert.equal(counter.date, '2026-12-06')
  assert.equal(counter.count, 2)
})

test('无计数器历史预约已达上限时拒绝预约且不创建计数器', async () => {
  const mock = setup({
    reservations: [0, 1].map((i) => ({
      _id: 'history-' + i, openid: 'openid-user', seatId: 's1', date: '2026-12-06',
      status: 'cancelled', createdAt: NOW - (i + 1) * 1000
    }))
  })
  const create = load('reservation-create', mock)
  const result = await create.main(booking())
  assert.equal(result.ok, false)
  assert.equal(result.code, 'DAILY_LIMIT')
  assert.equal(Object.keys(mock.data.dailyBookingCounters).length, 0)
  assert.equal(Object.keys(mock.data.reservations).length, 2)
})

test('旧版本漏算历史的计数器不会继续绕过每日上限', async () => {
  const crypto = require('node:crypto')
  const counterId = 'daily_' + crypto.createHash('sha1').update('openid-user|2026-12-06').digest('hex').slice(0, 32)
  const mock = setup({
    reservations: [0, 1].map((i) => ({
      _id: 'history-' + i, openid: 'openid-user', seatId: 's1', date: '2026-12-06',
      status: 'cancelled', createdAt: NOW - (i + 1) * 1000
    })),
    dailyBookingCounters: [{ _id: counterId, openid: 'openid-user', date: '2026-12-06', count: 1 }]
  })
  const result = await load('reservation-create', mock).main(booking())
  assert.equal(result.ok, false)
  assert.equal(result.code, 'DAILY_LIMIT')
  assert.equal(mock.data.dailyBookingCounters[counterId].count, 1)
})

test('同一用户不同座位并发初始化计数器不会丢失历史计数', async () => {
  const mock = setup({
    seats: [
      { _id: 's1', code: 'A-01', areaId: 'a1', status: 'free', currentReservationId: '' },
      { _id: 's2', code: 'A-02', areaId: 'a1', status: 'free', currentReservationId: '' }
    ],
    reservations: [{
      _id: 'history', openid: 'openid-user', seatId: 's1', date: '2026-12-06',
      status: 'cancelled', createdAt: NOW - 1000
    }]
  })
  const create = load('reservation-create', mock)
  const results = await Promise.all([
    create.main(booking({ startMinutes: 960, endMinutes: 1020, requestId: 'counter-a' })),
    create.main(booking({ seatId: 's2', startMinutes: 960, endMinutes: 1020, requestId: 'counter-b' }))
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(results.filter((r) => !r.ok && r.code === 'DAILY_LIMIT').length, 1)
  assert.equal(Object.values(mock.data.dailyBookingCounters)[0].count, 2)
})

function checkInFixture(seatStatus, currentReservationId) {
  return {
    users: [{ _id: 'u1', openid: 'openid-user', role: 'reader', blacklisted: false }],
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', status: seatStatus, currentReservationId }],
    reservations: [{
      _id: 'r-checkin', openid: 'openid-user', seatId: 's1', seatCode: 'A-01', status: 'booked',
      startMinutes: 840, endMinutes: 900, startTs: NOW - 60000, endTs: NOW + 3600000,
      checkInDeadline: NOW + 840000, date: '2026-12-06', slotMinutes: 30
    }]
  }
}

test('读者签到不能覆盖维修状态', async () => {
  const mock = setup(checkInFixture('maintenance', 'r-checkin'))
  const result = await load('check-in', mock).main({ reservationId: 'r-checkin' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'SEAT_UNAVAILABLE')
  assert.equal(mock.data.reservations['r-checkin'].status, 'booked')
  assert.equal(mock.data.seats.s1.status, 'maintenance')
})

test('读者签到拒绝预约与座位绑定不一致', async () => {
  const mock = setup(checkInFixture('reserved', 'other-reservation'))
  const result = await load('check-in', mock).main({ reservationId: 'r-checkin' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'SEAT_UNAVAILABLE')
  assert.equal(mock.data.reservations['r-checkin'].status, 'booked')
})

test('提前签到允许从未绑定且空闲的座位进入使用中', async () => {
  const mock = setup(checkInFixture('free', ''))
  const result = await load('check-in', mock).main({ reservationId: 'r-checkin' })
  assert.equal(result.ok, true)
  assert.equal(mock.data.seats.s1.status, 'occupied')
  assert.equal(mock.data.seats.s1.currentReservationId, 'r-checkin')
})

test('管理员协助签到同样不能覆盖维修状态', async () => {
  const fixture = checkInFixture('maintenance', 'r-checkin')
  fixture.users.push({ _id: 'admin', openid: 'openid-admin', role: 'admin' })
  const mock = setup(fixture)
  const result = await mock.runAs('openid-admin', () => load('admin-order', mock).main({
    action: 'manualCheckIn', reservationId: 'r-checkin', reason: '测试'
  }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'SEAT_UNAVAILABLE')
  assert.equal(mock.data.reservations['r-checkin'].status, 'booked')
  assert.equal(mock.data.seats.s1.status, 'maintenance')
})

test('管理员协助签到校验通过后更新座位并记录操作者', async () => {
  const fixture = checkInFixture('reserved', 'r-checkin')
  fixture.users.push({ _id: 'admin', openid: 'openid-admin', role: 'admin' })
  const mock = setup(fixture)
  const result = await mock.runAs('openid-admin', () => load('admin-order', mock).main({
    action: 'manualCheckIn', reservationId: 'r-checkin', reason: '读者不会操作'
  }))
  assert.equal(result.ok, true)
  assert.equal(mock.data.seats.s1.status, 'occupied')
  assert.equal(mock.data.reservations['r-checkin'].manualCheckInBy, 'openid-admin')
})
