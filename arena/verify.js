import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import { join } from 'node:path'
import { auditBoard, auditCrash, operations } from './lifecycle.js'
import { auditControl, auditTraffic } from './load.js'

const directory = process.argv[2] ?? 'out/arena-smoke'
const report = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'))
const published = process.argv[3] === '--published'
const archive = async name => JSON.parse(await readFile(new URL('../docs/arena/' + name, import.meta.url), 'utf8'))
if (published) assert.deepEqual(report, await archive('summary.json'))
assert(['smoke', 'full'].includes(report.profile))
const full = report.profile === 'full'
const expected = full ? 1000 : 8
const source = createReadStream(join(directory, 'records.ndjson.gz'))
const gzip = createGunzip()
source.on('error', (error) => gzip.destroy(error))
const input = createInterface({ input: source.pipe(gzip), crlfDelay: Infinity })
const boards = new Set()
const counts = {}
const controls = [], loads = []
let crash, revisions = 0
for await (const line of input) {
  const record = JSON.parse(line)
  const { doc, calls } = record
  if (record.type === 'control') {
    const scenario = controls.length % 2 ? 'mixed' : 'rush'
    controls.push(auditControl(record, {
      mode: 'startOnly', scenario, seed: 456 + Math.floor(controls.length / 2), trial: 0, wave: 0,
    }))
  } else if (record.type === 'crash') {
    assert(!crash)
    crash = auditCrash(record)
    if (published) {
      const excerpt = doc.log.filter(({ op }) => [0, 64, 65].includes(op.id))
      assert.deepEqual(excerpt, await archive('rebooking.json'), 'Rebooking tiles do not match the archive')
    }
  } else if (record.type === 'lifecycle') {
    assert(Number.isInteger(doc._id) && doc._id >= 0 && doc._id < expected && !boards.has(doc._id))
    boards.add(doc._id)
    assert.deepEqual(calls.map((r) => r.op), operations(doc._id))
    assert(calls.every((r) => !r.lost && r.body))
    auditBoard(doc, calls)
    revisions += doc.revision
    for (const { body } of calls) counts[body.outcome] = (counts[body.outcome] ?? 0) + 1
  } else {
    assert.equal(record.type, 'traffic')
    const rates = full ? [50, 250, 500, 1000, 2000, 4000] : [50, 1000]
    const trial = Math.floor(loads.length / 4) % (full ? 2 : 1)
    assert.equal(record.rate, rates[Math.floor(loads.length / (full ? 8 : 4))])
    assert.equal(record.trial, trial)
    assert.equal(record.seconds, full ? 3 : 1)
    assert.equal(record.seed, 456 + trial)
    assert.equal(record.mode, ['direct', 'filtered', 'batch', 'adaptive'][trial ? 3 - loads.length % 4 : loads.length % 4])
    loads.push(auditTraffic(record))
  }
}
assert.equal(controls.length, 6)
assert.equal(loads.length, full ? 48 : 8)
assert.equal(boards.size, expected)
assert.equal(report.leases.boards, expected)
assert.equal(report.leases.operations, expected * 100)
const { reads, writes, retries } = report.leases.commands
assert([reads, writes, retries].every(n => Number.isSafeInteger(n) && n >= 0))
assert.equal(reads, writes)
assert.equal(writes - retries, revisions)
assert.deepEqual(counts, report.leases.counts)
assert.deepEqual(controls, report.controls)
assert(crash)
assert.deepEqual(crash, report.crash)
assert.deepEqual(loads, report.loads)
console.log('Verified', boards.size * 100, 'lease operations,', loads.length, 'traffic trials, 6 controls and 64 recovered replies')
