import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verify } from './verify.js'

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

const report = await verify(file)
console.log(`Verified ${report.footer.count} HTTP responses, both recovery drills and every saved board`)
console.table(report.rows.map(({ scenario, mode, calls, wins, conflicts, commands, latencyUs }) => ({
  scenario, mode, calls, wins, conflicts, commands,
  'p50 ms': latencyUs.p50 / 1000, 'p95 ms': latencyUs.p95 / 1000, 'p99 ms': latencyUs.p99 / 1000,
})))
console.log('Evidence', file, report.sha256)
if (action === 'run') {
  await writeFile(join('out', report.header.profile, 'summary.json'), JSON.stringify(report, null, 2) + '\n')
}
