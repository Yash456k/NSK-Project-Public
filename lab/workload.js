export const size = 500
export const workers = 3
export const pool = 16
export const mongoVersion = '7.0.24'
export const batchSize = 64
export const windowMs = 2
export const scenarios = ['rush', 'mixed', 'spread']
export const perWave = { rush: 1, mixed: 49, spread: 500 }
export const profiles = {
  smoke: { trials: 1, rush: 2, mixed: 2, spread: 2 },
  million: { trials: 4, rush: 100, mixed: 100, spread: 50 },
}

// Stable PRNG so the two designs get exactly the same offers and worker assignments.
export function offers(scenario, seed) {
  const requests = Array.from({ length: size }, (_, id) => {
    if (scenario === 'spread') {
      return { id, board: Math.floor(id / 24), first: id % 24, units: 1 }
    }
    if (scenario === 'rush' || id < 250) return { id, board: 0, first: 12, units: 2 }

    // Six more courts, eight independent contests each. Every contender in
    // a contest needs the middle unit. Exactly one can fit, regardless of order.
    const n = id - 250
    const [offset, units] = [[0, 2], [1, 2], [0, 3], [1, 1]][Math.floor(n / 48) % 4]
    return { id, board: 1 + (n % 6), first: (Math.floor(n / 6) % 8) * 3 + offset, units }
  })
  let state = seed
  for (let i = requests.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const j = Math.floor(state / 4294967296 * (i + 1))
    const tmp = requests[i]
    requests[i] = requests[j]
    requests[j] = tmp
  }
  return requests
}

export function* schedule(profile, seed) {
  const config = profiles[profile]
  for (let trial = 0; trial < config.trials; trial++) {
    for (const scenario of scenarios) {
      for (let wave = 0; wave < config[scenario]; wave++) {
        const order = (wave + trial) % 2 ? ['batched', 'direct'] : ['direct', 'batched']
        for (const mode of order) {
          yield { trial, scenario, wave, mode, seed }
        }
        seed++
      }
    }
  }
}
