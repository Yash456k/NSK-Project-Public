import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyBatch, blank, commit, ttl } from '../arena/leases.js'
import { auditBoard, auditCrash } from '../arena/lifecycle.js'
import { auditControl, auditTraffic, traffic } from '../arena/load.js'
import { offers, workers } from '../lab/workload.js'

const hold = (id, first = 0) => ({ board: 0, id, first, kind: 'hold', units: 2 })
const update = (kind, id, ref) => ({ board: 0, kind, id, ref })
const tick = (id, time) => ({ board: 0, kind: 'tick', id, time })

test('a valid replay receipt cannot hide a request sent before the replacement was booked', () => {
  const doc = blank(5000)
  const onBoard = op => ({ ...op, board: doc._id })
  const attempts = Array.from({ length: 64 }, (_, id) => onBoard(hold(id)))
  const original = applyBatch(doc, attempts)
  const before = structuredClone(doc)
  const calls = attempts.map(op => ({ op, lost: true, start: 0, end: 1 }))
  const send = (op, start) => calls.push({ op, start, end: start + 1, body: applyBatch(doc, [op])[0] })
  send(onBoard(tick(64, 180000)), 2)
  send(onBoard(hold(65)), 4)
  attempts.forEach((op, i) => calls.push({ op, body: original[i], start: 6, end: 7 }))
  for (let id = 66; id < 82; id++) send(onBoard(hold(id, 1)), 6)
  const record = { doc, before, calls, signal: 'SIGKILL' }
  assert.equal(auditCrash(record).recovered, 64)
  for (const [index, time, error] of [
    [64, 0.9, /all lost replies/], [65, 2.9, /clock advance/],
    [66, 0, /preceded rebooking/], [129, 4.9, /preceded rebooking/], [145, 4.9, /preceded rebooking/],
  ]) {
    const forged = structuredClone(record)
    forged.calls[index].start = time
    assert.throws(() => auditCrash(forged), error)
  }
})

function startOnly(scenario) {
  const plan = { mode: 'startOnly', seed: 456, scenario, trial: 0, wave: 0 }
  const starts = new Set(), boards = new Map()
  const receipts = offers(scenario, plan.seed).map((request, i) => {
    const { board, first, units, id } = request
    const call = { request, worker: i % workers, startUs: 1, endUs: 2 }
    const key = board + '/' + first
    if (starts.has(key)) return { ...call, status: 409, body: { blocked: first } }
    starts.add(key)
    const ticket = [id, first, units].join('/')
    if (!boards.has(board)) boards.set(board, { _id: board })
    for (let j = first; j < first + units; j++) boards.get(board)['s' + j] = ticket
    return { ...call, status: 200, body: { ticket } }
  })
  const documents = [...boards.values()].sort((a,b) => a._id - b._id)
  return { plan, receipts, documents, commands: [167, 167, 166], elapsedUs: 3 }
}

test('the start-only control accepts a single start and detects staggered overlaps', () => {
  for (const scenario of ['rush', 'mixed']) {
    const record = startOnly(scenario)
    assert.deepEqual(auditControl(record, record.plan), {
      scenario, seed: 456, accepted: scenario === 'rush' ? 1 : 97, caught: scenario === 'mixed',
    })
  }
})

test('a planted overlap cannot hide corrupt later responses or missing control data', () => {
  const record = startOnly('mixed')
  const corrupt = (change, error = assert.AssertionError) => {
    const copy = structuredClone(record)
    change(copy)
    assert.throws(() => auditControl(copy, record.plan), error)
  }
  corrupt(r => { r.receipts.at(-1).endUs = 0 }, /Invalid client clock/)
  corrupt(r => { r.receipts.at(-1).request.id++ }, /seed/)
  corrupt(r => { r.receipts.at(-1).body.blocked++ })
  corrupt(r => { r.receipts.findLast(x => x.status === 200).body.ticket = 'fake' }, /another request/)
  corrupt(r => { r.commands[2]-- }, /Missing direct write/)
  corrupt(r => { r.documents[0].s12 = 'fake' }, /Unrelated control ticket/)
  corrupt(r => { r.documents.pop() })
})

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
