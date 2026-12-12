import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verify } from './verify.js'
import { writeVisuals } from './visuals.js'

const [action, ...args] = process.argv.slice(2)
let file
if (action === 'run' && args.length <= 1) {
  const { record } = await import('./record.js')
  const profile = args[0] ?? 'smoke'
  file = await record(join('out', profile), profile, 456)
} else if (action === 'verify' && args.length === 1) {
  file = args[0]
} else {
  throw new Error('npm run lab [-- million] or npm run lab:verify -- <receipts.ndjson.gz>')
}

const samples = {}
const report = await verify(file, ({ plan, receipts }) => {
  if (plan.trial !== 0 || plan.wave !== 0) return
  samples[plan.scenario + '/' + plan.mode] = receipts.map((r) =>
    [r.startUs, r.endUs, r.status, r.request.board, r.request.first, r.request.units])
})
console.log(`Verified ${report.footer.count} HTTP responses, both recovery drills and every saved board`)
console.table(report.rows.map(({ scenario, mode, calls, wins, conflicts, commands, latencyUs }) => ({
  scenario, mode, calls, wins, conflicts, commands,
  'p50 ms': latencyUs.p50 / 1000, 'p95 ms': latencyUs.p95 / 1000, 'p99 ms': latencyUs.p99 / 1000,
})))
console.log('Evidence', file, report.sha256)
const output = join('out', action === 'run' ? report.header.profile : 'verified')
await mkdir(output, { recursive: true })
await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2) + '\n')
await writeVisuals(output, report, samples)
console.log('Open', join(output, 'replay.html'), 'for an interactive replay')
