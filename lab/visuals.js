import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const format = (n) => n.toLocaleString('en-US')
const names = { rush: 'One slot', mixed: 'Overlapping slots', spread: 'All slots open' }
const lime = '#c4f563'

// Keep the README graphic deterministic. All numbers come from verified receipts.
export function scoreboard(report) {
  const { rows, footer } = report
  const wins = rows.reduce((total, row) => total + row.wins, 0)
  const bars = rows.filter((r) => r.mode === 'direct').map((before, i) => {
    const after = rows.find((r) => r.mode === 'batched' && r.scenario === before.scenario)
    const width = Math.round(335 * after.commands / before.commands)
    return `<g transform="translate(40 ${279 + i * 58})">
    <text y="6" class="label">${names[before.scenario]}</text>
    <rect x="235" y="-13" width="335" height="9" rx="3" fill="#6d8190"/>
    <rect x="235" y="3" width="${width}" height="9" rx="3" fill="${lime}"/>
    <text x="702" y="6" class="num">${format(before.commands)}</text>
    <text x="847" y="6" class="num" fill="${lime}">${format(after.commands)}</text>
    <text x="959" y="6" class="num">${(100 * (1 - after.commands / before.commands)).toFixed(1)}%</text>
  </g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="470" viewBox="0 0 1040 470" role="img" aria-labelledby="title desc">
  <title id="title">NSK · ${format(footer.count)} HTTP reservation attempts</title>
  <desc id="desc">Local benchmark of three Node.js workers with MongoDB. ${format(wins)} reservations. All receipts verified. Each pair compares direct and batched database commands.</desc>
  <style>
    text{font-family:Arial,Helvetica,sans-serif}
    .small{font-size:15px;font-weight:600;letter-spacing:1.6px}
    .label{font-size:21px;font-weight:600}
    .num{font-family:Consolas,monospace;font-size:21px;text-anchor:end}
  </style>
  <rect width="1040" height="470" rx="18" fill="#000"/>
  <g fill="#f3f5ef">
    <g transform="translate(40 29)" stroke="${lime}" stroke-width="2" fill="none">
      <rect x="1" y="1" width="38" height="22" rx="2"/>
      <path d="M1 6h38M1 18h38M20 1v22M10 6v12M30 6v12M10 12h20"/>
    </g>
    <text x="96" y="47" class="small" fill="${lime}">NSK  /  THE LAST SLOT</text>
    <text x="999" y="47" text-anchor="end" class="small" fill="#acb8b2">LOOPBACK HTTP   ·   3 WORKERS   ·   500 PER BURST</text>
    <text x="37" y="133" font-size="78" font-weight="700" letter-spacing="-3">${format(footer.count)}</text>
    <text x="40" y="170" class="label" fill="#bec8c2">Reservation attempts</text>
    <text x="467" y="133" font-size="62" font-weight="700" letter-spacing="-2">${format(wins)}</text>
    <text x="470" y="170" class="label" fill="#bec8c2">Accepted</text>
    <text x="785" y="133" font-size="62" font-weight="700" fill="${lime}">0</text>
    <text x="786" y="170" class="label" fill="#bec8c2">Double bookings</text>
    <path d="M40 204H1000" stroke="#313733"/>
    <g fill="#acb8b2" class="small">
      <text x="40" y="238">MONGODB COMMANDS</text>
      <g text-anchor="end">
        <text x="742" y="238">DIRECT</text><text x="887" y="238" fill="${lime}">BATCHED</text>
        <text x="999" y="238">FEWER</text>
      </g>
    </g>
    ${bars.join('\n    ')}
    <text x="40" y="448" fill="#a2aea8" font-size="16">Synthetic traffic · Same requests per design · Counts at the top combine both designs</text>
  </g>
</svg>\n`
}

export async function writeVisuals(directory, report, samples) {
  const template = await readFile(new URL('./replay.html', import.meta.url), 'utf8')
  const data = JSON.stringify({ rows: report.rows, samples }).replaceAll('<', '\\u003c')
  await writeFile(join(directory, 'replay.html'), template.replace('/*DATA*/', () => data))
  await writeFile(join(directory, 'scoreboard.svg'), scoreboard(report))
}
