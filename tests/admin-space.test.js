const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createMockDb, loadFunction } = require('./helpers/mock-cloud')

const root = path.resolve(__dirname, '..')
const admin = { _id: 'u-admin', openid: 'openid-admin', role: 'super_admin' }
const reader = { _id: 'u-reader', openid: 'openid-reader', role: 'reader' }

function setup(extra) {
  const mock = createMockDb(Object.assign({
    users: [admin, reader],
    floors: [{ _id: 'f1', code: 'FLOOR-1', name: '一层', sort: 1, enabled: true }],
    areas: [{ _id: 'a1', code: 'ROOM-1', name: '静音阅览室', floorId: 'f1', prefix: 'A', seatCount: 3, sort: 1, enabled: true }],
    seats: [],
    reservations: [],
    operationLogs: []
  }, extra || {}))
  mock.mockState.openid = 'openid-admin'
  return mock
}

function load(mock) {
  return loadFunction(path.join(root, 'cloudfunctions', 'admin-space', 'index.js'), mock)
}

test('按配置座位数自动生成座位并回写统计', async () => {
  const mock = setup()
  const res = await load(mock).main({ action: 'syncSeats', _id: 'a1' })
  assert.equal(res.ok, true)
  assert.equal(res.data.sync.created, 3)
  const codes = Object.values(mock.data.seats).map((s) => s.code).sort()
  assert.deepEqual(codes, ['A-01', 'A-02', 'A-03'])
  assert.equal(mock.data.areas.a1.lastSyncedAt > 0, true)
  assert.equal(mock.data.seats[Object.keys(mock.data.seats)[0]].floorId, 'f1')
})

test('已有座位不会被重复生成，编号冲突被跳过', async () => {
  const mock = setup({
    seats: [
      { _id: 's1', code: 'A-01', areaId: 'a1', floorId: 'f1', status: 'free' },
      { _id: 's2', code: 'A-02', areaId: 'other', floorId: 'f1', status: 'free' }
    ]
  })
  const res = await load(mock).main({ action: 'syncSeats', _id: 'a1' })
  assert.equal(res.ok, true)
  assert.equal(res.data.sync.conflicts, 1)
  const codes = Object.values(mock.data.seats).filter((s) => s.areaId === 'a1').map((s) => s.code).sort()
  assert.deepEqual(codes, ['A-01', 'A-03'])
})

test('减少座位数时删除多余座位但保留有进行中预约的座位', async () => {
  const mock = setup({
    areas: [{ _id: 'a1', name: '静音阅览室', floorId: 'f1', prefix: 'A', seatCount: 2, sort: 1 }],
    seats: [
      { _id: 's1', code: 'A-01', areaId: 'a1', floorId: 'f1', status: 'free' },
      { _id: 's2', code: 'A-02', areaId: 'a1', floorId: 'f1', status: 'free' },
      { _id: 's3', code: 'A-03', areaId: 'a1', floorId: 'f1', status: 'booked' },
      { _id: 's4', code: 'A-04', areaId: 'a1', floorId: 'f1', status: 'free' }
    ],
    reservations: [{ _id: 'r1', seatId: 's3', status: 'booked' }]
  })
  const res = await load(mock).main({ action: 'syncSeats', _id: 'a1' })
  assert.equal(res.ok, true)
  // 目标 2 席：A-01/A-02 保留；A-03 有预约保留；A-04 空闲被删除
  assert.equal(res.data.sync.removed, 1)
  assert.equal(res.data.sync.keptDueToReservation, 1)
  assert.ok(mock.data.seats.s3, '有预约的 A-03 应保留')
  assert.ok(!mock.data.seats.s4, '多余的空闲 A-04 应被删除')
})

test('非管理员不能操作楼层与自习室', async () => {
  const mock = setup()
  const result = await mock.runAs('openid-reader', () => load(mock).main({ action: 'list' }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_PERMISSION')
})

test('楼层下有自习室时禁止删除', async () => {
  const mock = setup()
  const res = await load(mock).main({ action: 'removeFloor', _id: 'f1' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'STATUS_INVALID')
})

test('新增自习室时按前缀与数量生成座位', async () => {
  const mock = setup({ areas: [], seats: [] })
  const res = await load(mock).main({
    action: 'saveRoom', name: '自助阅览室', floorId: 'f1', prefix: 'Z', seatCount: 5
  })
  assert.equal(res.ok, true)
  assert.equal(res.data.sync.created, 5)
  assert.equal(Object.keys(mock.data.areas).length, 1)
  assert.equal(Object.values(mock.data.seats).every((s) => s.code.startsWith('Z-')), true)
})

test('重复前缀被拒绝', async () => {
  const mock = setup()
  const res = await load(mock).main({
    action: 'saveRoom', name: '新自习室', floorId: 'f1', prefix: 'A', seatCount: 2
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'RULE_INVALID')
})

test('删除自习室会同时删除其无预约的座位', async () => {
  const mock = setup({
    seats: [{ _id: 's1', code: 'A-01', areaId: 'a1', floorId: 'f1', status: 'free' }]
  })
  const res = await load(mock).main({ action: 'removeRoom', _id: 'a1' })
  assert.equal(res.ok, true)
  assert.equal(res.data.seatsRemoved, 1)
  assert.ok(!mock.data.seats.s1)
  assert.ok(!mock.data.areas.a1)
})

test('旧版未配置前缀且有座位时禁止直接同步，避免误删历史座位', async () => {
  const mock = setup({
    areas: [{ _id: 'a1', name: '旧分区', floorId: 'f1', seatCount: 0, sort: 1 }],
    seats: [{ _id: 's1', code: 'LEGACY-01', areaId: 'a1', floorId: 'f1', status: 'free' }]
  })
  const res = await load(mock).main({ action: 'syncSeats', _id: 'a1' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'STATUS_INVALID')
  assert.ok(mock.data.seats.s1, '历史座位应保留')
})

test('list 返回楼层、自习室及其统计', async () => {
  const mock = setup({
    seats: [
      { _id: 's1', code: 'A-01', areaId: 'a1', floorId: 'f1', status: 'free' },
      { _id: 's2', code: 'A-02', areaId: 'a1', floorId: 'f1', status: 'occupied' }
    ]
  })
  const res = await load(mock).main({ action: 'list' })
  assert.equal(res.ok, true)
  assert.equal(res.data.floors[0].roomCount, 1)
  assert.equal(res.data.floors[0].seatCount, 2)
  assert.equal(res.data.rooms[0].actualCount, 2)
  assert.equal(res.data.rooms[0].floorName, '一层')
})
