import { createServer } from 'node:http'
import { MongoClient } from 'mongodb'
import { batchByBoard, reserve, valid } from './inventory.js'

// No public listener, supplied target, payment adapter, or environment file.
if (!process.send) throw new Error('Start workers with npm run lab')
const { uri, pool } = await new Promise((resolve) => process.once('message', resolve))
if (new URL(uri).hostname !== '127.0.0.1') throw new Error('Expected disposable MongoDB')
const client = new MongoClient(uri, {
  maxPoolSize: pool, monitorCommands: true, retryWrites: false,
  writeConcern: { w: 'majority', j: true }, timeoutMS: 15000,
})
await client.connect()
const boards = client.db().collection('boards')
let writes = 0
client.on('commandStarted', ({ commandName }) => {
  if (commandName === 'findAndModify') writes++
})
const batch = batchByBoard((requests) => reserve(boards, requests))
let crashAfterCommit = false
const server = createServer(async (req, res) => {
  const reply = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  if (req.method !== 'POST' || !['/direct', '/batched'].includes(req.url)) return reply(404, {})
  try {
    let payload = ''
    for await (const chunk of req) {
      payload += chunk
      if (payload.length > 256) return reply(413, {})
    }
    const request = JSON.parse(payload)
    if (!valid(request)) return reply(400, {})
    const result = req.url === '/direct' ? (await reserve(boards, [request]))[0] : await batch(request)
    // The parent arms this only for an isolated, single-request recovery drill.
    // No HTTP parameter can cause it. Kill before writing a single response byte.
    if (crashAfterCommit) process.kill(process.pid, 'SIGKILL')
    reply(result.ticket ? 200 : 409, result)
  } catch (error) {
    if (error instanceof SyntaxError) return reply(400, {})
    console.error(error.message)
    reply(500, {})
  }
})
server.keepAliveTimeout = 30000
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }))
process.on('message', (message) => {
  if (message === 'arm') crashAfterCommit = true
  process.send({ writes })
  writes = 0
})
process.once('disconnect', async () => {
  server.close()
  server.closeAllConnections()
  await client.close()
})
