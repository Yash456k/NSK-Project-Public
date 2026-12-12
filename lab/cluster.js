import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { Agent, request } from 'node:http'
import { MongoClient } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { mongoVersion, offers, pool, size, workers } from './workload.js'

const loopback = '127.0.0.1'

async function message(child, data) {
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)])
  try {
    const ready = once(child, 'message', { signal })
    const stopped = once(child, 'exit', { signal }).then(() => { throw new Error('Worker exited') })
    child.send(data)
    return (await Promise.race([ready, stopped]))[0]
  } finally {
    abort.abort()
  }
}

async function start(uri, workerFile) {
  const child = fork(workerFile, [], { execArgv: [], env: { NODE_ENV: 'test' } })
  const exit = once(child, 'exit')
  try {
    const { port } = await message(child, { uri, pool })
    const agent = new Agent({ keepAlive: true, maxSockets: Math.ceil(size / workers) })
    function post(mode, offer) {
      const payload = JSON.stringify(offer)
      return new Promise((resolve, reject) => {
        const req = request({
          host: loopback, port, path: '/' + mode, method: 'POST', agent,
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
          signal: AbortSignal.timeout(20000),
        }, (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (part) => { data += part })
          res.on('error', reject)
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, body: JSON.parse(data) })
            } catch (error) {
              reject(error)
            }
          })
        })
        req.on('error', reject)
        req.end(payload)
      })
    }
    return {
      post, exit,
      arm: () => message(child, 'arm'),
      control: (command) => message(child, command),
      commands: async () => (await message(child, 'reset')).writes,
      close: async () => {
        agent.destroy()
        if (child.connected) child.disconnect()
        await exit
      },
    }
  } catch (error) {
    child.kill()
    throw error
  }
}

export async function withCluster(run, workerFile = new URL('./worker.js', import.meta.url)) {
  const db = await MongoMemoryReplSet.create({
    binary: { version: mongoVersion },
    replSet: { count: 1, ip: loopback, storageEngine: 'wiredTiger' },
    instanceOpts: [{ args: ['--wiredTigerCacheSizeGB', '0.25'] }],
  })
  const servers = []
  const uri = db.getUri('openings')
  const client = new MongoClient(uri, { writeConcern: { w: 'majority', j: true } })
  try {
    assert.equal(new URL(uri).hostname, loopback)
    await client.connect()
    const boards = await client.db().createCollection('boards')
    for (let i = 0; i < workers; i++) servers.push(await start(uri, workerFile))

    async function restart(index) {
      await servers[index].close()
      servers[index] = await start(uri, workerFile)
    }

    async function reset(ids) {
      await boards.deleteMany({})
      await boards.insertMany([...ids].map((_id) => ({ _id })))
    }
    const snapshot = () => boards.find().sort({ _id: 1 }).toArray()
    const counts = () => Promise.all(servers.map((server) => server.commands()))

    async function recover(mode) {
      await reset([0])
      const offer = { board: 0, first: 5, units: 2, id: 1 }
      const victim = servers[0]
      await victim.arm()
      const lost = await victim.post(mode, offer).then(() => assert.fail('Unexpected ACK'), (e) => e.code)
      assert.equal(lost, 'ECONNRESET', 'Expected a lost response after commit')
      const [, signal] = await victim.exit
      const beforeRetry = await snapshot()
      await restart(0)
      const retry = await servers[1].post(mode, offer)
      const rival = await servers[0].post(mode, { ...offer, first: 6, id: 2 })
      await counts()
      return { mode, signal, lost, beforeRetry, retry, rival, afterRetry: await snapshot() }
    }

    async function wave(plan) {
      const requests = offers(plan.scenario, plan.seed)
      await reset(new Set(requests.map((offer) => offer.board)))
      const begin = performance.now()
      const clock = () => Math.round((performance.now() - begin) * 1000)
      const receipts = await Promise.all(requests.map(async (request, index) => {
        const worker = index % workers
        const startUs = clock()
        const result = await servers[worker].post(plan.mode, request)
        return { request, worker, startUs, endUs: clock(), ...result }
      }))
      const elapsedUs = clock()
      return { plan, receipts, elapsedUs, commands: await counts(), documents: await snapshot() }
    }
    return await run({ recover, wave, servers, restart, db: client.db(), counts })
  } finally {
    await Promise.allSettled(servers.map((server) => server.close()))
    await client.close()
    await db.stop()
  }
}
