// 真实 CloudBase 集成测试。仅在独立空测试环境运行，默认 CI 不执行。
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { AsyncLocalStorage } = require('node:async_hooks')

const env = process.env.CLOUDBASE_ENV_ID
const secretId = process.env.CLOUDBASE_SECRET_ID
const secretKey = process.env.CLOUDBASE_SECRET_KEY
if (!env || !secretId || !secretKey || process.env.I_UNDERSTAND_TEST_ENV !== '1') {
  throw new Error('需要设置 CLOUDBASE_ENV_ID、CLOUDBASE_SECRET_ID、CLOUDBASE_SECRET_KEY 和 I_UNDERSTAND_TEST_ENV=1；仅限独立空测试环境')
}

const sdk = require('wx-server-sdk')
sdk.init({ env, secretId, secretKey, timeout: 30000 })
const realDb = sdk.database()
const { loadFunction } = require('../helpers/mock-cloud')
const root = path.resolve(__dirname, '../..')
const runId = 'it_' + Date.now() + '_' + Math.random().toString(16).slice(2)
const openidStorage = new AsyncLocalStorage()
let failNextReservationAdd = false

const instrumentedDb = Object.create(realDb)
instrumentedDb.startTransaction = async function () {
  const tx = await realDb.startTransaction()
  const collection = tx.collection.bind(tx)
  tx.collection = (name) => {
    const ref = collection(name)
    if (name === 'reservations' && failNextReservationAdd) {
      failNextReservationAdd = false
      return Object.assign({}, ref, {
        async add() { throw new Error('injected reservation add failure') }
      })
    }
    return ref
  }
  return tx
}
const cloud = {
  DYNAMIC_CURRENT_ENV: env,
  init() {},
  database() { return instrumentedDb },
  getWXContext() { return { OPENID: openidStorage.getStore() } }
}
const create = loadFunction(path.join(root, 'cloudfunctions/reservation-create/index.js'), { cloud })
const cancel = loadFunction(path.join(root, 'cloudfunctions/reservation-cancel/index.js'), { cloud })
const checkIn = loadFunction(path.join(root, 'cloudfunctions/check-in/index.js'), { cloud })

const collections = ['users', 'seats', 'rules', 'reservations', 'seatSlotLocks', 'dailyBookingCounters', 'operationLogs', 'violations']
const userA = runId + '_a', userB = runId + '_b'
const seatA = runId + '_s1', seatB = runId + '_s2'
const pad = (n) => String(n).padStart(2, '0')
function beijingDate(ts) {
  const d = new Date(ts + 8 * 3600000)
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
}
function futureSlot(offset) {
  const now = Date.now()
  const start = Math.ceil((now + 2 * 3600000) / 1800000) * 30 + offset * 30
  const day = new Date(start * 60000 + 8 * 3600000)
  return {
    date: beijingDate(start * 60000),
    startMinutes: day.getUTCHours() * 60 + day.getUTCMinutes(),
    endMinutes: day.getUTCHours() * 60 + day.getUTCMinutes() + 60
  }
}
function booking(seatId, slot, requestId) {
  return Object.assign({ seatId, requestId }, slot)
}
async function count(name, where) {
  const res = await realDb.collection(name).where(where).count()
  return res.total
}
function as(openid, fn) { return openidStorage.run(openid, fn) }

test.before(async () => {
  for (const name of collections) {
    await realDb.createCollection(name)
    const total = await count(name, {})
    assert.equal(total, 0, name + ' 必须为空，禁止对非空环境运行集成测试')
  }
  for (const openid of [userA, userB]) {
    await realDb.collection('users').add({ data: {
      _id: openid, openid, role: 'reader', blacklisted: false, totalBookings: 0, testRun: runId
    } })
  }
  for (const seatId of [seatA, seatB]) {
    await realDb.collection('seats').add({ data: {
      _id: seatId, code: seatId, areaId: runId, status: 'free', currentReservationId: '', testRun: runId
    } })
  }
  await realDb.collection('rules').add({ data: {
    _id: runId + '_rules', key: 'default', maxAdvanceDays: 2, slotMinutes: 30,
    maxDurationMinutes: 240, dailyMaxBookings: 10, openMinutes: 0, closeMinutes: 1440,
    checkInGraceMinutes: 15, tempLeaveMinutes: 50, noShowLimit: 3, blacklistDays: 7, testRun: runId
  } })
})

test.after(async () => {
  for (const name of collections) {
    await realDb.collection(name).where({ testRun: runId }).remove()
  }
})

test('真实事务：两个用户并发预约同一座位时段只允许一个成功', async () => {
  const slot = futureSlot(0)
  const results = await Promise.all([
    as(userA, () => create.main(booking(seatA, slot, runId + '_same_a'))),
    as(userB, () => create.main(booking(seatA, slot, runId + '_same_b')))
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(await count('reservations', { testRun: runId, seatId: seatA, status: 'booked' }), 1)
  const locks = await realDb.collection('seatSlotLocks').where({ testRun: runId, seatId: seatA, date: slot.date }).get()
  assert.equal(locks.data.length, 2)
  assert.equal(new Set(locks.data.map((lock) => lock.reservationId)).size, 1)
})

test('真实事务：两个用户并发预约不同座位均可成功', async () => {
  const slot = futureSlot(2)
  const results = await Promise.all([
    as(userA, () => create.main(booking(seatA, slot, runId + '_diff_a'))),
    as(userB, () => create.main(booking(seatB, slot, runId + '_diff_b')))
  ])
  assert.equal(results.every((r) => r.ok), true)
})

test('真实事务：相同 requestId 重复提交只产生一笔预约', async () => {
  const slot = futureSlot(4)
  const event = booking(seatA, slot, runId + '_idempotent')
  const first = await as(userA, () => create.main(event))
  const second = await as(userA, () => create.main(event))
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(second.data.idempotent, true)
  assert.equal(second.data.reservationId, first.data.reservationId)
  assert.equal(await count('reservations', { testRun: runId, requestId: event.requestId }), 1)
})

test('真实事务：锁写入后预约失败不得遗留锁或计数', async () => {
  const slot = futureSlot(6)
  const before = await realDb.collection('dailyBookingCounters').where({ testRun: runId, openid: userA }).get()
  const beforeCount = before.data.reduce((sum, item) => sum + item.count, 0)
  failNextReservationAdd = true
  const result = await as(userA, () => create.main(booking(seatA, slot, runId + '_rollback')))
  assert.equal(result.ok, false)
  assert.equal(await count('reservations', { testRun: runId, requestId: runId + '_rollback' }), 0)
  assert.equal(await count('seatSlotLocks', { testRun: runId, seatId: seatA, date: slot.date, minute: slot.startMinutes }), 0)
  const after = await realDb.collection('dailyBookingCounters').where({ testRun: runId, openid: userA }).get()
  assert.equal(after.data.reduce((sum, item) => sum + item.count, 0), beforeCount)
})

test('真实事务：预约与取消竞争后不存在两个有效重叠预约', async () => {
  const slot = futureSlot(8)
  const first = await as(userA, () => create.main(booking(seatA, slot, runId + '_race_old')))
  assert.equal(first.ok, true)
  const [cancelResult, createResult] = await Promise.all([
    as(userA, () => cancel.main({ reservationId: first.data.reservationId })),
    as(userB, () => create.main(booking(seatA, slot, runId + '_race_new')))
  ])
  assert.equal(cancelResult.ok, true)
  const oldReservation = await realDb.collection('reservations').doc(first.data.reservationId).get()
  assert.equal(oldReservation.data.status, 'cancelled')
  const active = await realDb.collection('reservations').where({
    testRun: runId, seatId: seatA, status: 'booked', date: slot.date
  }).get()
  assert.ok(active.data.length <= 1)
  if (createResult.ok) {
    assert.equal(active.data.length, 1)
    assert.equal(active.data[0]._id, createResult.data.reservationId)
  }
})

test('真实事务：签到不能覆盖维修中的座位', async () => {
  const slot = futureSlot(10)
  const created = await as(userA, () => create.main(booking(seatA, slot, runId + '_maintenance')))
  assert.equal(created.ok, true)
  await realDb.collection('seats').doc(seatA).update({ data: { status: 'maintenance', currentReservationId: '' } })
  const result = await as(userA, () => checkIn.main({ reservationId: created.data.reservationId }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'SEAT_UNAVAILABLE')
  const reservation = await realDb.collection('reservations').doc(created.data.reservationId).get()
  assert.equal(reservation.data.status, 'booked')
})
