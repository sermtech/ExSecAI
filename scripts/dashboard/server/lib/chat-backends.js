/**
 * The legal `chat_backend` values, re-exported from their ONE definition site.
 *
 * Three readers have to agree about this list and none can import the others. The
 * REST persistence validator (`routes/system/settings.js`) must stay cheap to load,
 * and `chat-settings.js` reaches `agent-chat.js` and with it the Pi SDK, the subagent
 * spawner and cost tracking -- measured 2.4s to import against 1.4s for the settings
 * route -- while `lib` must never import a route. `vision-config.js` reads it too.
 *
 * A third backend added to one copy and not the other reproduces the 2026-08-02
 * incident exactly: a value that persists and that the live lane silently refuses.
 *
 * The names now live in `core/agent-harness.js`, because an agent file can declare
 * a `harness:` and the SUPERVISOR has to validate it -- and `scripts/core` may not
 * import from `scripts/dashboard`. That module has no imports of its own, so this
 * one stays as cheap to load as when it held the literal.
 *
 * Only the NAMES are shared. What is settable, what a rejection says, and how a change
 * reaches the live session all stay in chat-settings.js.
 */
export { AGENT_HARNESSES as CHAT_BACKENDS } from '../../../core/agent-harness.js';
