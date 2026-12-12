// One board represents one court on one day, split into 24 half hours.
// Ownership is monotonic for one opening. Cancellations require a new epoch.
export const batchSize = 64
export const windowMs = 2

export function valid(request) {
  if (!request) return false
  const { board, first, units, id } = request
  return [board, first, units, id].every(Number.isSafeInteger) &&
    board >= 0 && id >= 0 && first >= 0 && units >= 1 && units <= 3 && first + units <= 24
}

// Idempotency is scoped to the board and the exact range. A replay has the same receipt.
const ticket = ({ id, first, units }) => `${id}/${first}/${units}`
const fields = ({ first, units }) => Array.from({ length: units }, (_, i) => 's' + (first + i))

function claimStage(request) {
  const keys = fields(request)
  const free = keys.map((key) => ({ $eq: [{ $type: '$' + key }, 'missing'] }))
  const owners = Object.fromEntries(keys.map((key) => [key, ticket(request)]))
  // Every stage sees the preceding stage's result. The entire pipeline is one
  // atomic document update, even for requests that overlap only on their last unit.
  return {
    $replaceWith: {
      $cond: [{ $and: free }, { $mergeObjects: ['$$ROOT', owners] }, '$$ROOT'],
    },
  }
}

export async function reserve(collection, requests) {
  const { board } = requests[0]
  // If the first offer for a range fails, an occupied unit already exists.
  // If it wins, that range is now occupied. Either way a later identical
  // range cannot add any units. We still answer every caller individually.
  const stages = new Map()
  for (const request of requests) {
    if (request.board !== board) throw new Error('Mixed court-days in one update')
    const range = request.first * 10 + request.units
    if (!stages.has(range)) stages.set(range, claimStage(request))
  }
  const saved = await collection.findOneAndUpdate(
    { _id: board }, [...stages.values()], { returnDocument: 'after' },
  )
  if (!saved) throw new Error('Opening not provisioned')
  return requests.map((request) => {
    const owner = ticket(request)
    const keys = fields(request)
    if (keys.every((key) => saved[key] === owner)) return { ticket: owner }
    const conflict = keys.find((key) => saved[key] && saved[key] !== owner)
    if (!conflict) throw new Error('No evidence of a conflicting owner')
    return { blocked: Number(conflict.slice(1)) }
  })
}

// A worker only shares an in-progress batch. There is no cache of sold slots.
export function batchByBoard(write) {
  const open = new Map()
  async function flush(board) {
    const batch = open.get(board)
    open.delete(board)
    clearTimeout(batch.timer)
    try {
      const outcomes = await write(batch.entries.map((entry) => entry.request))
      if (outcomes.length !== batch.entries.length) throw new Error('Missing outcome')
      batch.entries.forEach(({ resolve }, i) => resolve(outcomes[i]))
    } catch (error) {
      for (const entry of batch.entries) entry.reject(error)
    }
  }
  return (request) => new Promise((resolve, reject) => {
    const { board } = request
    if (!open.has(board)) {
      open.set(board, { entries: [], timer: setTimeout(flush, windowMs, board) })
    }
    const batch = open.get(board)
    batch.entries.push({ request, resolve, reject })
    if (batch.entries.length === batchSize) void flush(board)
  })
}
