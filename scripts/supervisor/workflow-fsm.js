/**
 * Workflow FSM -- pure state transition logic.
 *
 * Single source of truth for valid state transitions in the workflow
 * orchestrator. Every state change must go through transition().
 */

export const WORKFLOW_TRANSITIONS = {
  idle:     ['running'],
  running:  ['halted', 'complete', 'failed'],
  halted:   ['idle'],
  complete: [],
  failed:   ['idle'],
};

export const BRANCH_TRANSITIONS = {
  pending:         ['running', 'skipped', 'paused', 'failed'],
  running:         ['complete', 'failed', 'paused', 'skipped', 'pending'],
  paused:          ['running', 'skipped', 'failed'],
  failed:          ['running', 'pending', 'paused'],
  complete:        ['pending', 'running'],
  skipped:         [],
  upstream_failed: ['pending'],  // Allows reset for resume after upstream dependency recovers
};

/**
 * Validate and return the next state. Throws on invalid transition.
 * @param {Record<string, string[]>} table - transition table
 * @param {string} current - current state
 * @param {string} next - desired next state
 * @param {string} label - descriptive label for error messages
 * @returns {string} next state (pass-through on success)
 */
export function transition(table, current, next, label) {
  const allowed = table[current];
  if (!allowed || !allowed.includes(next)) {
    throw new Error(`Invalid ${label} transition: ${current} -> ${next}`);
  }
  return next;
}
