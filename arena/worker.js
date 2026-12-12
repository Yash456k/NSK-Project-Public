import { createServer } from 'node:http'
import { MongoClient } from 'mongodb'
import { batchByBoard, reserve, valid } from '../lab/inventory.js'
import { batchSize } from '../lab/workload.js'
import { commit, validOp } from './leases.js'

if (!process.send) throw new Error('Use npm run arena')
const { uri, pool } = await new Promise((resolve) => process.once('message', resolve))
if (new URL(uri).hostname !== '127.0.0.1') throw new Error('Expected local test server')
const client = new MongoClient(uri, {
  maxPoolSize: pool, monitorCommands: true, retryWrites: false,
  writeConcern: { w: 'majority', j: true }, timeoutMS: 15000,
})
await client.connect()
const boards = client.db().collection('boards')
const leases = client.db().collection('leases')
const starts = client.db().collection('starts')
const counters = { writes: 0, reads: 0, retries: 0 }
client.on('commandStarted', ({ commandName }) => {
  if (['findAndModify', 'update', 'insert'].includes(commandName)) counters.writes++
  if (commandName === 'find') counters.reads++
})
const lease = batchByBoard((ops) => commit(leases, ops, counters))
const batch = batchByBoard((ops) => reserve(boards, ops))
const busy = new Map()
const direct = async (op) => (await reserve(boards, [op]))[0]
async function adaptive(op) {
  const count = busy.get(op.board) ?? 0
  busy.set(op.board, count + 1)
  try {
    return await (count ? batch(op) : direct(op))
  } finally {
    const left = busy.get(op.board) - 1
    if (left) busy.set(op.board, left)
    else busy.delete(op.board)
  }
}

// A second baseline uses a simple conditional write. A miss needs a read
// to return the same conflict witness or idempotent success as the pipeline.
async function filtered({ board, first, units, id }) {
  const keys = Array.from({ length: units }, (_, i) => 's' + (first + i))
  const ticket = `${id}/${first}/${units}`
  const free = Object.fromEntries(keys.map((key) => [key, { $exists: false }]))
  const set = Object.fromEntries(keys.map((key) => [key, ticket]))
  const write = await boards.updateOne({ _id: board, ...free }, { $set: set })
  if (write.matchedCount) return { ticket }
  const saved = await boards.findOne({ _id: board })
  if (keys.every((key) => saved[key] === ticket)) return { ticket }
  const conflict = keys.find((key) => saved[key] && saved[key] !== ticket)
  if (!conflict) throw new Error('No competing owner')
  return { blocked: Number(conflict.slice(1)) }
}

// Deliberately wrong control. Two distinct starts can share a middle unit.
async function startOnly(op) {
  const ticket = `${op.id}/${op.first}/${op.units}`
  try {
    await starts.insertOne({ _id: op.board + '/' + op.first, ...op, ticket })
    return { ticket }
  } catch (error) {
    if (error.code !== 11000) throw error
    return { blocked: op.first }
  }
}

// IPC only. Hold 64 actual HTTP responses, atomically commit the entire
// group, then lose the process before any of the callers can receive an ACK.
let armed = false
const pending = []
function crashBatch(op) {
  return new Promise((resolve, reject) => {
    pending.push({ op, reject })
    if (pending.length !== batchSize) return
    commit(leases, pending.map((entry) => entry.op), counters).then(
      () => process.kill(process.pid, 'SIGKILL'),
      (error) => pending.forEach((entry) => entry.reject(error)),
    )
  })
}
const modes = { direct, filtered, batch, adaptive, startOnly, lease }
const server = createServer(async (req, res) => {
  const send = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  const mode = req.url.slice(1)
  if (req.method !== 'POST' || !Object.hasOwn(modes, mode)) return send(404, {})
  try {
    let data = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      data += chunk
      if (data.length > 512) {
        res.setHeader('Connection', 'close')
        return send(413, {})
      }
    }
    const op = JSON.parse(data)
    if (mode === 'lease' ? !validOp(op) : !valid(op)) return send(400, {})
    const result = await (armed && mode === 'lease' ? crashBatch(op) : modes[mode](op))
    send(mode === 'lease' ? 200 : result.ticket ? 200 : 409, result)
  } catch (error) {
    if (error instanceof SyntaxError) return send(400, {})
    console.error(error.message)
    send(500, {})
  }
})
server.keepAliveTimeout = 30000
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }))
process.on('message', (message) => {
  if (message === 'arm') armed = true
  process.send({ ...counters })
  counters.writes = counters.reads = counters.retries = 0
})
process.once('disconnect', async () => {
  server.close()
  server.closeAllConnections()
  await client.close()
})
