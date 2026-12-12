import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { withCluster } from '../lab/cluster.js'
import { lifecycle, recover } from './lifecycle.js'
import { auditTraffic, control, paced } from './load.js'

const profile = process.argv[2] ?? 'smoke'
if (!['full', 'smoke'].includes(profile)) throw new Error('Expected smoke or full')
const full = profile === 'full'
const out = 'out/arena-' + profile
await mkdir(out, { recursive: true })
const gzip = createGzip({ level: 1 })
const completed = pipeline(gzip, createWriteStream(out + '/records.ndjson.gz'))
const save = async (record) => {
  if (!gzip.write(JSON.stringify(record) + '\n')) await once(gzip, 'drain')
}
const modes = ['direct', 'filtered', 'batch', 'adaptive']
const report = {
  profile, node: process.version, cpus: availableParallelism(), started: new Date().toISOString(),
  controls: [], loads: [],
}
try {
  await withCluster(async (cluster) => {
    for (const seed of [456, 457, 458]) {
      for (const scenario of ['rush', 'mixed']) {
        report.controls.push(await control(cluster, scenario, seed, save))
      }
    }
    console.log('Verified start-only negative controls')
    report.crash = await recover(cluster, save)
    console.log(report.crash.recovered, 'lost acknowledgements reconciled')
    report.leases = await lifecycle(cluster, full ? 1000 : 8, save)
    const rates = full ? [50, 250, 500, 1000, 2000, 4000] : [50, 1000]
    for (const mode of modes) {
      auditTraffic(await paced(cluster, { mode, rate: 500, seconds: 0.4, seed: 1, trial: 0 }))
    }
    for (const rate of rates) {
      for (let trial = 0; trial < (full ? 2 : 1); trial++) {
        for (const mode of trial ? [...modes].reverse() : modes) {
          const record = await paced(cluster, { mode, rate, seconds: full ? 3 : 1, seed: 456 + trial, trial })
          const row = auditTraffic(record)
          await save(record)
          report.loads.push(row)
          console.log(rate, mode, 'p95', row.p95Ms.toFixed(1), 'ms · shed', row.shed, 'of', row.offered)
        }
      }
    }
  }, new URL('./worker.js', import.meta.url))
} finally {
  gzip.end()
  await completed
}
report.finished = new Date().toISOString()
await writeFile(out + '/summary.json', JSON.stringify(report, null, 2) + '\n')
