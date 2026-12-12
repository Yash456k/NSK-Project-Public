import { readFile, writeFile } from 'node:fs/promises'

// Inline the archived measurements so the replay also works from file://.
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8')
const summary = JSON.parse(await read('../docs/arena/summary.json'))
const availability = JSON.parse(await read('../docs/arena/availability.json'))
const rebooking = JSON.parse(await read('../docs/arena/rebooking.json'))
const data = JSON.stringify({ summary, availability, rebooking }).replaceAll('<', '\\u003c')
const page = (await read('page.html')).replace('/*ARCHIVE*/', () => data)
await writeFile(new URL('../docs/arena/index.html', import.meta.url), page)
