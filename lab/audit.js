import assert from 'node:assert/strict'
import { batchSize, offers, perWave, size, workers } from './workload.js'

// Independent of the write path. Reconstruct the entire expected board from
// HTTP receipts, then prove that each refusal names a real, conflicting winner.
export function auditWave(record, expected) {
  const { plan, receipts, documents, elapsedUs, commands } = record
  assert.deepEqual(plan, expected, 'Missing or out-of-order experiment')
  const requests = offers(plan.scenario, plan.seed)
  assert.equal(receipts.length, size, 'Unresolved or extra HTTP response')
  assert.equal(new Set(requests.map(({ id }) => id)).size, size, 'Reused id inside a wave')
  assert.equal(commands.length, workers)
  assert(Number.isSafeInteger(elapsedUs) && elapsedUs > 0)
  const boards = new Map(requests.map(({ board }) => [board, { _id: board }]))
  const blocked = []
  const winners = new Map()
  const sends = Array(workers).fill(0)
  const latencies = []
  for (const [i, receipt] of receipts.entries()) {
    const request = requests[i]
    const { first, units, id } = request
    const { worker, startUs, endUs, status, body } = receipt
    assert.deepEqual(receipt.request, request, 'Request does not match the seed')
    assert.equal(worker, i % workers)
    sends[worker]++
    assert(Number.isSafeInteger(startUs) && Number.isSafeInteger(endUs))
    assert(0 <= startUs && startUs <= endUs && endUs <= elapsedUs, 'Invalid client clock')
    latencies.push(endUs - startUs)
    if (status === 409) {
      assert(Number.isInteger(body.blocked) && first <= body.blocked && body.blocked < first + units,
        'Conflict outside the requested range')
      blocked.push(receipt)
      continue
    }
    assert.equal(status, 200, 'Unexpected HTTP outcome')
    const key = `${id}/${first}/${units}`
    assert.deepEqual(body, { ticket: key }, 'Receipt belongs to another request')
    winners.set(key, startUs)
  }
  // Validate the entire stream before the expected overlap in a negative
  // control can short-circuit the ownership check.
  commands.forEach((value, i) => {
    assert(Number.isInteger(value) && value >= Math.ceil(sends[i] / batchSize) && value <= sends[i],
      'Invalid command count')
    if (plan.mode === 'direct' || plan.mode === 'startOnly') assert.equal(value, sends[i], 'Missing direct write')
  })
  for (const { request, status, body } of receipts) {
    if (status !== 200) continue
    const { board, first, units } = request
    for (let slot = first; slot < first + units; slot++) {
      const doc = boards.get(board)
      assert.equal(doc['s' + slot], undefined, 'Two winners for the same unit')
      doc['s' + slot] = body.ticket
    }
  }
  for (const { request, body, endUs } of blocked) {
    const owner = boards.get(request.board)['s' + body.blocked]
    assert(winners.has(owner), 'Refusal on a free unit')
    assert(winners.get(owner) <= endUs, 'Refusal preceded the competing request')
  }
  assert.equal(winners.size, perWave[plan.scenario], 'Wrong number of successful requests')
  assert.deepEqual(documents, [...boards.values()].sort((a, b) => a._id - b._id),
    'Database and receipts disagree (lost, partial or orphaned reservation)')
  if (plan.mode === 'batched' && plan.scenario === 'rush') {
    assert(commands.reduce((a, b) => a + b) < size, 'Hot-slot batching did no work')
  }
  return { latencies, wins: winners.size, conflicts: blocked.length }
}

export function auditRecovery(drill, mode) {
  assert.equal(drill.mode, mode)
  assert.equal(drill.signal, 'SIGKILL')
  assert.equal(drill.lost, 'ECONNRESET')
  const saved = [{ _id: 0, s5: '1/5/2', s6: '1/5/2' }]
  assert.deepEqual(drill.beforeRetry, saved)
  assert.deepEqual(drill.retry, { status: 200, body: { ticket: '1/5/2' } })
  assert.deepEqual(drill.rival, { status: 409, body: { blocked: 6 } })
  assert.deepEqual(drill.afterRetry, saved)
}
