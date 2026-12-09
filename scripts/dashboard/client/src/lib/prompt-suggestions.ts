import type { Prompt } from './types';

/**
 * Up to `n` saved prompts, chosen at random, for a new chat's empty state
 * (docs/plans/2026-10-28-chat-empty-state-saved-prompts.md). A prompt with
 * `{{variables}}` is left out: a chip fills the composer, and a raw `{{name}}`
 * there invites sending it unfilled. Partial Fisher-Yates over a copy, so the
 * caller's array is untouched. `rng` exists for deterministic tests.
 */
export function pickPromptSuggestions(prompts: readonly Prompt[], n: number, rng: () => number = Math.random): Prompt[] {
  const pool = prompts.filter((p) => p.variables.length === 0);
  const k = Math.min(n, pool.length);
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rng() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, k);
}
