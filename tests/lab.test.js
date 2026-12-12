import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { auditRecovery, auditWave } from '../lab/audit.js'
import { batchByBoard, valid } from '../lab/inventory.js'
import { replay } from '../lab/verify.js'
import { scoreboard } from '../lab/visuals.js'
import { batchSize, offers, schedule, size, workers } from '../lab/workload.js'

test('one million calls use paired, counterbalanced waves with distinct seeds', () => {
  const plans = [...schedule('million', 456)]
  assert.equal(plans.length * size, 1_000_000)
  const seeds = new Set()
  for (let i = 0; i < plans.length; i += 2) {
    const { mode: a, ...first } = plans[i]
    const { mode: b, ...second } = plans[i + 1]
    assert.deepEqual(first, second)
    assert.notEqual(a, b)
    assert(!seeds.has(first.seed))
    seeds.add(first.seed)
  }
  assert.equal(plans.filter((p, i) => i % 2 === 0 && p.mode === 'direct').length, plans.length / 4)
})

test('invalid ranges cannot cross the end of one court-day', () => {
  const request = { board: 0, first: 21, units: 3, id: 1 }
  assert(valid(request))
  for (const change of [{ first: 22 }, { units: 0 }, { first: -1 }, { id: {} }, { units: 1.5 }]) {
    assert.equal(valid({ ...request, ...change }), false)
  }
})

test('a failed batch rejects every caller and a fresh attempt reaches storage', async () => {
  const writes = []
  const batch = batchByBoard(async (requests) => {
    writes.push(requests.length)
    if (writes.length === 1) throw new Error('injected storage failure')
    return requests.map(({ id }) => ({ ticket: String(id) }))
  })
  const outcomes = await Promise.allSettled(offers('rush', 1).slice(0, batchSize).map(batch))
  for (const result of outcomes) {
    assert.equal(result.status, 'rejected')
    assert.match(result.reason.message, /storage failure/)
  }
  assert.deepEqual(await batch({ board: 0, id: 42 }), { ticket: '42' })
  assert.deepEqual(writes, [batchSize, 1])
})

const plan = { trial: 0, scenario: 'rush', wave: 0, mode: 'direct', seed: 456 }
function history() {
  const requests = offers(plan.scenario, plan.seed)
  const ticket = requests[0].id + '/12/2'
  return {
    plan, elapsedUs: 101, commands: [167, 167, 166],
    documents: [{ _id: 0, s12: ticket, s13: ticket }],
    receipts: requests.map((request, i) => ({
      request, worker: i % workers, startUs: 0, endUs: 100,
      status: i ? 409 : 200, body: i ? { blocked: 12 } : { ticket },
    })),
  }
}

test('negative controls catch corrupt histories even when the totals look right', () => {
  const good = history()
  assert.equal(auditWave(good, plan).conflicts, 499)
  const corrupt = (change, error) => {
    const broken = structuredClone(good)
    change(broken)
    assert.throws(() => auditWave(broken, plan), error)
  }
  corrupt(({ receipts }) => {
    receipts[1].status = 200
    receipts[1].body = { ticket: receipts[1].request.id + '/12/2' }
  }, /Two winners/)
  corrupt(({ documents }) => { delete documents[0].s13 }, /Database and receipts disagree/)
  corrupt(({ documents }) => { documents[0].s14 = 'unacknowledged' }, /Database and receipts disagree/)
  corrupt(({ receipts }) => { receipts[0].body.ticket = 'forged' }, /Receipt belongs/)
  corrupt(({ receipts }) => { receipts[1].status = 503 }, /Unexpected HTTP/)
  corrupt(({ receipts }) => { receipts.pop() }, /Unresolved/)
  corrupt(({ receipts }) => {
    receipts[0].status = 409
    receipts[0].body = { blocked: 12 }
  }, /Refusal on a free unit/)
  corrupt(({ receipts }) => {
    receipts[0].startUs = 99
    receipts[1].endUs = 5
  }, /preceded/)
})

test('recovery cannot pass on a successful retry that recreated a lost reservation', () => {
  const drill = {
    mode: 'direct', signal: 'SIGKILL', lost: 'ECONNRESET',
    beforeRetry: [], afterRetry: [{ _id: 0, s5: '1/5/2', s6: '1/5/2' }],
    retry: { status: 200, body: { ticket: '1/5/2' } }, rival: { status: 409, body: { blocked: 6 } },
  }
  assert.throws(() => auditRecovery(drill, 'direct'), assert.AssertionError)
})

test('the published graphic matches the reference trial counts and timings', async () => {
  const load = (name) => readFile(new URL('../docs/lab/' + name, import.meta.url), 'utf8')
  const report = JSON.parse(await load('summary.json'))
  assert.equal(await load('scoreboard.svg'), scoreboard(report))
  assert.equal(report.rows.length, 6)
  let total = 0
  for (const row of report.rows) {
    assert.equal(row.trials.length, 4)
    for (const key of ['commands', 'calls', 'wins', 'conflicts', 'elapsedUs']) {
      assert.equal(row.trials.reduce((sum, trial) => sum + trial[key], 0), row[key])
    }
    assert.equal(row.calls, row.wins + row.conflicts)
    assert(row.latencyUs.p50 <= row.latencyUs.p95 && row.latencyUs.p95 <= row.latencyUs.p99)
    total += row.calls
  }
  assert.equal(total, report.footer.count)
})

test('the replay rejects a file cut short after the drills', async () => {
  const { header, recovery } = JSON.parse(
    await readFile(new URL('../docs/lab/summary.json', import.meta.url), 'utf8'),
  )
  async function* partial() {
    for (const record of [header, recovery.direct, recovery.batched]) yield JSON.stringify(record)
  }
  await assert.rejects(replay(partial()), /Truncated evidence/)
})
