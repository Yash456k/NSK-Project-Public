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
