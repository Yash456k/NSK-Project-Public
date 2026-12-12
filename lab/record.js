import { execFileSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { auditRecovery, auditWave } from './audit.js'
import { mongoVersion, withCluster } from './cluster.js'
import { batchSize, windowMs } from './inventory.js'
import { pool, profiles, schedule, workers } from './workload.js'

function revision() {
  try {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return git('rev-parse', 'HEAD') + (git('status', '--porcelain', 'lab', 'package-lock.json') ? '-dirty' : '')
  } catch {
    return 'unknown'
  }
}

export async function record(directory, profile, seed) {
  if (!Object.hasOwn(profiles, profile) || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error('Expected smoke or million and a 32-bit unsigned seed')
  }
  const header = {
    format: 1, profile, seed, revision: revision(), started: new Date().toISOString(),
    node: process.version, mongo: mongoVersion, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model, cpus: availableParallelism(), memoryMiB: Math.round(totalmem() / 2 ** 20),
    workers, pool, batchSize, windowMs,
  }
  const file = join(directory, 'receipts.ndjson.gz')
  const temp = file + '.' + process.pid
  await mkdir(directory, { recursive: true })
  const line = (value) => JSON.stringify(value) + '\n'
  try {
    await withCluster(async ({ wave, recover }) => {
      async function* events() {
        yield line(header)
        for (const mode of ['direct', 'batched']) {
          const drill = await recover(mode)
          auditRecovery(drill, mode)
          yield line(drill)
          console.log(`${mode} recovery verified after SIGKILL`)
        }
        // Warm both strategies, their HTTP sockets and connection pools. Exclude these waves.
        for (const mode of ['direct', 'batched']) {
          const plan = { scenario: 'mixed', mode, seed: 0 }
          auditWave(await wave(plan), plan)
        }
        let count = 0
        for (const plan of schedule(profile, seed)) {
          const result = await wave(plan)
          auditWave(result, plan)
          yield line(result)
          count += result.receipts.length
          if (count % 50000 === 0) console.log(count, 'HTTP responses checked')
        }
        yield line({ finished: new Date().toISOString(), count })
      }
      await pipeline(events(), createGzip({ level: 1 }), createWriteStream(temp))
    })
    await rename(temp, file)
    return file
  } finally {
    await rm(temp, { force: true })
  }
}
