const $ = id => document.getElementById(id)
const fmt = n => n.toLocaleString('en-US')
const buttons = selector => [...document.querySelectorAll(selector + ' button')]
function select(group, index) {
  group.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
}

if (location.hostname === 'yash456k.github.io') {
  $('comparison').href = 'race.html'
} else {
  $('data').href = 'https://yash456k.github.io/NSK-Project-Public/records.ndjson.gz'
}
for (const link of document.links) {
  if (link.protocol === 'https:' && !link.hasAttribute('download') && !link.hash.startsWith('#')) {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
}

function playLabel(button, running, label) {
  button.querySelector('span').textContent = running ? 'Ⅱ' : '▶'
  button.querySelector('b').textContent = running ? 'Pause' : label
}
function revealPlayback(panel) {
  if (panel.getBoundingClientRect().bottom > window.innerHeight) {
    panel.scrollIntoView({ block: 'nearest' })
  }
}

// Race times are microseconds since the start of the recorded burst. We
// stretch the entire clock by the same factor, including the dispatch period.
const endTime = Math.max(...race.map(([, end]) => end))
const seek = $('seek')
seek.max = endTime
const seats = race.map((_, i) => {
  const seat = document.createElement('i')
  $(i < race.length/2 ? 'topSeats' : 'bottomSeats').append(seat)
  return seat
})
let frame = null
const text = (id, value) => {
  if ($(id).textContent !== String(value)) $(id).textContent = value
}
function drawRace(now) {
  seek.value = now
  let won = 0, lost = 0, sent = 0, winner
  race.forEach(([start, end, status], i) => {
    let state = ''
    if (now >= start) {
      sent++
      state = 'active'
    }
    if (now >= end) {
      if (status === 200) {
        won++
        winner = i + 1
        state = 'won'
      } else {
        lost++
        state = 'lost'
      }
    }
    if (seats[i].className !== state) seats[i].className = state
  })
  const finished = now >= endTime
  $('raceNext').hidden = !finished
  const ms = (now/1000).toFixed(1) + ' ms'
  text('waiting', race.length - won - lost)
  text('won', won)
  text('lost', lost)
  text('elapsed', ms)
  seek.setAttribute('aria-valuetext', ms + ', ' + won + ' accepted and ' + lost + ' declined')
  $('raceCourt').classList.toggle('taken', Boolean(won))
  const pending = sent ? sent + (sent === 1 ? ' request sent' : ' requests sent') : 'Court available'
  text('raceOwner', winner ? 'Player ' + winner + ' got the slot' : pending)
  text('raceState', finished ? 'Complete' : !sent ? 'Ready' : frame === null ? 'Paused' : 'Replaying')
  if (finished) {
    text('raceNote', 'One winner, no double booking. All ' + race.length + ' players got an answer in ' + ms + '. The only saved hold matched player ' + winner + '.')
  } else if (won) {
    text('raceNote', 'The green dot got the court. The orange dots received “slot taken.” The rest are waiting for an answer.')
  } else if (sent) {
    text('raceNote', 'White dots have sent a request. Each turns green if it wins or orange if the slot is taken.')
  } else {
    text('raceNote', 'Each dot is one player. Start the race or drag the slider to see who gets the court.')
  }
}
function stopRace() {
  cancelAnimationFrame(frame)
  frame = null
  const now = Number(seek.value)
  drawRace(now)
  playLabel($('racePlay'), false, !now ? 'Start the race' : now >= endTime ? 'Replay the race' : 'Resume race')
}
$('racePlay').onclick = () => {
  if (frame !== null) return stopRace()
  revealPlayback($('stadium'))
  const start = Number(seek.value) === endTime ? 0 : Number(seek.value)
  const origin = performance.now()
  playLabel($('racePlay'), true)
  function tick(t) {
    const now = Math.min(endTime, Math.round(start + Math.max(0, t-origin) * endTime / 5200))
    drawRace(now)
    if (now === endTime) stopRace()
    else frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
}
seek.oninput = stopRace
drawRace(0)

// The two-player timeline illustrates the rule. The comparison beneath it
// reports the measured negative controls on a much larger set of requests.
const {crash, leases, loads, controls} = summary
const times = buttons('#times')
function overlap(i) {
  select(times, i)
  const shared = 2 - i
  $('second').style.gridColumn = (i+1) + ' / span 2'
  text('second', ['Dev · 6–7', 'Dev · 6:30–7:30', 'Dev · 7–8'][i])
  $('shared').hidden = !shared
  if (shared) $('shared').style.gridColumn = (i+1) + ' / span ' + shared
  text('overlap', shared ? shared*30 + ' min clash' : 'No overlap')
  $('overlap').classList.toggle('warn', Boolean(shared))
  text('badRule', ['Dev declined', 'Double booked', 'Both fit'][i])
  $('badRule').className = i === 1 ? 'warn' : 'good'
  text('goodRule', shared ? 'Dev declined' : 'Both fit')
  $('goodRule').className = 'good'
  text('collisionNote', [
    'Both start at 6 pm. Either check catches the clash. Now try moving Dev’s start time half an hour later.',
    'Both players need 6:30–7 pm. A start-time check misses that shared half hour. Checking every occupied block protects Maya’s booking.',
    'Maya finishes just as Dev starts. They can both book without sharing a single minute.',
  ][i])
}
times.forEach((button, i) => button.onclick = () => overlap(i))
overlap(1)
const mixed = controls.filter(row => row.scenario === 'mixed')
text('controlProof', 'The start-only rule passed the same-start race. With overlapping starts it allowed ' +
  mixed[0].accepted + ' reservations when only 49 could fit. The checker caught the bug in ' +
  mixed.filter(row => row.caught).length + ' of ' + mixed.length + ' runs.')

// The receipt is history. The court owner is current state. Retrying the
// original operation after replacement must preserve both.
const [original, clock, replacement] = rebooking
const steps = buttons('#crashScreen .steps')
const events = [
  ['Start', 'Saved', 'Maya’s hold', 'Maya gets a temporary hold.', 'The database saves her result with a unique request ID. The server still has to send her the answer.'],
  ['Connection lost', 'No reply', 'Maya’s hold', 'The server crashes.', 'Maya gets no answer. Her hold is still on the court and the database still remembers her request.'],
  ['After ' + clock.op.time / 60000 + ' minutes', 'Rebooked', 'Dev’s hold', 'Maya’s hold expires.', 'Dev requests the same hour and gets it. The original receipt still says Maya got a hold earlier.'],
  ['Maya retries', 'Recovered', 'Dev’s hold', 'Dev keeps the court.', 'Maya gets the original answer back. It records what happened earlier. Retrying never creates a new hold, and all ' + crash.rivals + ' competing requests are declined.'],
]
let step = 0, timer = null, selected = original.receipt.index
function showStep(i) {
  step = i
  select(steps, i)
  const [phase, reply, holder, title, explanation] = events[i]
  text('phase', phase)
  text('replyState', reply)
  text('holderName', holder)
  text('event', title)
  text('crashNote', explanation)
  $('replyState').classList.toggle('warn', i === 1)
  $('holder').classList.toggle('outage', i === 1)
  $('holder').classList.toggle('taken', i >= 2)
}
function stopCrash() {
  clearTimeout(timer)
  timer = null
  playLabel($('crashPlay'), false, step === 3 ? 'Replay the crash' : step ? 'Continue' : 'Play the crash')
}
function advance(i) {
  showStep(i)
  if (i === 3) return stopCrash()
  playLabel($('crashPlay'), true)
  timer = setTimeout(() => advance(i + 1), 3200)
}
$('crashPlay').onclick = () => {
  if (timer !== null) return stopCrash()
  revealPlayback($('crashScreen'))
  advance(step === 3 ? 0 : step + 1)
}
steps.forEach((button, i) => {
  button.onclick = () => { showStep(i); stopCrash() }
})
showStep(0)
text('recoveryProof', 'We stopped one worker after it saved ' + crash.lost + ' decisions and before it sent any replies. All ' +
  crash.recovered + ' retries matched. Separately, we checked ' + fmt(leases.operations) + ' operations including holds, cancellations and expiry.')
const meanings = {
  held: 'The hold was saved.', confirmed: 'The hold was confirmed.',
  conflict: 'The slot was already taken.', protected: 'A confirmed booking stayed protected.',
  stale: 'The request referred to a hold that no longer existed.',
}
const tiles = crash.outcomes.map((outcome, i) => {
  const tile = document.createElement('button')
  tile.textContent = String(i+1).padStart(2,'0')
  tile.setAttribute('aria-label', 'Receipt ' + (i+1) + '. ' + meanings[outcome])
  if (['held', 'confirmed'].includes(outcome)) tile.className = 'success'
  tile.onclick = () => { selected = i; inspect() }
  $('grid').append(tile)
  return tile
})
function inspect() {
  select(tiles, selected)
  text('caption', 'Receipt ' + (selected+1) + ' · ' + meanings[crash.outcomes[selected]] +
    (selected === original.receipt.index ? ' This is Maya’s original hold. Dev took over in revision ' + replacement.receipt.revision + '.' : '') +
    ' Retry matched.')
}
inspect()

const refundSteps = buttons('#refundScreen .steps')
const refundFrames = [
  ['Saved', 'Refund due', 'Waiting', 'Lose the reply', 'The club saves what it owes.',
    'Maya can’t use both hours. The club releases her remaining hold and records the full refund before sending it.'],
  ['No reply', 'Unknown', 'Refunded', 'Restart the server', 'The two records disagree.',
    'The provider accepted the refund. We killed the server before it got the answer. The club still sees a payment that needs a refund.'],
  ['Restarted', 'Checking', 'Refunded', 'Check the result', 'Ask what happened first.',
    'The new server finds the unfinished record. Its scheduled check asks the provider for the refund history without sending any money.'],
  ['Matched', 'Refunded', 'Refunded', 'Start again', 'One refund. Dev keeps the court.',
    'The payment and amount match. The club records the refund as complete. A late copy of the payment notification changes nothing.'],
]
let refundStep = 0
function showRefund(i) {
  refundStep = i
  select(refundSteps, i)
  const [phase, club, provider, action, title, explanation] = refundFrames[i]
  $('refundScreen').dataset.state = ['send', 'lost', 'back', 'match'][i]
  text('refundPhase', phase)
  $('refundPhase').classList.toggle('warn', i === 1)
  text('clubState', club)
  text('providerState', provider)
  text('refundCount', i > 0 ? refund.refunds : 0)
  text('lookupCount', i >= 2 ? refund.statusLookups : 0)
  text('refundEvent', title)
  text('refundNote', explanation)
  $('refundNext').querySelector('b').textContent = action
  $('refundNext').querySelector('span').textContent = i === 3 ? '↺' : '→'
}
refundSteps.forEach((button, i) => button.onclick = () => showRefund(i))
$('refundNext').onclick = () => {
  showRefund((refundStep + 1) % refundFrames.length)
  revealPlayback($('refundScreen'))
}
showRefund(0)
text('refundProof', 'Recorded totals · ' + refund.refundRequests + ' refund request · ' +
  refund.statusLookups + ' status lookup · ' + refund.receipts + ' receipt · ' +
  refund.refunds + ' completed refund. The replacement hold was unchanged.')

function meter(container, label, value, ratio, detail, warning = false) {
  const row = document.createElement('div')
  row.className = 'meter' + (warning ? ' warn' : '')
  row.innerHTML = '<div class="row"><b></b><strong></strong></div><div class="track"><i></i></div><span></span>'
  row.querySelector('b').textContent = label
  row.querySelector('strong').textContent = value
  if (ratio === null) row.querySelector('.track').remove()
  else row.querySelector('i').style.width = ratio * 100 + '%'
  row.querySelector('span').textContent = detail
  container.append(row)
}
const modes = {direct:'Direct', filtered:'Filtered', batch:'Fixed batch', adaptive:'Adaptive'}
for (const rate of new Set(loads.map(r => r.rate))) $('rate').add(new Option(fmt(rate), rate))
$('rate').value = '4000'
function chart() {
  const rows = loads.filter(r => r.rate === +$('rate').value && r.trial === +$('trial').value)
  const metric = $('metric').value
  const get = r => metric === 'commands' ? r.commands.writes + r.commands.reads : r[metric]
  const max = Math.max(0, ...rows.map(get).filter(Number.isFinite))
  text('metricLabel', metric === 'commands' ? 'Database calls' : 'Time for 95%')
  text('attempts', fmt(rows[0].offered) + ' requests each')
  $('bars').replaceChildren()
  for (const [mode, label] of Object.entries(modes)) {
    const row = rows.find(r => r.mode === mode)
    const n = get(row)
    const score = n === null ? 'Too many drops' : metric === 'commands' ? fmt(n) : n.toFixed(2) + ' ms'
    const detail = n === null ? '\nAnswered requests only · p95 ' + row.p95Ms.toFixed(2) + ' ms' : ''
    meter($('bars'), label, score, n === null ? null : max ? n/max : 0,
      fmt(row.wins) + ' accepted · ' + fmt(row.conflicts) + ' taken · ' +
      fmt(row.shed) + ' dropped · ' + fmt(Math.round(row.receivedPerSecond)) + ' replies/s' + detail, !row.clean)
  }
  const clean = rows.filter(r => r.clean && Number.isFinite(get(r)))
  const best = Math.min(...clean.map(get))
  const leaders = clean.filter(r => get(r) === best)
  const missed = rows.find(r => r.shed)
  const lead = leaders.length > 1 ? 'Several methods tied for the lowest result.' :
    modes[leaders[0]?.mode] + (metric === 'commands' ? ' used the fewest database calls.' : ' was quickest at the 95th percentile.')
  text('takeaway', (clean.length ? lead : 'All methods missed the target.') +
    (missed ? ' The client dropped ' + fmt(missed.shed) + ' requests on the ' + modes[missed.mode] + ' path.' : ' All four methods answered every request.'))
  text('hint', {
    offeredP95Ms:'Shorter bars are faster. For example, 7 ms means 95% of requests got an answer within 7 ms, including “slot taken.”',
    winnerP95Ms:'Only successful requests count here. Check drops too. A method can be quick for winners while missing other requests.',
    commands:'Shorter bars mean fewer database reads and writes. Compare methods with no drops so they’re doing the same amount of work.',
  }[metric])
}
for (const name of ['rate','trial','metric']) $(name).onchange = chart
chart()

const {history:past, results, bytes, samplesMs} = availability
const compare = buttons('#compare')
const median = values => {
  const sorted = [...values].sort((a,b) => a-b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1] + sorted[middle])/2
}
text('reduction', (100 - 100*bytes[1]/bytes[0]).toFixed(1) + '% less data.')
text('calText', 'Why fetch ' + fmt(past) + ' old bookings just to show the next few days? We tested a smaller calendar response that kept all ' + results + ' visible slots.')
function calendar(i) {
  select(compare, i)
  $('samples').replaceChildren()
  const values = i ? samplesMs.map(median) : bytes
  text('calMetric', i ? 'Median time' : 'JSON response')
  values.forEach((n,j) => meter($('samples'), j ? 'Upcoming slots only' : 'Full court history',
    i ? n.toFixed(1) + ' ms' : fmt(n) + ' bytes', n/values[0],
    i ? 'Range ' + Math.min(...samplesMs[j]) + ' – ' + Math.max(...samplesMs[j]) + ' ms' : results + ' visible slots'))
  text('calNote', i ? 'The smaller query also took less time on the test machine. This excludes the network and the browser.' :
    'The same dates and times appeared in both calendars. The smaller response left out past bookings and unused fields.')
}
compare.forEach((b,i) => b.onclick = () => calendar(i))
calendar(0)

const pages = [...document.querySelectorAll('[data-scene]')]
const nav = [...document.querySelectorAll('nav a')]
const nextLabels = ['Can two bookings overlap?', 'What if the server crashes?', 'Was Maya refunded?', 'How fast can it reply?', 'Can we load less data?', 'Back to the race']
function navigate() {
  stopRace()
  stopCrash()
  const index = Math.max(0, pages.findIndex(page => page.dataset.scene === location.hash.slice(1)))
  pages.forEach((page,i) => {
    page.hidden = i !== index
    if (i === index) nav[i].setAttribute('aria-current','page')
    else nav[i].removeAttribute('aria-current')
    document.querySelectorAll('.progress i')[i].classList.toggle('here', i === index)
  })
  text('position', 'Test ' + (index + 1) + ' of ' + pages.length)
  $('next').href = nav[(index+1) % pages.length].getAttribute('href')
  $('next').querySelector('span').textContent = index === pages.length-1 ? '' : 'Next'
  $('next').querySelector('b').textContent = nextLabels[index]
  $('ci').href = 'https://github.com/Yash456k/NSK-Project-Public/actions/runs/' + (index === 0 ? '48993582663' : '48998747256')
  $('ci').hidden = $('data').hidden = ['refund', 'calendar'].includes(pages[index].dataset.scene)
  $('data').hidden = $('data').hidden || index === 0
  document.title = 'NSK Arena · ' + nav[index].textContent
}
window.addEventListener('hashchange', () => {
  navigate()
  window.scrollTo(0,0)
  const title = document.querySelector('section:not([hidden]) h2')
  title.tabIndex = -1
  title.focus({ preventScroll: true })
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopRace(); stopCrash() }
})
navigate()
