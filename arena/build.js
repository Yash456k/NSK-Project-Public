import { readFile, writeFile } from 'node:fs/promises'
import { raceSample } from './race.js'

// Inline the archived measurements so the replay also works from file://.
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8')
const summary = JSON.parse(await read('../docs/arena/summary.json'))
const availability = JSON.parse(await read('../docs/arena/availability.json'))
const rebooking = JSON.parse(await read('../docs/arena/rebooking.json'))
const refund = JSON.parse(await read('../docs/arena/refund.json'))
const race = raceSample(await read('../docs/lab/replay.html'))
const data = JSON.stringify({ summary, availability, rebooking, refund, race }).replaceAll('<', '\\u003c')
const styles = await read('page.css')
const script = await read('page.js')
const page = (await read('page.html'))
  .replace('/*STYLES*/', () => styles)
  .replace('/*SCRIPT*/', () => script)
  .replace('/*ARCHIVE*/', () => data)
await writeFile(new URL('../docs/arena/index.html', import.meta.url), page)
