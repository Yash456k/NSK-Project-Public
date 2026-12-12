import assert from 'node:assert/strict'

// Use the original player order and response times. Only include the first
// batched, single-slot burst in Arena. The comparison page has all six samples.
export function raceSample(replay) {
  const match = replay.match(/^  const \{ rows, samples \} = (\{.*\})$/m)
  assert(match, 'Expected the recorded samples from lab/visuals.js')
  const sample = JSON.parse(match[1]).samples['rush/batched']
  assert.equal(sample.length, 500)
  assert.equal(sample.filter(([, , status]) => status === 200).length, 1)
  return sample.map(([start, end, status, ...slot]) => {
    assert.deepEqual(slot, [0, 12, 2], 'Expected a single hour on one court')
    assert([200, 409].includes(status))
    assert(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start)
    return [start, end, status]
  })
}
