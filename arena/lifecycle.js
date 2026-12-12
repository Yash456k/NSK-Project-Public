import assert from 'node:assert/strict'
import { batchSize } from '../lab/workload.js'
import { blank, ttl } from './leases.js'

// Independent unit-by-unit model. The worker stores intervals instead.
// Check the recorded commit order against observed invocation/response
// intervals, then reconstruct every decision and the complete final board.
export function auditBoard(doc, calls) {
  const cells = Array(24).fill(null)
  const history = new Map()
  let time = 0, revision = 0, index = 0, latestStart = 0
  const seen = new Map()
  for (const call of calls) {
    assert(Number.isFinite(call.start) && Number.isFinite(call.end) && call.start <= call.end)
    if (!seen.has(call.op.id)) seen.set(call.op.id, call)
  }
  assert.equal(doc.log.length, seen.size)
  for (const { op, receipt } of doc.log) {
    assert.equal(op.board, doc._id)
    const first = seen.get(op.id)
    assert.deepEqual(first?.op, op, 'Unknown operation or altered payload')
    latestStart = Math.max(latestStart, first.start)
    assert(first.end >= latestStart, 'Order contradicts a completed request')
    assert(!history.has(op.id), 'Operation applied twice')
    if (receipt.revision !== revision) {
      revision++
      index = 0
    }
    assert.equal(receipt.revision, revision)
    assert.equal(receipt.index, index++)
    let result
    if (op.kind === 'tick') {
      result = op.time < time ? 'stale' : 'advanced'
      time = Math.max(time, op.time)
    } else if (op.kind === 'hold') {
      for (let i = 0; i < cells.length; i++) {
        const owner = cells[i]
        if (owner && !owner.paid && owner.until <= time) cells[i] = null
      }
      const end = op.first + op.units
      result = cells.slice(op.first, end).some(Boolean) ? 'conflict' : 'held'
      if (result === 'held') {
        cells.fill({ ref: op.id, first: op.first, end, paid: false, until: time + 180000 }, op.first, end)
      }
    } else {
      const owner = cells.find((cell) => cell?.ref === op.ref)
      if (!owner) result = 'stale'
      else if (owner.paid) result = op.kind === 'confirm' ? 'already_paid' : 'protected'
      else if (op.kind === 'confirm') {
        result = time < owner.until ? 'confirmed' : 'late'
        if (result === 'confirmed') owner.paid = true
      } else if (op.kind === 'expire' && time < owner.until) result = 'early'
      else {
        result = op.kind === 'cancel' ? 'cancelled' : 'expired'
        cells.fill(null, owner.first, owner.end)
      }
    }
    assert.equal(receipt.outcome, result, 'Unexpected transition')
    history.set(op.id, receipt)
  }
  for (const call of calls) {
    assert.deepEqual(call.op, seen.get(call.op.id).op)
    if (!call.lost) assert.deepEqual(call.body, history.get(call.op.id), 'Wrong receipt or retry')
  }
  assert.equal(doc.revision, revision)
  assert.equal(doc.time, time)
  assert.deepEqual([...doc.holds].sort((a, b) => a.first - b.first), [...new Set(cells.filter(Boolean))])
}

export function operations(board) {
  const ops = []
  const add = (kind, fields) => ops.push({ board, id: ops.length, kind, ...fields })
  for (let i = 0; i < 12; i++) add('hold', { first: i * 2, units: 2 })
  add('tick', { time: ttl - 1 })
  add('confirm', { ref: 0 })
  add('cancel', { ref: 1 })
  add('expire', { ref: 2 })
  add('confirm', { ref: 0 })
  add('tick', { time: ttl })
  add('confirm', { ref: 2 })
  add('expire', { ref: 3 })
  add('expire', { ref: 0 })
  add('cancel', { ref: 0 })
  add('hold', { first: 2, units: 2 })
  add('confirm', { ref: 1 })
  // Two disjoint ranges can both win, or an overlapping middle range can
  // take the space first. The replay has no fixed winner count.
  for (const first of [8, 10, 9]) add('hold', { first, units: 2 })
  while (ops.length < 100) {
    const i = ops.length
    if (i === 66) add('tick', { time: ttl * 2 })
    else if (i % 5 === 0) add('confirm', { ref: i - 1 })
    else if (i % 7 === 0) add('cancel', { ref: i - 2 })
    else if (i % 11 === 0) add('expire', { ref: i - 4 })
    else add('hold', { first: (board * 7 + i * 13) % 22, units: i % 3 + 1 })
  }
  return ops
}

async function submit(server, op, loseReply = false) {
  const start = performance.now()
  try {
    const result = await server.post('lease', op)
    assert.equal(result.status, 200)
    assert(!loseReply, 'Expected worker death before an acknowledgement')
    return { op, start, end: performance.now(), body: result.body }
  } catch (error) {
    if (!loseReply || error.code !== 'ECONNRESET') throw error
    return { op, start, end: performance.now(), lost: true }
  }
}

export async function counters(servers) {
  const all = await Promise.all(servers.map((server) => server.control('reset')))
  return Object.fromEntries(['writes', 'reads', 'retries'].map((key) =>
    [key, all.reduce((n, worker) => n + worker[key], 0)]))
}

export async function lifecycle({ db, servers }, boards, save) {
  const collection = db.collection('leases')
  const counts = {}
  await counters(servers)
  for (let base = 0; base < boards; base += 8) {
    const ids = Array.from({ length: Math.min(boards - base, 8) }, (_, i) => base + i)
    await collection.insertMany(ids.map(blank))
    await Promise.all(ids.map(async (board) => {
      const ops = operations(board)
      const calls = []
      // Real HTTP ordering barriers around both sides of the TTL boundary.
      for (const end of [12, 13, 17, 18, 22, 23, 24, 27, 47, 66, 67, 82, 100]) {
        calls.push(...await Promise.all(ops.slice(calls.length, end).map((op) =>
          submit(servers[(op.id + board) % servers.length], op))))
      }
      const doc = await collection.findOne({ _id: board })
      auditBoard(doc, calls)
      assert.equal(calls[15].body.outcome, 'early')
      assert.equal(calls[18].body.outcome, 'late')
      assert.equal(calls[20].body.outcome, 'protected')
      assert.equal(calls[22].body.outcome, 'held')
      assert.equal(calls[23].body.outcome, 'stale')
      for (const { body } of calls) counts[body.outcome] = (counts[body.outcome] ?? 0) + 1
      await save({ type: 'lifecycle', doc, calls })
    }))
    await collection.deleteMany({ _id: { $in: ids } })
    if ((base + ids.length) % 200 === 0) console.log((base + ids.length) * 100, 'lease operations verified')
  }
  return { boards, operations: boards * 100, counts, commands: await counters(servers) }
}

export async function recover({ db, servers, restart }, save) {
  const collection = db.collection('leases')
  const board = 5000
  await collection.insertOne(blank(board))
  const ops = operations(board).slice(0, batchSize)
  // Use one opening epoch, even if the operating system reorders the sockets.
  // Reserve the first four units for a guaranteed expiry + rebooking below.
  const recoveryOps = ops.map(({ id }) => {
    if (id < 2) return { board, id, kind: 'hold', first: id * 2, units: 2 }
    if (id % 4 === 3) return { board, id, kind: 'confirm', ref: id - 1 }
    if (id % 4 === 0) return { board, id, kind: 'cancel', ref: id - 2 }
    return { board, id, kind: 'hold', first: 4 + id % 19, units: 2 }
  })
  const victim = servers[0]
  await victim.arm()
  const lost = await Promise.all(recoveryOps.map((op) => submit(victim, op, true)))
  assert.equal((await victim.exit)[1], 'SIGKILL')
  const before = await collection.findOne({ _id: board })
  auditBoard(before, lost)
  assert.equal(before.log.length, batchSize)
  assert.equal(before.revision, 1)
  await restart(0)
  const tick = await submit(servers[1], { board, id: 64, kind: 'tick', time: ttl })
  const next = await submit(servers[2], { board, id: 65, kind: 'hold', first: 0, units: 2 })
  assert.equal(next.body.outcome, 'held')
  const rivals = Array.from({ length: 16 }, (_, i) => ({
    board, id: 66 + i, kind: 'hold', first: 1, units: 2,
  }))
  const retries = await Promise.all([...recoveryOps, ...rivals].map((op, i) =>
    submit(servers[(i + 1) % servers.length], op)))
  const after = await collection.findOne({ _id: board })
  const calls = [...lost, tick, next, ...retries]
  const record = { type: 'crash', before, doc: after, calls, signal: 'SIGKILL' }
  const summary = auditCrash(record)
  await save(record)
  return summary
}

export function auditCrash(record) {
  const { calls, doc } = record
  assert.equal(record.signal, 'SIGKILL')
  assert.equal(calls.length, 64 + 2 + 64 + 16)
  assert.equal(record.before.revision, 1)
  assert.equal(record.before.log.length, 64)
  assert(calls.slice(0, 64).every((call) => call.lost && !call.body))
  assert(calls.slice(64).every((call) => !call.lost && call.body))
  const lost = calls.slice(0, 64)
  const [tick, rebook] = calls.slice(64, 66)
  const retries = calls.slice(66, 130)
  const rivals = calls.slice(130)
  // Replays share IDs with the first attempts. Check their own timestamps
  // separately from the commit-order model, which uses the first invocation.
  assert(lost.every(r => r.end <= tick.start), 'Clock advanced before all lost replies')
  assert(tick.end <= rebook.start, 'Rebooking preceded the clock advance')
  assert(calls.slice(66).every(r => r.start >= rebook.end), 'Retry or rival preceded rebooking')
  assert.deepEqual(lost.map(r => r.op), retries.map(r => r.op))
  assert.equal(doc._id, 5000)
  assert.deepEqual(tick.op, { board: 5000, kind: 'tick', id: 64, time: 180000 })
  assert.deepEqual(rebook.op, { board: 5000, kind: 'hold', id: 65, first: 0, units: 2 })
  assert(record.before.holds.some(h => h.ref === 0 && h.first === 0 && h.end === 2 && !h.paid && h.until === 180000))
  for (const [i, rival] of rivals.entries()) {
    assert.deepEqual(rival.op, { board: 5000, kind: 'hold', id: 66 + i, first: 1, units: 2 })
  }
  auditBoard(record.before, lost)
  auditBoard(doc, calls)
  assert.deepEqual(doc.log.slice(0, 64), record.before.log)
  assert.equal(rebook.body.outcome, 'held')
  assert(doc.holds.some((h) => h.ref === 65 && h.first === 0 && h.end === 2))
  assert(rivals.every((r) => r.body.outcome === 'conflict'))
  return { lost: lost.length, recovered: retries.length, rivals: rivals.length,
    outcomes: record.before.log.map(e => e.receipt.outcome) }
}
