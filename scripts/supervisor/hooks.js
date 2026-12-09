/**
 * Generic hook system for supervisor lifecycle events.
 *
 * Events: 'pre-run', 'post-task', 'post-run'
 * Each handler runs in try/catch -- failures are logged but don't block.
 */

/** @type {Map<string, Array<{ name: string, handler: Function }>>} */
const hooks = new Map();

/**
 * Register a hook handler for an event.
 * @param {string} event - Event name (pre-run, post-task, post-run)
 * @param {string} name - Handler name for logging
 * @param {Function} handler - Async or sync handler function
 */
export function registerHook(event, name, handler) {
  if (!hooks.has(event)) hooks.set(event, []);
  hooks.get(event).push({ name, handler });
}

/**
 * Trigger all hooks for an event.
 * @param {string} event - Event name
 * @param {object} context - Context object passed to each handler
 */
export async function triggerHook(event, context = {}) {
  const handlers = hooks.get(event) || [];
  for (const { name, handler } of handlers) {
    try {
      await handler(context);
    } catch (err) {
      console.error(`[Hook] ${event}/${name} failed: ${err.message}`);
    }
  }
}

/**
 * Clear all registered hooks (useful for testing).
 */
export function clearHooks() {
  hooks.clear();
}
