import assert from 'node:assert/strict'
import { setImmediate as turn, setTimeout as sleep } from 'node:timers/promises'
import { auditWave } from '../lab/audit.js'
import { offers, size } from '../lab/workload.js'
import { counters } from './lifecycle.js'

export async function control({ db, wave }, scenario, seed, save) {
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
  const result = auditControl(record, plan)
  await save({ ...record, type: 'control' })
  return result
}

export function auditControl(record, plan) {
  const { scenario, seed } = plan
  assert.equal(plan.mode, 'startOnly')
  assert(['rush', 'mixed'].includes(scenario))
  let caught = false
  try {
    auditWave(record, plan)
  } catch (error) {
    if (!(error instanceof assert.AssertionError) || !error.message.includes('Two winners for the same unit')) throw error
    caught = true
  }
  // A deliberately wrong rule still has to work exactly as specified. A
  // refusal needs a winner at that start, even in a wave with overlapping wins.
  const starts = new Map(), boards = new Map()
  for (const { request, status, body, startUs } of record.receipts) {
    if (status !== 200) continue
    const { board, first, units } = request
    const key = board + '/' + first
    assert(!starts.has(key), 'Two winners at the same start')
    starts.set(key, startUs)
    if (!boards.has(board)) boards.set(board, new Map())
    const cells = boards.get(board)
    for (let i = first; i < first + units; i++) {
      if (!cells.has('s' + i)) cells.set('s' + i, new Set())
      cells.get('s' + i).add(body.ticket)
    }
  }
  for (const { request, status, body, endUs } of record.receipts) {
    if (status !== 409) continue
    assert.deepEqual(body, { blocked: request.first })
    assert(starts.get(request.board + '/' + request.first) <= endUs, 'No competing start')
  }
  // The archived projection stores the last observed ticket per unit. For
  // a contested unit that can be either owner, never an unrelated ticket.
  assert.deepEqual(record.documents.map(d => d._id), [...boards.keys()].sort((a, b) => a - b))
  for (const { _id, ...doc } of record.documents) {
    const cells = boards.get(_id)
    assert.equal(Object.keys(doc).length, cells.size)
    for (const [slot, tickets] of cells) assert(tickets.has(doc[slot]), 'Unrelated control ticket')
  }
  const accepted = starts.size
  assert.equal(accepted, scenario === 'rush' ? 1 : 97)
  assert.equal(caught, scenario !== 'rush')
  return { scenario, seed, accepted, caught }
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
  assert(Number.isFinite(elapsed) && elapsed > 0)
  // A dropped request needs 500 earlier requests that haven't finished.
  // Count completions independently of response order across workers.
  const ends = records.filter(r => !r.shed).map(r => r.end).sort((a, b) => a - b)
  let finished = 0
  const expected = new Map(requests.map(({ board }) => [board, { _id: board }]))
  const winners = new Map()
  const latencies = [], delays = [], successful = []
  let shed = 0
  records.forEach((r, i) => {
    const { board, first, units, id } = requests[i]
    assert.deepEqual(r.request, requests[i])
    const due = i * 1000 / rate
    assert(r.start >= due && r.start <= elapsed)
    if (i) assert(r.start >= records[i - 1].start)
    while (ends[finished] < r.start) finished++
    if (r.shed) {
      assert.equal(r.shed, true)
      assert(i - shed - finished >= size, 'Shed while capacity was available')
      assert(!('status' in r) && !('end' in r) && !('body' in r))
      shed++
      return
    }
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
  assert.equal(commands.retries, 0)
  assert(Number.isInteger(commands.writes) && commands.writes > 0 && commands.writes <= latencies.length)
  const delay = p95(delays)
  const receivedPerSecond = latencies.length / Math.max(seconds, elapsed / 1000)
  return {
    rate, mode, trial, seconds, offered: records.length, shed,
    wins: winners.size, conflicts: latencies.length - winners.size, commands,
    p95Ms: p95(latencies), winnerP95Ms: p95(successful), sendDelayP95Ms: delay,
    // Shed offers have no response. Put them after every finite latency.
    offeredP95Ms: latencies[Math.ceil(records.length * 0.95) - 1] ?? null,
    receivedPerSecond, clean: shed === 0 && delay < 10 && receivedPerSecond >= 0.95 * rate,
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
    if (i % 32 === 0 && clock() > due) await turn()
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
