/**
 * Shared micro-utilities used across supervisor and dashboard.
 */

/**
 * ISO timestamp of the current moment.
 * @returns {string}
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Generate a short, collision-resistant ID with an optional prefix.
 * @param {string} [prefix] - e.g. 'wf_', 'council_'
 * @returns {string}
 */
export function generateId(prefix = '') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
