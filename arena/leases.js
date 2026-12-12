// One bounded synthetic court-day. The experiment advances its own clock
// through the same revision check as any other event. Units are half hours.
export const ttl = 180000
export const blank = (_id) => ({ _id, revision: 0, time: 0, holds: [], log: [] })

export function validOp(op) {
  const nat = (n) => Number.isSafeInteger(n) && n >= 0
  if (!nat(op?.board) || !nat(op.id)) return false
  if (op.kind === 'tick') return nat(op.time) && op.time <= 86400000
  if (op.kind === 'hold') {
    return nat(op.first) && nat(op.units) && op.units >= 1 && op.units <= 3 && op.first + op.units <= 24
  }
  return ['confirm', 'cancel', 'expire'].includes(op.kind) && nat(op.ref)
}

function decide(doc, op) {
  if (op.kind === 'tick') {
    if (op.time < doc.time) return 'stale'
    doc.time = op.time
    return 'advanced'
  }
  if (op.kind === 'hold') {
    doc.holds = doc.holds.filter((h) => h.paid || h.until > doc.time)
    const end = op.first + op.units
    if (doc.holds.some((h) => op.first < h.end && h.first < end)) return 'conflict'
    doc.holds.push({ ref: op.id, first: op.first, end, until: doc.time + ttl, paid: false })
    return 'held'
  }
  const hold = doc.holds.find((h) => h.ref === op.ref)
  if (!hold) return 'stale'
  if (hold.paid) return op.kind === 'confirm' ? 'already_paid' : 'protected'
  if (op.kind === 'confirm') {
    if (doc.time >= hold.until) return 'late'
    hold.paid = true
    return 'confirmed'
  }
  if (op.kind === 'expire' && doc.time < hold.until) return 'early'
  doc.holds = doc.holds.filter((h) => h !== hold)
  return op.kind === 'expire' ? 'expired' : 'cancelled'
}

export function applyBatch(doc, ops) {
  const known = new Map(doc.log.map((entry) => [entry.op.id, entry]))
  const revision = doc.revision + 1
  let index = 0
  const results = ops.map((op) => {
    if (op.board !== doc._id || !validOp(op)) throw new Error('Bad operation')
    const previous = known.get(op.id)
    if (previous) {
      for (const field of ['kind', 'first', 'units', 'time', 'ref']) {
        if (previous.op[field] !== op[field]) return { outcome: 'key_reused' }
      }
      return previous.receipt
    }
    if (doc.log.length >= 256) throw new Error('Synthetic board exceeds its operation budget')
    const receipt = { revision, index: index++, outcome: decide(doc, op) }
    const entry = { op, receipt }
    doc.log.push(entry)
    known.set(op.id, entry)
    return receipt
  })
  if (index) doc.revision = revision
  return results
}

// Each retry recomputes from the winning state. No payment or other side
// effect happens in this loop. Storage failures propagate to the HTTP caller.
export async function commit(boards, ops, counters) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const doc = await boards.findOne({ _id: ops[0].board })
    if (!doc) throw new Error('Opening not provisioned')
    const revision = doc.revision
    const results = applyBatch(doc, ops)
    if (doc.revision === revision) return results
    const result = await boards.replaceOne({ _id: doc._id, revision }, doc)
    if (result.matchedCount === 1) return results
    counters.retries++
  }
  throw new Error('Revision retry budget exhausted')
}
