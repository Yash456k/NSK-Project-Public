import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { raceSample } from '../arena/race.js'

const read = file => readFile(new URL('../docs/' + file, import.meta.url), 'utf8')

test('the opening race preserves the recorded player order, timing and one winner', async () => {
  const race = raceSample(await read('lab/replay.html'))
  assert.equal(race.length, 500)
  assert.equal(race.filter(([, , status]) => status === 409).length, 499)
  assert.deepEqual(race[1], [153, 54262, 200])
  assert.equal(Math.max(...race.map(([, end]) => end)), 98096)
  const viewer = await read('arena/index.html')
  assert(viewer.includes('"race":' + JSON.stringify(race)))
  assert(!viewer.includes('/*ARCHIVE*/'))
  assert.doesNotMatch(viewer, /<(script|link)\b[^>]*(src|href)="https?:/i)
})

test('the race refuses a changed court, bad timing, missing reply or second winner', async () => {
  const original = raceSample(await read('lab/replay.html'))
  function reject(change) {
    const rows = original.map(row => [...row, 0, 12, 2])
    change(rows)
    const data = JSON.stringify({ samples: { 'rush/batched': rows } })
    assert.throws(() => raceSample('  const { rows, samples } = ' + data), assert.AssertionError)
  }
  reject(rows => { rows.at(-1)[3] = 2 })
  reject(rows => { rows[0][1] = rows[0][0] - 1 })
  reject(rows => { rows.pop() })
  reject(rows => { rows.at(-1)[2] = 200 })
  reject(rows => { rows.at(-1)[2] = 503 })
})

test('the refund scene includes only the simulated drill totals and matches the menu order', async () => {
  const viewer = await read('arena/index.html')
  const refund = JSON.parse(await read('arena/refund.json'))
  assert.deepEqual(refund, {
    source: 'isolated application test', provider: 'simulated',
    refundRequests: 1, statusLookups: 1, refunds: 1, receipts: 1, replacementUnchanged: true,
  })
  assert(viewer.includes('"refund":' + JSON.stringify(refund)))
  const scenes = [...viewer.matchAll(/<section data-scene="([^"]+)"/g)].map(match => match[1])
  const menu = viewer.match(/<nav [^>]+>([\s\S]*?)<\/nav>/)[1]
  assert.deepEqual(scenes, ['race', 'collision', 'crash', 'refund', 'traffic', 'calendar'])
  assert.deepEqual([...menu.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), scenes)
  const progress = viewer.match(/<div class="progress"[^>]+>(.*?)<\/div>/)[1]
  assert.equal(progress.match(/<i>/g).length, scenes.length)
  assert.match(viewer, /Private app · Simulated payment/)
})

test('the calendar scene uses all ten samples per path and keeps the measured slot count', async () => {
  const availability = JSON.parse(await read('arena/availability.json'))
  assert.equal(availability.history, 10000)
  assert.equal(availability.results, 48)
  assert.deepEqual(availability.bytes, [824230, 4066])
  assert.equal(availability.samplesMs.length, 2)
  for (const samples of availability.samplesMs) {
    assert.equal(samples.length, 10)
    assert(samples.every(n => Number.isFinite(n) && n > 0))
  }
  assert((await read('arena/index.html')).includes('"availability":' + JSON.stringify(availability)))
})
