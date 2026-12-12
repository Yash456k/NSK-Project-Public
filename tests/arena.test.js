import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyBatch, blank, commit, ttl } from '../arena/leases.js'
import { auditBoard } from '../arena/lifecycle.js'
import { auditTraffic, traffic } from '../arena/load.js'

const hold = (id, first = 0) => ({ board: 0, id, first, kind: 'hold', units: 2 })
const update = (kind, id, ref) => ({ board: 0, kind, id, ref })
const tick = (id, time) => ({ board: 0, kind: 'tick', id, time })

test('batch boundaries preserve cancellation, expiry, replacement and duplicate receipts', () => {
  const doc = blank(0)
  const ops = [
    hold(0), hold(1), update('cancel', 2, 0), hold(3),
    tick(4, ttl), update('confirm', 5, 3), hold(6), update('expire', 7, 3),
    update('confirm', 8, 6), update('expire', 9, 6), update('cancel', 10, 6),
  ]
  const receipts = applyBatch(doc, ops)
  assert.deepEqual(receipts.map((r) => r.outcome), [
    'held', 'conflict', 'cancelled', 'held', 'advanced', 'late', 'held',
    'stale', 'confirmed', 'protected', 'protected',
  ])
  assert.deepEqual(applyBatch(doc, ops), receipts)
  assert.equal(doc.revision, 1)
  assert.equal(doc.holds.length, 1)
  assert.equal(doc.holds[0].ref, 6)
  assert.equal(doc.holds[0].paid, true)
  assert.equal(applyBatch(doc, [hold(6, 8)])[0].outcome, 'key_reused')
  assert.equal(doc.revision, 1)
})

test('a stale version recomputes from the winning board, without erasing its owner', async () => {
  const winner = blank(0)
  applyBatch(winner, [hold(0)])
  const counters = { retries: 0 }
  const storage = {
    findOne: async () => counters.retries ? structuredClone(winner) : blank(0),
    replaceOne: async ({ revision }) => ({ matchedCount: Number(revision === winner.revision) }),
  }
  const [result] = await commit(storage, [hold(1, 1)], counters)
  assert.equal(counters.retries, 1)
  assert.equal(result.outcome, 'conflict')
  assert.equal(result.revision, 2)
})

test('the same three ranges can fit one or two winners depending on arrival order', () => {
  const count = (ops) => applyBatch(blank(0), ops).filter((r) => r.outcome === 'held').length
  assert.equal(count([hold(1, 1), hold(2), hold(3, 2)]), 1)
  assert.equal(count([hold(2), hold(3, 2), hold(1, 1)]), 2)
})

test('lifecycle audit detects forged time, a repeated mutation, and a lost unit', () => {
  const doc = blank(0)
  const ops = [hold(1), tick(2, 180000), update('confirm', 3, 1)]
  const receipts = applyBatch(doc, ops)
  const calls = ops.map((op, i) => ({ op, body: receipts[i], start: i, end: 4 }))
  auditBoard(doc, calls)
  const mutate = (change) => {
    const data = structuredClone({ doc, calls })
    change(data)
    assert.throws(() => auditBoard(data.doc, data.calls), assert.AssertionError)
  }
  mutate(({ doc }) => { doc.log[2].receipt.outcome = 'confirmed' })
  mutate(({ doc }) => { doc.holds[0].end-- })
  mutate(({ doc }) => { doc.log.push(doc.log[0]) })
  mutate(({ calls }) => { calls[2].body = calls[1].body })
  mutate(({ calls }) => { calls[0].start = 3; calls[1].end = 2 })
})

test('replays still work at the receipt limit and fresh operations fail closed', () => {
  const doc = blank(0)
  for (let i = 0; i < 256; i++) applyBatch(doc, [tick(i, i)])
  assert.equal(applyBatch(doc, [tick(0, 0)])[0].revision, 1)
  assert.throws(() => applyBatch(doc, [tick(256, 256)]), /budget/)
})

test('paced audit rejects lost reservations, false conflicts and hidden drops', () => {
  const [request] = traffic(1, 1, 42)
  const ticket = [request.id, request.first, request.units].join('/')
  const doc = { _id: request.board }
  for (let i = 0; i < request.units; i++) doc['s' + (request.first + i)] = ticket
  const record = {
    rate: 1, seconds: 1, seed: 42, mode: 'direct', elapsed: 3,
    commands: { reads: 0, writes: 1, retries: 0 },
    records: [{ request, status: 200, body: { ticket }, start: 0, end: 3 }],
    docs: [doc],
  }
  assert.equal(auditTraffic(record).wins, 1)
  assert.throws(() => auditTraffic({ ...record, docs: [] }), assert.AssertionError)
  record.records[0].shed = true
  assert.throws(() => auditTraffic(record), assert.AssertionError)
  record.records[0] = { request, start: 0, shed: true }
  assert.throws(() => auditTraffic(record), /capacity was available/)
  record.records[0] = { request, status: 409, body: { blocked: request.first }, start: 0, end: 3 }
  assert.throws(() => auditTraffic(record), /Unjustified conflict/)
})
