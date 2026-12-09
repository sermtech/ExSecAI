/**
 * agent-harness.js -- the legal harnesses a chat can run on.
 *
 * The harness (and its model) belongs to each CHAT, not to an agent: any agent can
 * be opened on Pi or Claude Code (owner decision 2026-11-17,
 * interviews/agents-fail-fast.md). Agent files carry no `harness:` or `model:`
 * key; the validator refuses them (`agent-pack-validate.js`). The two surfaces
 * that can only run Pi -- the supervisor (wake-ups, tasks) and Live Assist --
 * build Pi sessions directly and need no agent-level answer.
 */

/**
 * The legal harnesses. This is the ONE definition site;
 * `dashboard/server/lib/chat-backends.js` re-exports it as `CHAT_BACKENDS`,
 * which is what the chat validators and `vision-config.js` read. It lives in
 * core because `scripts/core` may not import from `scripts/dashboard` (the
 * leaf-utility rule) and the supervisor needs it.
 */
export const AGENT_HARNESSES = ['pi', 'claude-code'];

/**
 * Every refusal of an unknown harness names the list in these words, so a value can
 * never be rejected under one list and advertised under another.
 * @returns {string}
 */
export function legalHarnessesText() {
  return AGENT_HARNESSES.map((h) => `"${h}"`).join(' or ');
}
