/**
 * fleet-updates.js -- news about other agents' chats, delivered INTO the General
 * Manager's chat (plan docs/plans/2026-10-21-general-manager.md, step A5).
 *
 * Driven by the chat-activity change event (index.js `chatActivityEvents`), never by
 * a poll: on each change it diffs the activity snapshot against the last one and
 * records three things per chat key:
 *   - `error`    the chat's state became `error`;
 *   - `finished` it was running and is no longer running, queued or errored (a
 *                finished turn and a stopped one look the same here, so the note
 *                says "stopped running");
 *   - `asks`     a `finished` whose last message is the assistant's and ends with a
 *                question mark -- the fleet view's needs-you sign, judged at the
 *                moment the turn ends instead of after 10 quiet minutes.
 * A chat that starts running again drops its pending news (it is moving on) and
 * re-arms the dedupe below.
 *
 * BATCHED: the first event arms one timer (BATCH_MS); at its end ONE note is built
 * and delivered to the ACTIVE General Manager chat only (lib/general-manager.js#
 * activeGeneralManagerChatId; a duplicate GM chat gets nothing, so it can never double
 * the cost) through the OWNER OUTBOX (lib/owner-outbox.js), tagged FLEET_UPDATE_TAG. The
 * note is a `decision` when any line is an error, asks the owner, is a FAILED run or
 * worker, or is a watchdog flag: the outbox then PROMPTS the GM (`deliver` waits until
 * the GM chat's running turn has ended, MainChatPool#deliver, so a note never lands
 * mid-reply) and the GM replies in two sentences. Any other note is `info`: it lands in
 * the GM transcript with no turn, so it is never spoken. The outbox REFUSES text over
 * 100 words, so the note is built to fit: lines are ranked (errors, asks, FAILED, flags,
 * then the rest) and what does not fit is cut as "... and N more not shown". While a delivery is still in flight (the GM is busy, or answering the last
 * note) the next batch waits for it, so notes never stack into back-to-back turns.
 * DEDUPED per chat key + kind of news: the same news about the same chat is not
 * sent twice until that chat runs again.
 * OFF when no General Manager chat exists: the pending news is dropped at the end of
 * the batch, and nothing reads a chat or prompts a model.
 * NEVER about the active GM chat itself (its own replies would otherwise report themselves).
 *
 * BACKGROUND RUNS (2026-10-25): the supervisor reports every finished task, prompt and
 * automation run (supervisor.js#processTask -> POST /api/fleet/task-finished ->
 * `taskFinished`). They ride the SAME batch, note and delivery as chat news, in their
 * own section. Quiet rule: a run that Completed with no summary and no cost (an empty
 * heartbeat) is not news, nor is one whose summary is exactly `SILENT` (it chose to stay
 * quiet, cost or not); a Failed run always is. Several runs of one task inside a
 * batch report only the latest. Dropped, not replayed, while no GM chat exists -- and NAMED in
 * the log when that happens. `taskFinished` answers with a promise of what became of the
 * run's note ('quiet', 'told', 'no-manager', 'failed'), settled when the batch is out, so the
 * run outbox (core/run-outbox.js) keeps the report on disk until then: a restart inside the
 * batch minute leaves a `.claimed` file the next boot names, not a silent loss. Still best
 * effort by design: a line can be cut by the 100-word cap, and an earlier run of the same
 * task in one batch is replaced by the later one.
 *
 * WORKERS (2026-11-03): a thread, ralph loop, council or subagent that ended or waits
 * on someone (lib/worker-events.js) joins the batch through `workerFinished`, in its own
 * section; the same handle with the same status twice in a batch reports once (latest
 * wins). The progress watchdog's flags join through `workerFlag`, in a section of their
 * own: it raises `looping` and `silent`; `burning` is accepted but no producer exists yet.
 */
import { chatKey } from './chat-activity.js';
import { ChatNotFoundError, GENERAL_PROJECT_ID } from './chat-kinds.js';
import { asksOwner } from './fleet-view.js';
import { OWNER_WORD_CAP, wordCount } from './owner-outbox.js';

export const FLEET_UPDATE_TAG = '[Fleet update]';
/** A run's whole summary when it chose to say nothing (one bullet, `- SILENT`). */
export const SILENT_SUMMARY = 'SILENT';
export const FLEET_UPDATE_BATCH_MS = 60 * 1000;
const EXCERPT_MAX = 160;
const RUN_EXCERPT_MAX = 400;
export const WORKER_FLAGS = Object.freeze(['looping', 'silent', 'burning']);

/** Section order in the note; the first one printed carries the "as of" stamp. */
const SECTIONS = [
  { id: 'chats', title: 'Chats that changed' },
  { id: 'runs', title: 'Background runs that finished' },
  { id: 'workers', title: 'Workers that finished' },
  { id: 'stuck', title: 'Workers that may be stuck' },
];
/** Which lines survive the word cap first: lower is kept first. Up to `flag` is a decision. */
const RANK = { error: 0, asks: 1, failed: 2, flag: 3, rest: 4 };

const oneLine = (text) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > EXCERPT_MAX ? `...${t.slice(-(EXCERPT_MAX - 3))}` : t;
};

/** Local HH:MM. */
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

/** The start of `text` on one line, cut at RUN_EXCERPT_MAX. */
const runExcerpt = (text) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > RUN_EXCERPT_MAX ? `${t.slice(0, RUN_EXCERPT_MAX - 3)}...` : t;
};

const splitKey = (key) => {
  const i = key.indexOf('/');
  return { projectId: key.slice(0, i), chatId: key.slice(i + 1) };
};

/**
 * @param {object} deps
 * @param {() => {chats: Record<string, {state: string, errorText?: string|null}>}} deps.snapshot
 *   the live chat-activity snapshot (index.js chatActivitySnapshot)
 * @param {Record<string, {info: Function, tail: Function}>} deps.kinds
 *   the chat-kind adapters by kind (lib/chat-kinds.js), read for names and last messages
 * @param {{tell: Function}} deps.outbox where the note goes (lib/owner-outbox.js#createGmOutbox)
 * @param {() => Promise<string|null>} deps.managerChatId the active General Manager
 *   chat, null when none (lib/general-manager.js#activeGeneralManagerChatId)
 * @param {() => number} [deps.now]
 * @param {number} [deps.batchMs]
 * @param {(msg: string, err: Error) => void} [deps.onError]
 */
export function createFleetUpdates({
  snapshot, kinds, outbox, managerChatId, now = Date.now, batchMs = FLEET_UPDATE_BATCH_MS,
  onError = (msg, err) => console.error(`[FleetUpdates] ${msg}:`, err.message),
} = {}) {
  if (typeof snapshot !== 'function') throw new Error('createFleetUpdates requires { snapshot } (a chat-activity snapshot function)');
  if (!kinds?.general?.info) throw new Error('createFleetUpdates requires { kinds } with the general adapter (lib/chat-kinds.js)');
  if (typeof outbox?.tell !== 'function') throw new Error('createFleetUpdates requires { outbox } (lib/owner-outbox.js)');
  if (typeof managerChatId !== 'function') throw new Error('createFleetUpdates requires { managerChatId } (lib/general-manager.js)');

  let prev = { ...snapshot().chats };
  /** key -> { news: 'error'|'finished', errorText } */
  const pending = new Map();
  /** key -> the last news sent about it (dedupe) */
  const sent = new Map();
  /** task name -> the latest finished-run record in this batch */
  const runs = new Map();
  /** One resolver per `taskFinished` call waiting on this batch's note. */
  let runWaiters = [];
  /** handle + status -> the latest worker-finished item in this batch */
  const workers = new Map();
  /** handle + flag -> the latest watchdog flag in this batch */
  const flags = new Map();
  let timer = null;
  let inFlight = null;

  const arm = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush().catch((err) => onError('a fleet update failed', err));
    }, batchMs);
    timer.unref?.();
  };

  /** Call on every chat-activity change. Cheap: an in-memory diff, no I/O. */
  function observe() {
    const cur = snapshot().chats;
    for (const key of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
      const was = prev[key]?.state ?? 'idle';
      const is = cur[key]?.state ?? 'idle';
      if (was === is) continue;
      if (is === 'running' || is === 'queued') {
        pending.delete(key);
        sent.delete(key);
        continue;
      }
      let news = null;
      if (is === 'error') news = 'error';
      else if (was === 'running') news = 'finished';
      if (!news || sent.get(key) === news) continue;
      pending.set(key, { news, errorText: cur[key]?.errorText ?? null });
      arm();
    }
    prev = { ...cur };
  }

  /**
   * A background run finished (supervisor.js#processTask). Quiet runs are dropped here.
   * @param {{name: string, status: string, summary: string[], failureReason: string|null,
   *   costUsd: number, outputDir: string, agentName?: string}} run  agentName: set by an
   *   agent wake-up run (its `# Agent:` name); its summary is the agent's one suggestion
   * @returns {Promise<'quiet'|'told'|'no-manager'|'failed'>} what became of the run's note,
   *   settled when its batch is out (never rejects; never settles if the server stops first)
   */
  function taskFinished(run) {
    // A run that DECIDED to stay silent (summary exactly SILENT_SUMMARY -- the GM heartbeat,
    // docs/plans/2026-11-03-gm-heartbeat.md) is quiet even though it cost a model call.
    const silent = run.summary.length === 1 && run.summary[0].trim() === SILENT_SUMMARY;
    const quiet = run.status !== 'Failed' && (silent || (run.summary.length === 0 && !(run.costUsd > 0)));
    if (quiet) return Promise.resolve('quiet');
    runs.set(run.name, run);
    arm();
    return new Promise((resolve) => { runWaiters.push(resolve); });
  }

  /**
   * A worker (thread, ralph loop, council, subagent) ended or waits on someone
   * (lib/worker-events.js). Arrow-bound: `onWorkerFinished(fleetUpdates.workerFinished)`.
   * @param {{kind: string, name: string, handle: string, status: string, detail?: string}} item
   */
  const workerFinished = (item) => {
    if (typeof item?.handle !== 'string' || !item.handle || typeof item.status !== 'string' || !item.status) {
      throw new Error(`workerFinished needs { handle, status }, got ${JSON.stringify(item)}`);
    }
    workers.set(`${item.handle}\0${item.status}`, item);
    arm();
  };

  /**
   * The progress watchdog flagged a running worker.
   * @param {{handle: string, flag: 'looping'|'silent'|'burning', detail?: string}} item
   */
  const workerFlag = (item) => {
    if (typeof item?.handle !== 'string' || !item.handle) throw new Error(`workerFlag needs a handle, got ${JSON.stringify(item)}`);
    if (!WORKER_FLAGS.includes(item.flag)) throw new Error(`workerFlag flag must be one of ${WORKER_FLAGS.join('|')}, got ${JSON.stringify(item.flag)}`);
    flags.set(`${item.handle}\0${item.flag}`, item);
    arm();
  };

  /** One line of the runs section. */
  function runLine({ name, status, summary, failureReason, outputDir, agentName }) {
    // An agent's wake-up (supervisor/agent-wake-run.js) that said something is ONE line, in its own voice.
    if (agentName && status !== 'Failed') return `- ${agentName}: ${summary.join(' ').replace(/\s+/g, ' ').trim() || '(no answer)'}`;
    const label = name.replace(/\.md$/, '');
    const detail = runExcerpt(status === 'Failed' ? (failureReason || summary.join(' ')) : summary.join(' '));
    return `- ${status === 'Failed' ? 'FAILED' : 'finished'}: "${label}"${detail ? ` -- ${detail}` : ''} [output: ${outputDir}]`;
  }

  /** One line of the workers section. */
  function workerLine({ kind, name, handle, status, detail }) {
    const text = oneLine(detail ?? '');
    return `- ${status === 'failed' ? 'FAILED' : status.replace(/_/g, ' ')}: ${kind} "${name}"${text ? ` -- ${text}` : ''} [${handle}]`;
  }

  /** One line of the stuck section. */
  function flagLine({ handle, flag, detail }) {
    const text = oneLine(detail ?? '');
    return `- may be stuck (${flag}): ${handle}${text ? ` -- ${text}` : ''}`;
  }

  /** The chat a key names, through whichever adapter owns it; null when none does (deleted). */
  function find(key) {
    const ref = splitKey(key);
    for (const [kind, adapter] of Object.entries(kinds)) {
      try {
        return { kind, adapter, ref, info: adapter.info(ref) };
      } catch (err) {
        if (!(err instanceof ChatNotFoundError)) throw err;
      }
    }
    return null;
  }

  /** One line of the note as `{text, rank}`; null to leave the chat out. */
  function line(key, { news, errorText }) {
    const chat = find(key);
    if (!chat || chat.info.archived) return null;
    const { kind, adapter, ref, info } = chat;
    const handle = `${kind}/${ref.projectId}/${ref.chatId}`;
    const name = `${info.projectName} / "${info.title || 'untitled'}"`;
    if (news === 'error') return { text: `- errored: ${name}${errorText ? ` -- ${oneLine(errorText)}` : ''} [${handle}]`, rank: RANK.error };
    const last = adapter.tail(ref, { last: 1, maxChars: EXCERPT_MAX, keepEnd: true }).messages.at(-1);
    return asksOwner(last)
      ? { text: `- stopped running and asks the owner: ${name} -- "${oneLine(last.content)}" [${handle}]`, rank: RANK.asks }
      : { text: `- stopped running: ${name} [${handle}]`, rank: RANK.rest };
  }

  /** The note for `entries` (`{section, text, rank}`) plus a cut-off footer for `omitted`. */
  function render(entries, omitted) {
    const asOf = `(as of ${clock(now())})`;
    const parts = [];
    for (const { id, title } of SECTIONS) {
      const mine = entries.filter((e) => e.section === id);
      if (!mine.length) continue;
      if (parts.length) parts.push('');
      parts.push(`${title}${parts.length ? '' : ` ${asOf}`}:`, ...mine.map((e) => e.text));
    }
    if (omitted) parts.push('', `... and ${omitted} more not shown (fleet overview, task, thread status)`);
    return parts.join('\n');
  }

  /**
   * The note text for `ranked` entries (most important first), at most OWNER_WORD_CAP
   * words: whole lines while they fit, the rest cut. A first line that alone is too long
   * is cut to fit rather than dropped.
   */
  function fit(ranked) {
    const note = (kept) => render(kept, ranked.length - kept.length);
    const fits = (kept) => wordCount(note(kept)) <= OWNER_WORD_CAP;
    let n = 0;
    while (n < ranked.length && fits(ranked.slice(0, n + 1))) n++;
    if (n > 0) return note(ranked.slice(0, n));
    const tokens = ranked[0].text.split(/\s+/);
    while (tokens.length > 1) {
      tokens.pop();
      const cut = [{ ...ranked[0], text: `${tokens.join(' ')} ...` }];
      if (fits(cut)) return note(cut);
    }
    throw new Error(`a fleet update line cannot fit ${OWNER_WORD_CAP} words: ${ranked[0].text.slice(0, 80)}`);
  }

  /** End of a batch: build ONE note and deliver it to the active GM chat. */
  async function flush() {
    if (pending.size === 0 && runs.size === 0 && workers.size === 0 && flags.size === 0) return;
    if (inFlight) { arm(); return; } // the GM is still on the last note: this batch waits
    const manager = await managerChatId();
    const batch = [...pending];
    const finished = [...runs.values()];
    const ended = [...workers.values()];
    const flagged = [...flags.values()];
    pending.clear();
    runs.clear();
    workers.clear();
    flags.clear();
    const waiters = runWaiters;
    runWaiters = [];
    const runsDone = (how) => { for (const resolve of waiters) resolve(how); };
    if (!manager) { // off: nobody to tell
      if (finished.length) onError(`${finished.length} finished run(s) NOT told`, new Error(`no General Manager chat exists (${finished.map((r) => r.name).join(', ')})`));
      runsDone('no-manager');
      return;
    }
    const managerKey = chatKey(GENERAL_PROJECT_ID, manager);
    const entries = [];
    for (const [key, item] of batch) {
      if (key === managerKey) continue;
      const entry = line(key, item);
      if (!entry) continue;
      entries.push({ section: 'chats', ...entry });
      sent.set(key, item.news);
    }
    for (const run of finished) entries.push({ section: 'runs', text: runLine(run), rank: run.status === 'Failed' ? RANK.failed : RANK.rest });
    for (const w of ended) entries.push({ section: 'workers', text: workerLine(w), rank: w.status === 'failed' ? RANK.failed : RANK.rest });
    for (const f of flagged) entries.push({ section: 'stuck', text: flagLine(f), rank: RANK.flag });
    if (entries.length === 0) { runsDone('told'); return; }
    // Array#sort is stable: lines of one rank keep the order they arrived in.
    const ranked = [...entries].sort((a, b) => a.rank - b.rank);
    const kind = ranked[0].rank <= RANK.flag ? 'decision' : 'info';
    inFlight = outbox.tell({ kind, text: fit(ranked) })
      .then(() => runsDone('told'), (err) => { onError(`delivery to General Manager chat ${manager} failed`, err); runsDone('failed'); })
      .finally(() => { inFlight = null; });
  }

  return {
    observe,
    taskFinished,
    workerFinished,
    workerFlag,
    /** Run the end of the batch now (tests; the timer calls the same thing). */
    flush,
    /** Resolves when the deliveries in flight settle (tests). */
    settled: () => inFlight ?? Promise.resolve(),
    stop() { if (timer) clearTimeout(timer); timer = null; pending.clear(); runs.clear(); workers.clear(); flags.clear(); },
  };
}
