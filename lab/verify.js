import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import { auditRecovery, auditWave } from './audit.js'
import { batchSize, mongoVersion, pool, profiles, scenarios, schedule, size, windowMs, workers } from './workload.js'

// Nearest-rank percentiles from individual requests. Never average percentiles.
function tails(samples) {
  if (!samples.length) return null
  samples.sort((a, b) => a - b)
  const at = (p) => samples[Math.ceil(samples.length * p / 100) - 1]
  return { p50: at(50), p95: at(95), p99: at(99) }
}

function summary(rows) {
  const sum = (field) => rows.reduce((total, row) => total + row[field], 0)
  return {
    calls: rows.length * size, wins: sum('wins'), conflicts: sum('conflicts'),
    commands: sum('commands'), elapsedUs: sum('elapsedUs'),
    latencyUs: tails(rows.flatMap((row) => row.latencies)),
    winnerUs: tails(rows.flatMap((row) => row.winnerUs)),
    conflictUs: tails(rows.flatMap((row) => row.conflictUs)),
  }
}

export async function replay(records, observe) {
  const iterator = records[Symbol.asyncIterator]()
  const next = async () => {
    const { done, value } = await iterator.next()
    assert(!done, 'Truncated evidence')
    return JSON.parse(value)
  }
  const header = await next()
  assert.equal(header.format, 1)
  assert(Object.hasOwn(profiles, header.profile))
  assert(Number.isSafeInteger(header.seed) && header.seed >= 0 && header.seed <= 0xffffffff)
  assert.equal(header.workers, workers)
  assert.equal(header.pool, pool)
  assert.equal(header.batchSize, batchSize)
  assert.equal(header.windowMs, windowMs)
  assert.equal(header.mongo, mongoVersion)
  const recovery = {}
  for (const mode of ['direct', 'batched']) {
    const record = await next()
    auditRecovery(record, mode)
    recovery[mode] = record
  }
  const results = []
  for (const plan of schedule(header.profile, header.seed)) {
    const record = await next()
    const { wins, conflicts, latencies } = auditWave(record, plan)
    observe?.(record)
    results.push({
      ...plan, wins, conflicts, latencies, elapsedUs: record.elapsedUs,
      commands: record.commands.reduce((a, b) => a + b),
      winnerUs: latencies.filter((_, i) => record.receipts[i].status === 200),
      conflictUs: latencies.filter((_, i) => record.receipts[i].status === 409),
    })
  }
  const footer = await next()
  assert.equal(footer.count, results.length * size)
  assert.equal((await iterator.next()).done, true, 'Extra records after run')
  const rows = []
  for (const scenario of scenarios) {
    for (const mode of ['direct', 'batched']) {
      const selected = results.filter((r) => r.scenario === scenario && r.mode === mode)
      const trials = Array.from({ length: profiles[header.profile].trials }, (_, trial) =>
        summary(selected.filter((r) => r.trial === trial)))
      rows.push({ scenario, mode, ...summary(selected), trials })
    }
  }
  return { header, footer, recovery, rows }
}

export async function verify(file, observe) {
  const hash = createHash('sha256')
  const source = createReadStream(file)
  const unzip = createGunzip()
  source.on('data', (chunk) => hash.update(chunk))
  source.on('error', (error) => unzip.destroy(error))
  const lines = createInterface({ input: source.pipe(unzip), crlfDelay: Infinity })
  try {
    const report = await replay(lines, observe)
    return { ...report, sha256: hash.digest('hex') }
  } finally {
    lines.close()
    source.destroy()
    unzip.destroy()
  }
}
