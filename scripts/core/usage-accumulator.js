/**
 * usage-accumulator.js -- pure accumulation of Pi SDK Usage objects
 * (pi-ai types.d.ts: { input, output, cacheRead, cacheWrite, totalTokens,
 * cost: { total, ... } }). Immutable: returns a new object.
 */
export function emptyUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, totalUsd: 0, turns: 0 };
}

export function addUsage(acc, usage) {
  if (!usage) return acc;
  return {
    input: acc.input + (usage.input || 0),
    output: acc.output + (usage.output || 0),
    cacheRead: acc.cacheRead + (usage.cacheRead || 0),
    cacheWrite: acc.cacheWrite + (usage.cacheWrite || 0),
    totalTokens: acc.totalTokens + (usage.totalTokens || 0),
    totalUsd: acc.totalUsd + (usage.cost?.total || 0),
    turns: acc.turns + 1,
  };
}
