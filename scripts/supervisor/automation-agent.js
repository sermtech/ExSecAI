/**
 * `agent` -- an automation step that runs a full agent session.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS A STEP BODY AND NOT A TENTH NODE KIND
 * ---------------------------------------------------------------------------
 *
 * The schema's nine kinds are CONTROL-FLOW shapes: does it branch, does it nest,
 * does it wait. An agent does none of those -- it runs and returns a value like
 * any other step. `ralph-body.ts` reached the same conclusion for Ralph loops and
 * says so in its own header: "a branch is not a node kind, it is a `step` whose
 * body drives an external Ralph loop." This is that move with `AgentBackend` in
 * place of `loopService`, and it keeps `schema.ts`'s rule intact -- a kind needs
 * an observation that forced it, and nothing here forces one.
 *
 * ---------------------------------------------------------------------------
 * WHAT AN AGENT STEP COSTS THE PLAN, SAID PLAINLY
 * ---------------------------------------------------------------------------
 *
 * `uses` bounds an automation because the host refuses every action outside it.
 * An agent with a shell is not boundable that way: it can do whatever its harness
 * permits, and this host cannot see inside. So the tier is enforced INTO the
 * session at construction (`accessSettings`) rather than described, and a FULL
 * node makes `automation-plan.js` withdraw the "cannot reach the filesystem or a
 * shell" line instead of printing it falsely. A plan that keeps a guarantee it no
 * longer holds is worse than one that admits the gap, because the reader stops
 * checking.
 *
 * ---------------------------------------------------------------------------
 * NO PER-NODE COST CAP (owner ruling, 2026-09-10)
 * ---------------------------------------------------------------------------
 *
 * Spend rides the existing daily budget gate. The consequence that ruling carries
 * is that the gate is checked BETWEEN phases, so a single node looping for an
 * hour is invisible to it for that hour -- which is why cost is banked on every
 * `turn_end` rather than once at the end. That does not make the gate
 * fine-grained; it makes the ledger honest while the agent is still working, and
 * it is the only part of the exposure a design without a cap can close.
 *
 * The remaining brake is wall-clock: `timeoutMs` aborts the session. It is not
 * decoration -- with no cost cap it is the only thing that stops a wedged agent.
 */

import { accessSettings, assertAgentAccess, assertAgentHarness, describeAccess } from '../core/agent-access.js';
import { updateDailyCost } from '../core/cost-tracking.js';

/** Fifteen minutes, matching `subagents_timeout_minutes`'s shipped default. */
export const DEFAULT_AGENT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Build the `agent` capability for one run.
 *
 * @param {object} args
 * @param {string} args.runDir - the task's dated run dir; the default cwd
 * @param {string} [args.dataRoot] - where a pi session reads CONFIG/ and MEMORY/
 * @param {string} [args.memoryDir] - where the daily cost ledger lives
 * @param {(spec: object) => Promise<object>} [args.makeBackend] - test seam
 * @param {(usd: number) => Promise<void>} [args.bankCost] - test seam
 * @param {(message: string) => void} [args.log]
 * @returns {(spec: object, prompt: string, signal: AbortSignal) => Promise<{text: string, costUsd: number, turns: number}>}
 */
export function createAgentRunner({
  runDir,
  dataRoot,
  memoryDir,
  makeBackend = defaultMakeBackend,
  bankCost = (usd) => updateDailyCost(usd, memoryDir),
  log = () => {},
}) {
  return async (spec, prompt, signal) => {
    const harness = assertAgentHarness(spec?.harness);
    const access = assertAgentAccess(spec?.access);
    if (typeof prompt !== 'string' || prompt.length === 0) {
      throw new Error('an agent step needs a non-empty prompt');
    }
    // CHECKED BEFORE ANYTHING IS BUILT. A run already stopped must not spend a
    // model call answering a question nobody is waiting for.
    if (signal?.aborted) throw new Error(`agent step aborted before it started (${harness})`);

    const cwd = spec.cwd || runDir;
    const timeoutMs = Number.isFinite(spec.timeoutMs) ? spec.timeoutMs : DEFAULT_AGENT_TIMEOUT_MS;

    const backend = await makeBackend({
      harness,
      access,
      cwd,
      dataRoot,
      model: spec.model ?? null,
      // The knobs the TIER resolves to, passed rather than described. A tier that
      // reaches the plan and not the session is the "control that exists and is
      // wrong" defect, which reads as safety in every artifact.
      ...accessSettings(harness, access),
    });

    let text = '';
    let costUsd = 0;
    let turns = 0;
    let failure = null;
    const pending = [];

    // Settled by `agent_end`, an `error` event, an abort or the timeout --
    // whichever reaches it first. Idempotent, because several of those can.
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });

    const unsubscribe = backend.subscribe((event) => {
      if (event.type === 'turn_end') {
        turns += 1;
        if (typeof event.text === 'string' && event.text.length > 0) text = event.text;
        const cost = typeof event.cost === 'number' ? event.cost : 0;
        if (cost > 0) {
          costUsd += cost;
          // BANKED NOW, not at the end -- see the header. Never awaited inline:
          // a slow ledger write must not stall the event stream, and a failed one
          // must not destroy work that already happened.
          pending.push(
            Promise.resolve()
              .then(() => bankCost(cost))
              .catch((err) => log(`[agent] cost not recorded: ${err.message}`)),
          );
        }
        return;
      }
      if (event.type === 'error') {
        failure = new Error(event.error || 'the agent session reported an error');
        settle();
        return;
      }
      // THE COMPLETION SIGNAL. `agent_end` fires ONCE after the final turn_end,
      // when the agent has finished every response -- `core/agent-backend.js`
      // defines it, and BOTH real backends emit it (`pi-backend.js:61-65`,
      // `claude-backend.js:237-239`).
      if (event.type === 'agent_end') settle();
    });

    const onAbort = () => {
      backend.abort();
      failure = failure ?? new Error(`agent step aborted (${harness})`);
      settle();
    };
    signal?.addEventListener?.('abort', onAbort);

    let timer = null;
    try {
      // ARMED BEFORE THE SESSION IS BUILT, not after. `getOrCreateSession` spawns
      // a `claude` child or loads a Pi model, and either can hang -- a timeout
      // that only covers `prompt()` leaves the one brake this design has pointing
      // at the wrong half of the operation.
      timer = setTimeout(() => {
        backend.abort();
        failure = failure ?? new Error(
          `agent step timed out after ${timeoutMs}ms (${describeAccess(harness, access)})`,
        );
        settle();
      }, timeoutMs);

      await backend.getOrCreateSession();

      // AWAITING `prompt()` IS NOT AWAITING THE TURN, and assuming it was is the
      // defect this arrangement exists to prevent. `pi-backend.js#prompt` really
      // does await its agentic loop, but `claude-backend.js#prompt` ends at
      // `child.stdin.write(...)` -- every event arrives later over the child's
      // stdout stream. Awaiting it and then disposing tree-killed the `claude`
      // child before it produced a single token, and the step returned empty
      // text at zero cost while reporting success.
      //
      // So a prompt REJECTION is a failure now (a dead child, a bad --model),
      // and a prompt that resolves proves nothing. Completion is `agent_end`.
      // Every other consumer of this contract already does it this way --
      // `run-agent-turn.js:31-52`, `vision-reader.js`, `council-engine.js`.
      const sent = (async () => {
        try {
          await backend.prompt({ text: prompt });
        } catch (err) {
          failure = failure ?? err;
          settle();
        }
      })();

      await done;
      await sent;
      if (failure) throw failure;
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      unsubscribe();
      // Awaited here so a run cannot finish with a deposit still in flight: the
      // budget gate reads the ledger the moment the phase ends.
      await Promise.all(pending);
      await backend.dispose();
    }

    return { text, costUsd, turns };
  };
}

/**
 * Build a claude-code session.
 *
 * Collaborators are PARAMETERS, not imports, and that is the whole reason this
 * function exists separately. Three defects shipped in the first version of this
 * file and every one of them lived in backend construction -- the seam every test
 * bypassed by injecting `makeBackend` wholesale. Taking the factory as an
 * argument is what makes "the declared model reached the session" and "nothing
 * was written into the working directory" assertable without a live run. It is
 * the same shape `subagent.js`, `thread-manager.js` and `notification-service.js`
 * already use for the same reason.
 *
 * @param {{cwd: string, model: string|null, permissionMode?: string}} spec
 * @param {{createClaudeBackend: Function}} deps
 */
export function makeClaudeBackend({ cwd, model, permissionMode }, { createClaudeBackend }) {
  // NO mcpConfigPath: `createClaudeBackend` THROWS when it is combined with a
  // tool restriction, because `--tools` does not restrict MCP tools and the
  // result would be a child claiming a narrower tier than it has. An agent
  // step's tools are the tier's business.
  return createClaudeBackend({ cwd, model, permissionMode });
}

/**
 * Build a pi session.
 *
 * @param {{cwd: string, model: string|null, toolSet: string, dataRoot?: string}} spec
 * @param {{createPiBackend: Function, ChatSessionManager: new (...a: any[]) => any, toolsFor: Function, releaseShared?: () => Promise<void>}} deps
 */
export async function makePiBackend(
  { cwd, model, toolSet, dataRoot },
  { createPiBackend, ChatSessionManager, toolsFor, releaseShared = async () => {} },
) {
  // `toolsFor` IS the definition of what read-only means for pi, and it already
  // existed: `council-sessions.js` maps a seat's tool level with the same two
  // words this tier uses. Reusing it is why a pi agent step and a read-only
  // council seat cannot come to different answers.
  //
  // `dataRoot`: the step WORKS in `cwd` but its settings (the Settings
  // default_model above all) and shared tools come from the data root. With
  // `cwd` as its only root it read <runDir>/CONFIG, which does not exist.
  const chatManager = new ChatSessionManager(cwd, {
    tools: toolsFor(toolSet, cwd),
    ...(dataRoot ? { dataRoot } : {}),
  });

  // AN AGENT STEP OWNS ITS OWN TRANSCRIPT, so the manager must not go looking for
  // one on disk. `getOrCreateSession` otherwise calls `_ensureLaneChat`, which
  // lists `<cwd>/CHAT-SESSIONS/` and RESUMES the newest chat it finds, seeding
  // the session with that conversation. An agent step's cwd defaults to the
  // run directory, so two steps in one run that both omit `cwd` would share it:
  // the second would start seeded with the first one's unrelated conversation,
  // and both would leave a chat file inside the automation's working directory.
  //
  // `seedPiTranscript` marks the lane `external`, which is the seam the workspace
  // agent already uses for exactly this reason -- its source of truth is the
  // agent-store, not this manager's chatStore -- and `_ensureLaneChat` returns
  // early on an external lane, so nothing is read and nothing is created.
  chatManager.seedPiTranscript([]);

  const backend = createPiBackend({ chatManager });
  // THE DECLARED MODEL, which the plan prints as fact. Passed here rather than at
  // construction because `ChatSessionManager` takes no model argument; `setModel`
  // reaches `reloadModel`, whose `_pendingModelSpec` queue exists to be set before
  // the session is created. Without this a pi step ran on whatever the settings
  // cascade resolved while the plan named the model the author chose.
  if (model) await backend.setModel(model);

  // THE SUPERVISOR MUST EXIT, and `pi-backend.js#dispose` does not make that
  // possible: it unsubscribes and clears its subscriber set, leaving the Pi SDK
  // session itself alive. In the dashboard that is correct -- a warm lane is
  // meant to survive switching away. In a spawned supervisor it is a hang.
  //
  // Measured on the first live run: the step finished in 5.8s, `result.json`
  // landed, and the process was still alive 17 minutes later. `AGENTS.md` names
  // this hazard by hand ("NEVER a bare session.dispose(), which skips
  // session_shutdown and leaves extension timers pinning the event loop open")
  // and every other spawn site in the repo already calls `disposeAgentSession`.
  const releaseBackend = backend.dispose.bind(backend);
  backend.dispose = async () => {
    await releaseBackend();
    await chatManager.disposePiSession();
    // AND THE SHARED SINGLETONS THE DASHBOARD'S BOOTSTRAP STARTED. Reusing
    // `ChatSessionManager` inside the supervisor drags in machinery written for a
    // process that never ends: `bootstrapAgentSession` builds a memory context,
    // which starts a chokidar watcher with `persistent: true`. Only
    // `dashboard/server/index.js` ever shut that down, so a spawned supervisor
    // kept running with nothing left to do.
    //
    // That is not cosmetic. `trigger-daemon.js` clears its `isRunning` flag on
    // the child's `close`, so a task whose supervisor never exits can never fire
    // again -- silently, and forever.
    //
    // INJECTED rather than imported here so this stays a supervisor-only act: a
    // capability reaching into a global singleton would, if a module automation
    // ever ran inside the dashboard, stop the dashboard's own watcher.
    await releaseShared();
  };
  return backend;
}

/**
 * The real backends, chosen by harness.
 *
 * Imported lazily and per call for the same reason `automation-task.js` defers
 * `RalphLoopService`: they pull in a large dependency tree that an automation
 * without an agent step has no use for, and the supervisor spawns once per task.
 * This function is therefore nothing but the import and the choice -- everything
 * worth testing lives in the two functions above.
 *
 * THE HOST'S SESSION BUILDERS LIVE IN `scripts/dashboard/server/lib`, which the
 * supervisor may call into (it already does for `RalphLoopService`) but which may
 * never call back. The tier arrives here already resolved to that backend's own
 * knobs, so neither backend learns the word "read-only".
 */
async function defaultMakeBackend(spec) {
  if (spec.harness === 'claude-code') {
    return makeClaudeBackend(spec, await import('../dashboard/server/lib/backends/claude-backend.js'));
  }
  const [{ createPiBackend }, { ChatSessionManager }, { toolsFor }, { shutdownSharedMemoryIndex }] =
    await Promise.all([
      import('../dashboard/server/lib/backends/pi-backend.js'),
      import('../dashboard/server/lib/agent-chat.js'),
      import('../dashboard/server/lib/council/council-sessions.js'),
      import('../dashboard/server/lib/memory-index-singleton.js'),
    ]);
  return makePiBackend(spec, {
    createPiBackend, ChatSessionManager, toolsFor, releaseShared: shutdownSharedMemoryIndex,
  });
}
