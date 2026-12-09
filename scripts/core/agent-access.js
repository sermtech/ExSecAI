/**
 * agent-access.js -- the two access tiers an agent step may run at, and how each
 * harness expresses "read-only" in its OWN vocabulary.
 *
 * ---------------------------------------------------------------------------
 * THE HOST DOES NOT OWN THE READ-ONLY GUARANTEE, AND MUST NOT PRINT ONE
 * ---------------------------------------------------------------------------
 *
 * Owner ruling, 2026-09-10: read-only means whatever the harness means by it.
 * The alternative -- this file enumerating a safe tool list -- was rejected, so
 * everything below is a description of the MECHANISM this host passes, never a
 * promise about what the harness then permits.
 *
 * That distinction is the whole reason `describeAccess` exists and why it always
 * says whose guarantee it is. A plan that printed "cannot write files" would be
 * asserting something this host cannot keep and cannot even observe; a plan that
 * prints "read-only via claude-code's --permission-mode plan (the guarantee is
 * claude-code's, not this host's)" is exactly true and stays true when the CLI
 * changes underneath it.
 *
 * THE COST OF THAT RULING, STATED ONCE: the guarantee differs per harness and can
 * widen on an SDK upgrade. `test/automation-agent.test.js` pins each descriptor
 * so a widening is a red test rather than a silent one -- which is the only part
 * of the risk a test can carry.
 *
 * ---------------------------------------------------------------------------
 * WHY CORE
 * ---------------------------------------------------------------------------
 *
 * Same reason `agent-harness.js` lives here: `scripts/core` may not import from
 * `scripts/dashboard` (the leaf-utility rule), the supervisor needs this to run
 * an agent step, and the dashboard needs it to build the session. Two copies of
 * "what read-only means" is precisely the drift this file exists to prevent.
 *
 * No I/O, no SDK, no process -- decisions about strings, so it is exhaustively
 * testable.
 */

import { AGENT_HARNESSES } from './agent-harness.js';

/**
 * The tiers. TWO, deliberately (owner ruling): a middle tier is an addition, not
 * a default, because every extra tier is another thing a plan has to explain and
 * another thing a reader has to hold.
 */
export const AGENT_ACCESS = Object.freeze(['read-only', 'full']);

/**
 * How each harness expresses read-only, in its own terms.
 *
 * `mode` is what an operator would recognise and what the plan prints. `apply` is
 * the shape the host passes to that harness's backend factory -- kept as DATA
 * rather than a function so this file stays free of SDK imports and so the drift
 * test can compare it.
 *
 *   pi           `createReadOnlyTools` is the Pi SDK's own read-only tool set,
 *                already re-exported by `core/pi-sdk-adapter.js` and already
 *                used this way by `council-sessions.js`, whose tool map is
 *                literally `{ coding: createCodingTools, readOnly: createReadOnlyTools }`.
 *                So this is not a new idea in this codebase -- it is the second
 *                caller of an existing one.
 *   claude-code  `--permission-mode plan`. `claude-backend.js` already takes
 *                `permissionMode` (defaulting to `bypassPermissions`, which is
 *                the FULL tier), so read-only is a different value of a flag
 *                that already exists rather than a new code path.
 *
 * A harness added here without an entry fails the drift test in
 * `test/automation-agent.test.js`, which compares these keys against
 * `AGENT_HARNESSES`. That is deliberate: shipping a harness with no defined
 * read-only mode would mean an automation could ask for a tier the host silently
 * could not deliver.
 */
export const READ_ONLY_MODES = Object.freeze({
  'pi': Object.freeze({
    mode: 'createReadOnlyTools',
    apply: Object.freeze({ toolSet: 'read-only' }),
  }),
  'claude-code': Object.freeze({
    mode: '--permission-mode plan',
    apply: Object.freeze({ permissionMode: 'plan' }),
  }),
});

/** What the FULL tier passes, per harness. Named so the plan can print it too. */
export const FULL_MODES = Object.freeze({
  'pi': Object.freeze({ mode: 'createDefaultTools', apply: Object.freeze({ toolSet: 'full' }) }),
  'claude-code': Object.freeze({
    mode: '--permission-mode bypassPermissions',
    apply: Object.freeze({ permissionMode: 'bypassPermissions' }),
  }),
});

/**
 * @param {unknown} harness
 * @returns {string}
 */
export function assertAgentHarness(harness) {
  if (typeof harness !== 'string' || !AGENT_HARNESSES.includes(harness)) {
    throw new Error(
      `"${harness}" is not a known agent harness. Known: ${AGENT_HARNESSES.join(', ')}. ` +
      'Adding one is a backend module implementing AgentBackend plus an entry in ' +
      'core/agent-harness.js#AGENT_HARNESSES and core/agent-access.js.',
    );
  }
  return harness;
}

/**
 * @param {unknown} access
 * @returns {'read-only'|'full'}
 */
export function assertAgentAccess(access) {
  if (typeof access !== 'string' || !AGENT_ACCESS.includes(access)) {
    throw new Error(
      `"${access}" is not a known access tier. Known: ${AGENT_ACCESS.join(', ')}. ` +
      'An agent step must state one -- there is no default, because the safe default ' +
      'and the useful default are different tiers.',
    );
  }
  return access;
}

/**
 * The one place a (harness, tier) pair resolves to its entry. Both readers below
 * go through it, so `accessSettings` and `describeAccess` cannot come to
 * different answers about which table a tier lives in -- which would print one
 * tier on the plan while passing the other to the session.
 */
function modesFor(harness, access) {
  assertAgentHarness(harness);
  assertAgentAccess(access);
  return (access === 'read-only' ? READ_ONLY_MODES : FULL_MODES)[harness];
}

/** The knobs this host passes to a harness for a tier. */
export function accessSettings(harness, access) {
  return modesFor(harness, access).apply;
}

/**
 * One line an approver can read, in the harness's own words.
 *
 * NEVER a promise about behaviour. Read-only names the mechanism and whose
 * guarantee it is; full says out loud that there is no guarantee left, because
 * that is the fact a plan most needs to carry.
 */
export function describeAccess(harness, access) {
  const { mode } = modesFor(harness, access);
  if (access === 'read-only') {
    return `read-only via ${harness}'s ${mode} ` +
      `(the guarantee is ${harness}'s, not this host's)`;
  }
  return `FULL ACCESS via ${harness}'s ${mode} -- ` +
    'it may read, write, delete and run commands in its working directory';
}
