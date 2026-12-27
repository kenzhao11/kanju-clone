export function probeTierGroups(lines, recentFailures = new Set(), tierOf = (line) => Number(line.tier) || 0) {
  const groups = new Map()
  for (const line of lines) {
    const tier = tierOf(line)
    if (!groups.has(tier)) groups.set(tier, { tier, primary: [], deferred: [] })
    groups.get(tier)[recentFailures.has(line.provider) ? 'deferred' : 'primary'].push(line)
  }
  return [...groups.values()].sort((a, b) => a.tier - b.tier)
}

export async function probeTieredCandidates(lines, probe, { concurrency = 2, budget, recentFailures = new Set(), tierOf, acceptable = (item) => item?.ok, isSerial = () => false, shouldStop = () => false } = {}) {
  let attempted = 0
  const results = []
  let serialMode = false
  for (const group of probeTierGroups(lines, recentFailures, tierOf)) {
    for (const batch of [group.primary, group.deferred]) {
      const pending = new Set(batch)
      const active = new Map()
      let winner = null
      while (pending.size || active.size) {
        if (winner || shouldStop()) break
        const serial = serialMode || isSerial()
        while (pending.size && active.size < (serial ? 1 : Math.max(1, Math.min(2, concurrency)))) {
          if (shouldStop() || (budget && !budget.canSpend(1))) break
          const line = pending.values().next().value
          pending.delete(line)
          attempted++
          const task = Promise.resolve().then(() => probe(line)).catch(() => ({ line, ok: false, error: 'probe_failed' }))
          active.set(line, task)
        }
        if (!active.size) break
        const settled = await Promise.race([...active.entries()].map(async ([line, task]) => ({ line, result: await task })))
        active.delete(settled.line)
        results.push(settled.result)
        if (['rate_limited', 'probe_budget_exceeded'].includes(settled.result?.error) || Number(settled.result?.retryAfterMs) > 2000) serialMode = true
        if (acceptable(settled.result)) {
          winner = settled.result
        }
      }
      if (winner || shouldStop()) return { winner, results, attempted, settled: Promise.allSettled([...active.values()]) }
    }
  }
  return { winner: null, results, attempted, settled: Promise.resolve() }
}
