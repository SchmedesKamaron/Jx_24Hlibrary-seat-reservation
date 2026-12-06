const Module = require('module')
const { AsyncLocalStorage } = require('node:async_hooks')

function clone(value) {
  if (value === undefined || value === null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

function matches(doc, where) {
  return Object.keys(where || {}).every((key) => {
    const expected = where[key]
    const actual = doc[key]
    if (Array.isArray(expected)) return expected.every((condition) => matches(doc, { [key]: condition }))
    if (expected && expected.__op) {
      switch (expected.__op) {
        case 'in': return expected.value.includes(actual)
        case 'nin': return !expected.value.includes(actual)
        case 'gt': return actual > expected.value
        case 'gte': return actual >= expected.value
        case 'lt': return actual < expected.value
        case 'lte': return actual <= expected.value
        default: return false
      }
    }
    return actual === expected
  })
}

function applyPatch(doc, patch) {
  Object.keys(patch || {}).forEach((key) => {
    const value = patch[key]
    if (value && value.__op === 'inc') doc[key] = Number(doc[key] || 0) + value.value
    else doc[key] = clone(value)
  })
}

function createMockDb(initial) {
  const data = {}
  Object.keys(initial || {}).forEach((name) => {
    data[name] = {}
    ;(initial[name] || []).forEach((doc) => { data[name][doc._id] = clone(doc) })
  })
  let autoId = 1
  let transactionQueue = Promise.resolve()
  const stats = { updates: 0, sets: 0, removes: 0 }

  const command = {
    in: (value) => ({ __op: 'in', value }),
    nin: (value) => ({ __op: 'nin', value }),
    gt: (value) => ({ __op: 'gt', value }),
    gte: (value) => ({ __op: 'gte', value }),
    lt: (value) => ({ __op: 'lt', value }),
    lte: (value) => ({ __op: 'lte', value }),
    inc: (value) => ({ __op: 'inc', value })
  }

  function query(name) {
    let condition = {}
    let order = null
    let skipCount = 0
    let limitCount = 100
    const api = {
      where(value) {
        Object.keys(value || {}).forEach((key) => {
          condition[key] = Object.prototype.hasOwnProperty.call(condition, key)
            ? [].concat(condition[key], value[key])
            : value[key]
        })
        return api
      },
      orderBy(field, direction) { order = { field, direction: direction || 'asc' }; return api },
      skip(value) { skipCount = Number(value) || 0; return api },
      limit(value) { limitCount = Number(value) || 100; return api },
      async get() {
        let list = Object.values(data[name] || {}).filter((doc) => matches(doc, condition))
        if (order) {
          const direction = order.direction === 'desc' ? -1 : 1
          list.sort((a, b) => {
            if (a[order.field] === b[order.field]) return String(a._id).localeCompare(String(b._id)) * direction
            return (a[order.field] > b[order.field] ? 1 : -1) * direction
          })
        }
        list = list.slice(skipCount, skipCount + limitCount)
        return { data: clone(list) }
      },
      async count() { return { total: Object.values(data[name] || {}).filter((doc) => matches(doc, condition)).length } },
      async update({ data: patch }) {
        const list = Object.values(data[name] || {}).filter((doc) => matches(doc, condition))
        list.forEach((doc) => applyPatch(doc, patch))
        stats.updates += list.length
        return { stats: { updated: list.length } }
      }
    }
    return api
  }

  function docRef(name, id) {
    return {
      async get() {
        const doc = data[name] && data[name][id]
        if (!doc) throw new Error('document not found')
        return { data: clone(doc) }
      },
      async set({ data: value }) {
        // CloudBase set() 是创建或覆盖语义；唯一性必须由 add() 自定义 _id 保证。
        if (!data[name]) data[name] = {}
        data[name][id] = Object.assign({ _id: id }, clone(value))
        stats.sets++
        return { _id: id }
      },
      async update({ data: patch }) {
        if (mockState.failCollection === name) {
          mockState.failCollection = ''
          throw new Error('injected update failure')
        }
        if (!data[name] || !data[name][id]) throw new Error('document not found')
        applyPatch(data[name][id], patch)
        stats.updates++
        return { stats: { updated: 1 } }
      },
      async remove() {
        if (data[name] && data[name][id]) delete data[name][id]
        stats.removes++
        return { stats: { removed: 1 } }
      }
    }
  }

  function addDocument(name, value) {
    if (!data[name]) data[name] = {}
    const id = value && value._id ? String(value._id) : 'auto_' + String(autoId++)
    if (data[name][id]) throw new Error('duplicate document id')
    data[name][id] = Object.assign({ _id: id }, clone(value))
    return { _id: id }
  }

  const mockState = { failCollection: '', openid: 'openid-user' }
  const openidStorage = new AsyncLocalStorage()
  const db = {
    command,
    collection(name) {
      return Object.assign(query(name), {
        doc(id) { return docRef(name, id) },
        async add({ data: value }) { return addDocument(name, value) }
      })
    },
    async startTransaction() {
      const previous = transactionQueue
      let release
      transactionQueue = new Promise((resolve) => { release = resolve })
      await previous
      const snapshot = clone(data)
      let done = false
      const tx = {
        collection(name) {
          return Object.assign(query(name), {
            doc(id) { return docRef(name, id) },
            async add({ data: value }) { return addDocument(name, value) }
          })
        },
        async commit() { done = true; release() },
        async rollback() {
          if (done) return
          Object.keys(data).forEach((key) => { delete data[key] })
          Object.keys(snapshot).forEach((key) => { data[key] = snapshot[key] })
          done = true
          release()
        }
      }
      return tx
    },
    async createCollection(name) { if (!data[name]) data[name] = {} }
  }

  const cloud = {
    DYNAMIC_CURRENT_ENV: 'DYNAMIC_CURRENT_ENV',
    init() {},
    database() { return db },
    getWXContext() { return { OPENID: openidStorage.getStore() || mockState.openid } }
  }
  return {
    db, cloud, data, stats, mockState,
    runAs(openid, fn) { return openidStorage.run(openid, fn) }
  }
}

function loadFunction(relativePath, mock) {
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return mock.cloud
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    const filename = require.resolve(relativePath)
    delete require.cache[filename]
    return require(filename)
  } finally {
    Module._load = originalLoad
  }
}

module.exports = { createMockDb, loadFunction, clone }
