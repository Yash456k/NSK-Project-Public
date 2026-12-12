// A standalone inventory experiment. No production code, credentials or URLs.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { MongoClient, MongoServerError } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

const start = Date.UTC(2035, 0, 15, 10)
const hour = 60 * 60 * 1000
const holdMs = 3 * 60 * 1000
const rounds = 5
const players = 500
let db, client, inventory

before(async () => {
  db = await MongoMemoryReplSet.create({
    binary: { version: '7.0.24' },
    replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
  })
  const uri = db.getUri('synthetic_inventory')
  assert.equal(new URL(uri).hostname, '127.0.0.1')
  client = await new MongoClient(uri, { maxPoolSize: 50, waitQueueTimeoutMS: 15000 }).connect()
  inventory = await client.db().createCollection('slots')
  await inventory.createIndex({ court: 1, start: 1 }, { unique: true })
})

after(async () => {
  try {
    await client?.close()
  } finally {
    await db?.stop()
  }
})

beforeEach(async () => {
  await inventory.deleteMany({})
})

// A document owns one fixed time block. The unique index arbitrates concurrent
// inserts. Each attempt also has its own id, even when rebooking a released slot.
function hold(player, offset = 0, court = 'A', now = start - hour) {
  return {
    player,
    court,
    start: new Date(start + offset * hour),
    state: 'held',
    expiresAt: new Date(now + holdMs),
  }
}

function slotTaken(error) {
  return (
    error instanceof MongoServerError &&
    error.code === 11000 &&
    error.keyPattern?.court === 1 &&
    error.keyPattern?.start === 1
  )
}

function expire(id, now) {
  return inventory.deleteOne({ _id: id, state: 'held', expiresAt: { $lte: now } })
}

function confirm(id) {
  return inventory.updateOne({ _id: id, state: 'held' }, { $set: { state: 'confirmed' } })
}

test('500 contenders for one slot leave exactly the winning hold in each round', async (t) => {
  for (let round = 0; round < rounds; round++) {
    // All promises are submitted together. MongoDB connections are pooled.
    const attempts = Array.from({ length: players }, (_, i) => inventory.insertOne(hold(i, round)))
    const results = await Promise.allSettled(attempts)
    const winners = []
    let conflicts = 0
    for (const [player, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        assert.ok(result.value.acknowledged)
        winners.push({ player, id: result.value.insertedId })
      } else if (slotTaken(result.reason)) {
        conflicts++
      } else {
        throw result.reason // Timeouts and infrastructure errors always fail.
      }
    }
    assert.equal(winners.length, 1)
    assert.equal(conflicts, players - 1)
    const rows = await inventory.find({ court: 'A', start: hold(0, round).start }).toArray()
    assert.deepEqual(rows, [{ _id: winners[0].id, ...hold(winners[0].player, round) }])
    t.diagnostic(
      `Round ${round + 1} — ${winners.length} winner, ${conflicts} slot conflicts, ${rows.length} saved hold`,
    )
  }
  assert.equal(await inventory.countDocuments(), rounds)
})

test('different courts and consecutive blocks remain independently bookable', async () => {
  const requests = [hold(1), hold(2, 1), hold(3, 0, 'B')]
  const inserted = await Promise.all(requests.map((request) => inventory.insertOne(request)))
  assert.equal(inserted.filter((result) => result.acknowledged).length, 3)
  assert.equal(await inventory.countDocuments(), 3)
})

test('a conflict on the second block rolls the first block back', async () => {
  const prior = await inventory.insertOne(hold(1, 1))
  await client.withSession(async (session) => {
    await assert.rejects(
      session.withTransaction(async () => {
        await inventory.insertOne(hold(2, 0), { session })
        await inventory.insertOne(hold(2, 1), { session })
      }),
      slotTaken,
    )
  })
  assert.deepEqual(await inventory.find().toArray(), [{ _id: prior.insertedId, ...hold(1, 1) }])
  assert.ok((await inventory.insertOne(hold(3, 0))).acknowledged)
})

test('an unpaid hold survives until its deadline and is released at the boundary', async () => {
  const { insertedId: id } = await inventory.insertOne(hold(1))
  const deadline = hold(1).expiresAt
  assert.equal((await expire(id, new Date(deadline.getTime() - 1))).deletedCount, 0)
  await assert.rejects(inventory.insertOne(hold(2)), slotTaken)
  assert.equal((await expire(id, deadline)).deletedCount, 1)
  assert.ok((await inventory.insertOne(hold(2, 0, 'A', deadline.getTime()))).acknowledged)
})

test('a retried confirmation and delayed expiry leave the paid slot intact', async () => {
  const { insertedId: id } = await inventory.insertOne(hold(1))
  assert.equal((await confirm(id)).modifiedCount, 1)
  assert.equal((await confirm(id)).modifiedCount, 0)
  assert.equal((await expire(id, new Date(start))).deletedCount, 0)
  assert.equal((await inventory.findOne({ _id: id })).state, 'confirmed')
  await assert.rejects(inventory.insertOne(hold(2)), slotTaken)
})

test('a stale timer or payment cannot affect the replacement hold', async () => {
  const { insertedId: id } = await inventory.insertOne(hold(1))
  assert.equal((await expire(id, hold(1).expiresAt)).deletedCount, 1)
  const next = hold(2, 0, 'A', hold(1).expiresAt.getTime())
  const replacement = await inventory.insertOne({ ...next })
  assert.equal((await expire(id, hold(1).expiresAt)).deletedCount, 0)
  assert.equal((await confirm(id)).modifiedCount, 0)
  const rows = await inventory.find().toArray()
  assert.deepEqual(rows, [{ _id: replacement.insertedId, ...next }])
})

test('simultaneous confirmation and expiry have one winner and a matching final state', async () => {
  for (let i = 0; i < 20; i++) {
    const { insertedId: id } = await inventory.insertOne(hold(i, i))
    const deadline = hold(i, i).expiresAt
    // Alternate dispatch order. Neither outcome depends on the client scheduler.
    const ops = [() => confirm(id), () => expire(id, deadline)]
    if (i % 2) ops.reverse()
    const results = await Promise.all(ops.map((op) => op()))
    const [paid, expired] = i % 2 ? results.reverse() : results
    assert.equal(paid.modifiedCount + expired.deletedCount, 1)
    const row = await inventory.findOne({ _id: id })
    if (paid.modifiedCount) assert.equal(row.state, 'confirmed')
    else assert.equal(row, null)
  }
})
