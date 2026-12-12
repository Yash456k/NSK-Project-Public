import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { auditWave } from '../lab/audit.js'
import { offers, size } from '../lab/workload.js'
import { counters } from './lifecycle.js'

export async function control({ db, wave }, scenario, seed) {
  const starts = db.collection('starts')
  await starts.deleteMany({})
  const plan = { scenario, mode: 'startOnly', seed, trial: 0, wave: 0 }
  const record = await wave(plan)
  const stored = await starts.find().toArray()
  for (const { board, first, units, ticket } of stored) {
    const doc = record.documents.find((item) => item._id === board)
    for (let i = first; i < first + units; i++) doc['s' + i] = ticket
  }
  assert.equal(record.receipts.filter((r) => r.status === 200).length, stored.length)
  if (scenario === 'rush') auditWave(record, plan)
  else assert.throws(() => auditWave(record, plan), /Two winners for the same unit/)
  return { scenario, seed, accepted: stored.length, caught: scenario !== 'rush' }
}

// Keep sending at the offered rate regardless of previous replies. New boards
// every 500 offers keep the workload from degenerating into a sold-out cache.
export function traffic(rate, seconds, seed) {
  const schedule = []
  for (let i = 0; i < rate * seconds; i += size) {
    const requests = offers('mixed', seed + i / size)
    for (const request of requests) {
      if (schedule.length >= rate * seconds) break
      schedule.push({
        ...request, board: request.board + 7 * (i / size),
        id: request.id + i,
      })
    }
  }
  return schedule
}

const p95 = (values) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]

export function auditTraffic({ rate, seconds, seed, records, docs, elapsed, mode, commands, trial }) {
  const requests = traffic(rate, seconds, seed)
  assert.equal(records.length, requests.length)
  const expected = new Map(requests.map(({ board }) => [board, { _id: board }]))
  const winners = new Map()
  const latencies = [], delays = [], successful = []
  let shed = 0
  records.forEach((r, i) => {
    const { board, first, units, id } = requests[i]
    assert.deepEqual(r.request, requests[i])
    const due = i * 1000 / rate
    assert(r.start >= due && r.start <= elapsed)
    if (r.shed) { shed++; return }
    assert([200, 409].includes(r.status))
    assert(r.end >= r.start && r.end <= elapsed)
    delays.push(r.start - due)
    latencies.push(r.end - due)
    if (r.status !== 200) return
    assert.equal(r.body.ticket, [id, first, units].join('/'))
    winners.set(r.body.ticket, r.start)
    successful.push(r.end - due)
    const doc = expected.get(board)
    for (let slot = first; slot < first + units; slot++) {
      assert(!doc['s' + slot], 'Overlapping owners')
      doc['s' + slot] = r.body.ticket
    }
  })
  for (const r of records) {
    if (r.status !== 409) continue
    const { board, first, units } = r.request
    const unit = r.body.blocked
    assert(Number.isInteger(unit) && unit >= first && unit < first + units)
    assert(winners.get(expected.get(board)['s' + unit]) <= r.end, 'Unjustified conflict')
  }
  assert.deepEqual(docs, [...expected.values()].sort((a, b) => a._id - b._id))
  assert.equal(latencies.length + shed, records.length)
  assert(winners.size > 0)
  if (['direct', 'filtered'].includes(mode)) assert.equal(commands.writes, latencies.length)
  assert.equal(commands.reads, mode === 'filtered' ? latencies.length - winners.size : 0)
  return {
    rate, mode, trial, seconds, offered: records.length, shed,
    wins: winners.size, conflicts: latencies.length - winners.size, commands,
    p95Ms: p95(latencies), winnerP95Ms: p95(successful), sendDelayP95Ms: p95(delays),
    elapsedMs: elapsed,
  }
}

export async function paced({ servers, db }, plan) {
  const { mode, rate, seconds, seed } = plan
  const requests = traffic(rate, seconds, seed)
  const collection = db.collection('boards')
  await collection.deleteMany({})
  await collection.insertMany([...new Set(requests.map((r) => r.board))].map((_id) => ({ _id })))
  await counters(servers)
  const records = [], pending = new Set()
  const origin = performance.now()
  const clock = () => performance.now() - origin
  let fatal
  for (const [i, request] of requests.entries()) {
    const due = i * 1000 / rate
    while (clock() < due) await sleep(Math.max(1, Math.floor(due - clock())))
    if (fatal) throw fatal
    const record = { request, start: clock() }
    records.push(record)
    if (pending.size >= size) {
      record.shed = true
      continue
    }
    const task = servers[i % servers.length].post(mode, request)
      .then((response) => Object.assign(record, response, { end: clock() }))
      .catch((error) => { fatal = error })
      .finally(() => pending.delete(task))
    pending.add(task)
  }
  await Promise.all(pending)
  if (fatal) throw fatal
  const elapsed = clock()
  const commands = await counters(servers)
  const docs = await collection.find().sort({ _id: 1 }).toArray()
  return { ...plan, type: 'traffic', records, docs, elapsed, commands }
}
