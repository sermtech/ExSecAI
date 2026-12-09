/**
 * `llm` -- ONE MODEL TURN, asked from inside a step body.
 *
 * A sibling of `automation-agent.js`, and deliberately the OTHER instrument.
 * `agent` runs a whole pi or claude-code session at an access tier, in a working
 * directory, for fifteen minutes. This asks a question and takes the answer: no
 * tools, no filesystem, no session to steer, ten minutes at most. Five example
 * automations gather their data correctly and then stop for want of it, and each
 * says so in its own header.
 *
 * ---------------------------------------------------------------------------
 * FIVE RULES, EACH FROM SOMETHING RECORDED
 * ---------------------------------------------------------------------------
 *
 * 1. `tools: []` AND `sharedTools: false`, BOTH. `agent-bootstrap.js:247-291`
 *    records why: `tools: []` replaces only the BUILT-IN coding set, and the
 *    shared writers (`memory_write`, `create_task`) are spread in separately. A
 *    captures organizer built with `tools: []` alone was handed a meeting
 *    transcript and wrote a commitment into the owner's ledger from it. A
 *    summariser is exactly that shape of session, so it gets both switches.
 *    This is ALSO why a `ChatSessionManager` is not used here the way
 *    `automation-agent.js#makePiBackend` uses one: that class passes `opts.tools`
 *    through and has no `sharedTools` seam, so it can only ever get half the
 *    rule. `vision-reader.js#describePi` reaches `bootstrapAgentSession`
 *    directly for the same reason.
 *
 * 2. THE MODEL COMES FROM `resolveDefaultModel`, never a local cascade.
 *    `bootstrapAgentSession` calls it, so `opts.model` arrives as its Tier 1 and
 *    Tiers 2 and 3 stay exactly where they are defined.
 *    `judge-runner.ts:280-293` is the counter-example: it reimplements two of
 *    the three tiers and skips `CONFIG/advanced-settings.json#default_model`,
 *    which is the defect `gate-evaluator.js#resolveGateModel` was written to
 *    undo after it silently changed nineteen gate verdicts.
 *
 * 3. COST IS BANKED ON EVERY `turn_end`, through `updateDailyCost(cost,
 *    memoryDir)` -- TWO arguments. `automation-task.js:355-370` records that
 *    this call was made with ONE argument for the file's entire life, so
 *    `getDailyCost(undefined)` threw into a log-only catch and every automation
 *    run's cost vanished. `test/automation-llm.test.js` reads the real ledger
 *    file back rather than counting calls to a spy, because a spy cannot see a
 *    missing argument.
 *
 * 4. THE BACKEND IS ALWAYS DISPOSED -- success, failure and timeout alike, from
 *    one `finally`. `scripts/core/AGENTS.md` makes this binding and
 *    `automation-agent.js:256-268` records the measured cost of getting it
 *    wrong: a step that finished in 5.8s left the supervisor alive 17 minutes
 *    later, and a supervisor that never exits means `trigger-daemon.js` never
 *    clears `isRunning`, so the task can never fire again.
 *
 * 5. A BOUNDED TIMEOUT WITH A REAL ABORT. Ten minutes (it was ninety seconds;
 *    see DEFAULT_LLM_TIMEOUT_MS), under the agent step's fifteen. `vision-reader.js:115-128` is the shape: cancel the work,
 *    THEN reject -- racing a timer against a promise only frees the caller while
 *    the model call runs on and keeps billing. A timeout FAILS the call; it
 *    never returns empty text, because a step downstream would then act
 *    confidently on a summary nobody wrote.
 *
 * ---------------------------------------------------------------------------
 * HOW `choose` IS CONSTRAINED, AND WHAT IT DOES WHEN THAT FAILS
 * ---------------------------------------------------------------------------
 *
 * PROMPT, THEN VALIDATE, THEN ONE RETRY, THEN THROW. There is no model-side
 * grammar or tool-call schema available on this path, so the closed set is
 * enforced by reading the answer:
 *
 *   - The first non-empty line must BE one of the choices, after stripping list
 *     markers, bold, quotes and trailing punctuation. Everything after that line
 *     is `why`.
 *   - A miss costs ONE retry, which quotes the rejected answer back at the model.
 *   - A second miss THROWS, naming the closed set and what came back.
 *
 * WHAT WAS DELIBERATELY NOT DONE: scanning the whole answer for a choice that
 * appears somewhere in it. That reads as more forgiving and is the dangerous
 * option -- "definitely not urgent" contains exactly one of {urgent, quiet} and
 * would resolve, silently, to the opposite of what the model said. A first-line
 * match either hits or it does not, and its failure mode is loud.
 *
 * THE FAILURE MODE, STATED: two off-list answers fail the step. That is the
 * intended behaviour and not a gap. `choose` exists because one caller picks a
 * GRAPH EDGE from the answer (`ambient-watch.declared.ts:238-244`); returning
 * prose there, or guessing, takes a branch nobody chose while every artifact
 * still reads as if a decision was made. A failed step is visible. A wrong
 * branch is not.
 *
 * COST OF THE RETRY: up to two model turns and up to 2 x `timeoutMs` of wall
 * clock per `choose`. Both turns bank their own cost.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS CANNOT DO, SAID RATHER THAN HIDDEN
 * ---------------------------------------------------------------------------
 *
 * SPEND IS ONLY AS GOOD AS `getSessionStats().cost`. This reads that number and
 * does NOT estimate from token counts the way `judge-runner.ts#readUsage` does,
 * because inventing a figure for the owner's own ledger is worse than a gap he
 * can see. The consequence, stated rather than buried: a provider whose adapter
 * reports no cost banks zero, and a local model legitimately banks zero too, so
 * the two are indistinguishable from the ledger alone. Nothing warns, because a
 * warning would fire on every free local turn.
 *
 * `Llm.ask` and `Llm.choose` take no `AbortSignal` -- `define.ts` gives them a
 * prompt and `LlmOptions`, nothing else -- so a run-level abort cannot reach a
 * model call that is already in flight. The timeout is therefore the ONLY bound
 * on one -- which is what the generous default costs (see DEFAULT_LLM_TIMEOUT_MS).
 * Widening that means widening the interface, not patching it here.
 */

import { assertAgentHarness } from '../core/agent-access.js';
import { updateDailyCost } from '../core/cost-tracking.js';

/**
 * Ten minutes -- OWNER RULING 2026-09-26: local models are always slow, so give
 * them plenty. It was ninety seconds, and a real `priority-inbox` preview died on
 * that at `compose` (one drafting turn with the thread, 30 days of history and
 * the voice file in its prompt), then passed on the rerun.
 *
 * THE COST, STATED: a model call takes no `AbortSignal` (see the header), so
 * this is the only bound on one already in flight -- a genuinely wedged call now
 * holds its run for up to ten minutes before failing loudly. Still under an
 * agent step's fifteen, which is doing work with tools.
 */
export const DEFAULT_LLM_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The backend an automation reaches when nothing says otherwise.
 *
 * `pi`: the harness every unattended surface in this app runs on (the supervisor
 * and Live Assist build Pi sessions only).
 */
export const DEFAULT_LLM_BACKEND = 'pi';

/** Two attempts total. See the header for why a third would not help. */
const CHOOSE_ATTEMPTS = 2;

/** How much of a rejected answer is quoted back, in the retry and in the throw. */
const ANSWER_EXCERPT = 300;

/**
 * Build the `llm` capability for one run.
 *
 * @param {object} args
 * @param {string} [args.backend] - the declared backend; `llm:<backend>`
 * @param {string} args.dataRoot - where CONFIG and the Pi settings cascade live
 * @param {string} [args.memoryDir] - where the daily cost ledger lives
 * @param {(spec: object) => Promise<object>} [args.makeBackend] - test seam
 * @param {(usd: number) => Promise<void>} [args.bankCost] - test seam
 * @param {(message: string) => void} [args.log]
 * @returns {{backend: string, ask: Function, choose: Function}}
 */
export function createLlmRunner({
  backend = DEFAULT_LLM_BACKEND,
  dataRoot,
  memoryDir,
  makeBackend = defaultMakeBackend,
  bankCost = (usd) => updateDailyCost(usd, memoryDir),
  log = () => {},
}) {
  // VALIDATED AT CONSTRUCTION, not at the first call. The name is what the whole
  // declaration is keyed on, so `llm:py` must not reach a plan the owner
  // approves. Today every backend is an agent harness, which is what makes this
  // list the right one to check against -- `llm:<backend>` stays open-namespaced
  // in `define.ts` because that subtree cannot see this list.
  const name = assertAgentHarness(backend);

  async function ask(prompt, opts) {
    const { text } = await runTurn(prompt, opts);
    return text;
  }

  /**
   * @param {string} prompt
   * @param {readonly string[]} choices
   * @param {object} [opts]
   */
  async function choose(prompt, choices, opts) {
    const set = assertChoices(choices);
    let rejected = null;
    for (let attempt = 0; attempt < CHOOSE_ATTEMPTS; attempt += 1) {
      const { text } = await runTurn(buildChoicePrompt(prompt, set, rejected), opts);
      const parsed = parseChoice(text, set);
      if (parsed !== null) return parsed;
      rejected = text;
    }
    throw new Error(
      `llm.choose asked for one of [${set.join(', ')}] and did not get one in ` +
      `${CHOOSE_ATTEMPTS} attempts. Last answer: "${excerpt(rejected)}". Failing rather than ` +
      'guessing: a caller switches a graph edge on this, so a guess takes a branch nobody chose.',
    );
  }

  /** One turn, end to end. Every rule in the header lives here. */
  async function runTurn(prompt, opts) {
    if (typeof prompt !== 'string' || prompt.length === 0) {
      throw new Error('an llm call needs a non-empty prompt');
    }
    const timeoutMs = Number.isFinite(opts?.timeoutMs) ? opts.timeoutMs : DEFAULT_LLM_TIMEOUT_MS;
    const model = opts?.model ?? null;

    const b = await makeBackend({ backend: name, model, dataRoot });

    let text = '';
    let costUsd = 0;
    let turns = 0;
    let failure = null;
    const pending = [];

    // Settled by `agent_end`, an `error` event or the timeout -- whichever gets
    // there first. Idempotent, because more than one of them can.
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });

    const unsubscribe = b.subscribe((event) => {
      if (event.type === 'turn_end') {
        turns += 1;
        if (typeof event.text === 'string' && event.text.length > 0) text = event.text;
        const cost = typeof event.cost === 'number' ? event.cost : 0;
        if (cost > 0) {
          costUsd += cost;
          // BANKED NOW, not at the end, and never awaited inline: a slow ledger
          // write must not stall the event stream and a failed one must not
          // destroy work that already happened. Awaited in the `finally`, so the
          // call cannot return with a deposit still in flight.
          pending.push(
            Promise.resolve()
              .then(() => bankCost(cost))
              .catch((err) => log(`[llm] cost not recorded: ${err.message}`)),
          );
        }
        return;
      }
      if (event.type === 'error') {
        failure = new Error(event.error || 'the model provider reported an error');
        settle();
        return;
      }
      if (event.type === 'agent_end') settle();
    });

    let timer = null;
    try {
      // ARMED BEFORE THE SESSION IS BUILT. `getOrCreateSession` loads a model and
      // can hang on its own; a timeout that covered only `prompt()` would point
      // at the wrong half of the operation.
      timer = setTimeout(() => {
        // CANCEL, THEN FAIL -- `vision-reader.js`'s order. A timer that only
        // rejects leaves the model call running and billing.
        try { b.abort(); } catch (err) { log(`[llm] aborting a timed-out call failed: ${err.message}`); }
        failure = failure ?? new Error(`llm call timed out after ${timeoutMs}ms (llm:${name})`);
        settle();
      }, timeoutMs);

      // START AND PROMPT ARE ONE WORKER, and it never rejects on its own -- it
      // records into `failure` and settles. Awaiting `getOrCreateSession()`
      // directly instead looks equivalent and is not: when the timeout aborts a
      // session that is still STARTING, the backend rejects that call with its
      // own cancellation message, which then propagates as THE error and buries
      // the timeout the timer had already recorded. The operator reads "aborted
      // by the host" and goes looking for whoever aborted it. Caught red by
      // `a session that hangs while STARTING is still bounded`.
      //
      // AWAITING `prompt()` IS NOT AWAITING THE TURN either. `pi-backend.js#prompt`
      // awaits its loop; `claude-backend.js#prompt` ends at a stdin write and
      // every event arrives later. Completion is `agent_end`, and a prompt
      // REJECTION is a failure -- the same arrangement `automation-agent.js`,
      // `run-agent-turn.js`, `vision-reader.js` and `council-engine.js` use.
      const work = (async () => {
        try {
          await b.getOrCreateSession();
          await b.prompt({ text: prompt });
        } catch (err) {
          failure = failure ?? err;
          settle();
        }
      })();

      await done;
      // FAILURE FIRST, so a timeout is not itself made to wait on the abandoned
      // call it just aborted. On the clean path `work` is still awaited, which
      // is what surfaces a rejection that lands after the answer did.
      if (failure) throw failure;
      await work;
      if (failure) throw failure;
    } finally {
      if (timer) clearTimeout(timer);
      unsubscribe();
      await Promise.all(pending);
      await b.dispose();
    }

    const answer = text.trim();
    if (answer.length === 0) {
      throw new Error(
        `llm call (llm:${name}) returned no text. Failing rather than answering "": a step ` +
        'downstream would act confidently on a summary nobody wrote.',
      );
    }
    return { text: answer, costUsd, turns };
  }

  return { backend: name, ask, choose };
}

// ---------------------------------------------------------------------------
// The closed set
// ---------------------------------------------------------------------------

/**
 * Refuse a choice list that cannot decide anything, BEFORE a model is asked.
 *
 * Fewer than two choices is not a question. Two choices that normalise to the
 * same string cannot be told apart in an answer, so one of them could never be
 * returned -- which is a control that exists and is wrong rather than absent.
 */
export function assertChoices(choices) {
  if (!Array.isArray(choices) || choices.length < 2) {
    throw new Error('llm.choose needs at least two choices; one choice is not a decision');
  }
  for (const c of choices) {
    if (typeof c !== 'string' || c.trim().length === 0) {
      throw new Error(`llm.choose needs a non-empty string for every choice; got ${JSON.stringify(c)}`);
    }
  }
  const seen = new Map();
  for (const c of choices) {
    const key = normaliseAnswer(c);
    if (seen.has(key)) {
      throw new Error(
        `llm.choose was given "${seen.get(key)}" and "${c}", which are indistinguishable in an ` +
        'answer. One of them could never be returned.',
      );
    }
    seen.set(key, c);
  }
  return [...choices];
}

/**
 * What the model is asked. The choices are printed one per line for it to copy,
 * and a rejected answer is quoted back so the retry is not the same question.
 */
export function buildChoicePrompt(prompt, choices, rejected) {
  const retry = rejected === null || rejected === undefined
    ? ''
    : `\nYour previous answer was "${excerpt(rejected)}". That is not one of the options. ` +
      'Answer again, using one of the options exactly.\n';
  return `${prompt}

Answer with EXACTLY ONE of these options, copied exactly, on its own first line:
${choices.map((c) => `- ${c}`).join('\n')}

Then, on the lines after it, say briefly why. Do not put anything else on the
first line -- no punctuation, no explanation, no quotes.
${retry}`;
}

/**
 * Read a choice out of an answer, or answer `null`.
 *
 * FIRST LINE ONLY, on purpose. See the header: searching the whole answer for a
 * choice resolves "definitely not urgent" to `urgent`.
 *
 * @returns {{choice: string, why: string}|null}
 */
export function parseChoice(text, choices) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return null;
  const first = normaliseAnswer(lines[0]);
  const choice = choices.find((c) => normaliseAnswer(c) === first);
  if (choice === undefined) return null;
  // The CALLER'S spelling is returned, not the model's, so `{choice}` is a member
  // of `choices` by identity and a strict comparison at the call site holds.
  return { choice, why: lines.slice(1).join(' ').trim() };
}

/**
 * Strip the decoration a model puts around a one-word answer -- a bullet, bold,
 * quotes, a trailing period -- without touching what the word is.
 */
function normaliseAnswer(line) {
  return String(line)
    .replace(/^[-*>#\s]+/, '')
    .replace(/[`*_"']/g, '')
    .replace(/[.,:;!?]+$/, '')
    .trim()
    .toLowerCase();
}

function excerpt(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > ANSWER_EXCERPT ? `${flat.slice(0, ANSWER_EXCERPT)}...` : flat;
}

// ---------------------------------------------------------------------------
// The real backend
// ---------------------------------------------------------------------------

/**
 * A one-shot pi session with NO tools, adapted to the AgentBackend event shape.
 *
 * Collaborators are PARAMETERS for the same reason `automation-agent.js` takes
 * its own that way: every defect that file shipped lived in backend
 * construction, which is the seam a test that injects `makeBackend` wholesale
 * skips right over. Taking them as arguments is what makes "no shared tools
 * reached this session" assertable without a model.
 *
 * @param {{dataRoot: string, model: string|null}} spec
 * @param {{bootstrapAgentSession: Function, disposeAgentSession: Function, releaseShared?: () => Promise<void>}} deps
 */
export function makePiLlmBackend(
  { dataRoot, model },
  { bootstrapAgentSession, disposeAgentSession, releaseShared = async () => {} },
) {
  const subscribers = new Set();
  let session = null;
  let unsubFromSession = null;
  let turnText = '';
  // `getSessionStats()` is CUMULATIVE over the session, so banking it verbatim
  // on a second turn would bank the first one again.
  let bankedTotal = 0;

  const emit = (event) => { for (const handler of subscribers) handler(event); };

  const onSessionEvent = (event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
      const ame = event.assistantMessageEvent;
      turnText += (ame.textDelta || ame.delta || '');
      return;
    }
    if (event.type === 'turn_end') {
      const message = event.message;
      // A PROVIDER ERROR MUST NAME ITSELF. `vision-reader.js:179-181` records
      // what the alternative costs: reporting only "empty description" sent the
      // next debugger after the image pipeline when the real cause was an
      // upstream 429 the SDK had already retried three times.
      if (message?.stopReason === 'error') {
        emit({ type: 'error', error: message.errorMessage || 'the model provider reported an error' });
        return;
      }
      const fromMessage = (message?.content || [])
        .filter((b) => b && b.type === 'text')
        .map((b) => b.text || '')
        .join('');
      const text = (fromMessage || turnText).trim();
      turnText = '';
      emit({ type: 'turn_end', text, cost: turnCost() });
      return;
    }
    if (event.type === 'agent_end') emit({ type: 'agent_end' });
  };

  /** This turn's spend: the session total, less what has already been banked. */
  function turnCost() {
    const stats = session?.getSessionStats?.();
    const total = typeof stats?.cost === 'number' ? stats.cost : 0;
    const delta = total - bankedTotal;
    bankedTotal = total;
    return delta > 0 ? delta : 0;
  }

  return {
    name: 'pi',
    capabilities: { images: false, toolStreaming: false, nativeResume: false },

    async getOrCreateSession() {
      if (session) return;
      const bootstrapped = await bootstrapAgentSession(dataRoot, {
        sessionMode: 'create',
        logPrefix: '[Automation llm]',
        // BOTH SWITCHES, and they do different jobs. See rule 1 in the header:
        // `tools: []` alone still hands this session `memory_write` and
        // `create_task`, and a summariser given a document and a writer is the
        // exact shape that wrote into the owner's ledger on 2026-07-30.
        tools: [],
        sharedTools: false,
        // One model turn needs no recalled memory, and fetching it is a memory
        // search that starts the memory host in whatever process runs this.
        memoryContext: false,
        // Tier 1 of `resolveDefaultModel`'s cascade, which
        // `bootstrapAgentSession` calls. Null means the app's own default --
        // resolved there, never here.
        modelSpec: model,
      });
      session = bootstrapped.session;
      unsubFromSession = session.subscribe(onSessionEvent);
    },

    async prompt({ text }) {
      await this.getOrCreateSession();
      await session.prompt(text);
    },

    subscribe(handler) {
      subscribers.add(handler);
      return () => subscribers.delete(handler);
    },

    abort() {
      try { session?.abort?.(); } catch { /* already finished */ }
    },

    async setModel() { /* the model is fixed at construction for a one-shot turn */ },
    getMessageHistory() { return []; },
    seedTranscript() { /* a one-shot turn has no transcript to seed */ },
    async resume() { /* nothing is resumable: one turn, one session */ },

    async dispose() {
      if (unsubFromSession) {
        try { unsubFromSession(); } catch { /* already gone */ }
        unsubFromSession = null;
      }
      subscribers.clear();
      const finished = session;
      session = null;
      // NEVER a bare `session.dispose()`: that skips `session_shutdown` and
      // leaves extension timers pinning the event loop open, which is the rule
      // `scripts/core/AGENTS.md` states and every other spawn site follows.
      if (finished) await disposeAgentSession(finished);
      // AND the shared singletons this process may hold, so a supervisor can
      // exit. Injected, and a no-op in the dashboard: see sharedReleaseFor.
      await releaseShared();
    },
  };
}

/**
 * What a pi backend's `dispose` releases, by this process's memory index role.
 * The dashboard (`writer-host`) runs this runner in-process for chat titles, and
 * there the shared index IS the dashboard's memory host: shutting it down after
 * every title made the next chat turn pay a cold start and skip its memory
 * context ("graphSearch exceeded 3000ms", 2026-11-08). Only the dashboard's own
 * shutdown may stop it. Any other process releases it so it can exit.
 * @param {'writer-host'|'reader'} role
 * @param {() => Promise<void>} shutdownSharedMemoryIndex
 * @returns {() => Promise<void>}
 */
export function sharedReleaseFor(role, shutdownSharedMemoryIndex) {
  return role === 'writer-host' ? async () => {} : shutdownSharedMemoryIndex;
}

/**
 * The real backend, chosen by name.
 *
 * Imported lazily and per call for the reason `automation-agent.js` gives: these
 * pull in a large dependency tree that an automation with no llm call has no use
 * for, and the supervisor spawns once per task.
 *
 * FAIL FAST ON AN UNIMPLEMENTED BACKEND. `llm:<backend>` is open-namespaced so a
 * name can be declared before it exists; what must not happen is that it runs on
 * something else.
 */
async function defaultMakeBackend({ backend, model, dataRoot }) {
  if (backend !== 'pi') {
    throw new Error(
      `llm backend "${backend}" has no implementation. Only "pi" does today; adding one is a ` +
      'backend module plus a branch here, exactly as an agent harness is.',
    );
  }
  const [{ bootstrapAgentSession }, { disposeAgentSession }, { shutdownSharedMemoryIndex, getMemoryIndexRole }] =
    await Promise.all([
      import('../dashboard/server/lib/agent-bootstrap.js'),
      import('../core/pi-sdk-adapter.js'),
      import('../dashboard/server/lib/memory-index-singleton.js'),
    ]);
  return makePiLlmBackend(
    { dataRoot, model },
    { bootstrapAgentSession, disposeAgentSession, releaseShared: sharedReleaseFor(getMemoryIndexRole(), shutdownSharedMemoryIndex) },
  );
}
