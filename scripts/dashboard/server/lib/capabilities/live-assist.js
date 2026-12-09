/**
 * capabilities/live-assist.js -- the `live_assist` capability module.
 *
 * Frozen shape: docs/plans/2026-09-28-chat-capabilities.md section 6.1 (module),
 * 6.2 (client-action cards), 6.6 (JobSnapshot). Every read below is a thin call
 * through `ctx.api` onto the EXISTING `/api/live-assist` router
 * (`routes/realtime/live-assist.js`, backed by `lib/live-assist-session.js`).
 *
 * WHY `open` HAS NO REAL `run()`, and a bigger gap than recording's: live assist
 * has NO REST ROUTE THAT CREATES A SESSION AT ALL. A session is created only by
 * a browser tab opening the `/ws/live-assist` socket and sending `start_session`
 * (`ws/live-assist-handler.js`). `LiveAssistSession` writes its file under
 * `LIVE-ASSIST-SESSIONS/*.json` when it is created and again on every change
 * (`_save()`), so `list`/`get` and the job card see it, and its action cards,
 * while it runs (journey J5, 2026-09-28). So `open`, like recording's
 * `start`, must be diverted by the registry into a client-action card rather
 * than run: the browser navigates to `/live-assist?agent=...` (plan 6.7), opens
 * the socket itself and reports the session id back once it receives
 * `session_started`, via `POST /api/capabilities/cards/:id/started`.
 *
 * THIS IS CALLED OUT AS A PLAN GAP, not resolved here: unlike recording (whose
 * capture is at least addressable and stoppable over HTTP once created), a
 * live-assist session has NO REST way to stop, rename or otherwise act on it
 * from outside its own browser tab -- everything but read-after-the-fact goes
 * through the WebSocket. That is why this module declares only `open`, `list`
 * and `get` (matching the task's action list exactly) and why `job.snapshot`
 * below reports empty `controls`: there is no server-side action to offer.
 *
 * HOW THE REGISTRY IS EXPECTED TO TELL `open` APART FROM AN ORDINARY WRITE
 * ACTION: same convention as recording.js -- the action name is the verb
 * prefix of `clientAction.type` up to its first underscore
 * (`'open_live_assist'` -> action `open`). See recording.js's header for the
 * fuller rationale; it is not repeated per-module here.
 */
import path from 'path';

function requireId(params) {
  const id = params?.id;
  if (typeof id !== 'string' || !id) {
    throw new Error('id is required');
  }
  return id;
}

function clampLimit(value, def, max) {
  const n = Number.isInteger(value) ? value : def;
  return Math.min(Math.max(n, 1), max);
}

function formatDuration(sec) {
  const total = Math.max(0, Math.round(sec ?? 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

/** One line for the `list` action's summary text, from `listSessions()`'s
 *  metadata-only shape (id, label, status, duration, totalChunks, totalCards). */
function describeSessionRow(row) {
  return `- ${row.id} (${row.agentName}, ${row.status}, ${formatDuration(row.duration)}, `
    + `${row.totalCards} card(s))${row.label ? ` -- ${row.label}` : ''}`;
}

/**
 * The run a session is currently on, mirroring `LiveAssistSession.getCurrentRun`
 * over the plain JSON `GET /api/live-assist/sessions/:id` already returned --
 * there is no route that answers "just the current run", and this is a two-line
 * accessor over data already fetched, not a re-implementation of a route.
 */
function currentRun(session) {
  return session.runs.find((r) => r.runId === session.currentRunId)
    || session.runs[session.runs.length - 1];
}

/** `/live-assist` -> `open` action, live-assist.js's static page, unlike
 *  recording's per-id link: `LiveAssistPage.tsx` is one page with no history
 *  browser -- a finished session is read from `GET /sessions/:id`, not routed
 *  to by id. */
const LIVE_ASSIST_PAGE = '/live-assist';

const OPEN_ACTION = {
  risk: 'write',
  summary: 'Open live assist with a chosen agent (shown as a one-tap client-action card).',
  params: {
    type: 'object',
    properties: { agent: { type: 'string' } },
    additionalProperties: false,
  },
  describe: (params) => (params?.agent ? `Open live assist with ${params.agent}` : 'Open live assist'),
  run: async () => {
    throw new Error(
      'live_assist.open creates no server state and must never be run directly: '
      + 'a session exists only inside a browser tab\'s WebSocket connection until '
      + 'that tab stops it. The registry must recognize this capability\'s '
      + 'clientAction and turn this action into a client_action card instead of '
      + 'calling run() (plan 2026-09-28-chat-capabilities.md, 6.2). The browser '
      + 'opens /live-assist, starts the session over its own socket, and reports '
      + 'the session id back once it receives session_started, via '
      + 'POST /api/capabilities/cards/:id/started.',
    );
  },
};

const LIST_ACTION = {
  risk: 'read',
  summary: 'List recent live-assist sessions.',
  params: {
    type: 'object',
    properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
    additionalProperties: false,
  },
  run: async (params, ctx) => {
    const limit = clampLimit(params?.limit, 10, 50);
    const { sessions } = await ctx.api('GET', '/api/live-assist/sessions');
    if (!sessions.length) return { text: 'No live-assist sessions yet.' };
    const shown = sessions.slice(0, limit);
    const lines = shown.map(describeSessionRow).join('\n');
    return { text: `${sessions.length} session(s), showing ${shown.length}:\n${lines}` };
  },
};

const GET_ACTION = {
  risk: 'read',
  summary: 'Read one live-assist session and its most recent action cards.',
  params: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  },
  run: async (params, ctx) => {
    const id = requireId(params);
    const session = await ctx.api('GET', `/api/live-assist/sessions/${id}`);
    const run = currentRun(session);
    const cardLines = (run?.cards || []).slice(-10)
      .map((c) => `- ${c.title}: ${c.summary || (c.fullContent || '').slice(0, 200)}`)
      .join('\n');
    const status = `${id}: ${session.status} (${session.config?.agentName || 'custom'}), `
      + `${session.runs.length} run(s), ${run?.stats?.totalChunks ?? 0} chunk(s), `
      + `${run?.stats?.totalCards ?? 0} card(s)`;
    return { text: cardLines ? `${status}\nRecent cards:\n${cardLines}` : `${status}\nNo cards yet.` };
  },
};

/**
 * The live card's data (plan 6.6).
 *
 * STATUS MAPPING. `LiveAssistSession` has three real statuses -- `active`,
 * `paused`, `stopped` -- against a `JobSnapshot.status` enum that has none of
 * those names. `active` -> `working`, `stopped` -> `completed` (the task's
 * "ended" is this repo's `stopped`); `paused` is mapped to `working` too, with
 * `progress.label: 'paused'` carrying the distinction, because `input_required`
 * would claim the agent is waiting on the user's ANSWER, and pausing here is
 * the user halting the pipeline, not the agent asking a question. There is no
 * `failed` mapping: nothing in `live-assist-session.js` records a session-level
 * failure (`processChunk` catches its own errors into a `chunk_noop` + `error`
 * event and keeps going).
 */
async function snapshot(id, ctx) {
  const session = await ctx.api('GET', `/api/live-assist/sessions/${id}`);
  const run = currentRun(session);
  const status = session.status === 'stopped' ? 'completed' : 'working';

  return {
    capability: 'live_assist',
    id,
    title: session.label || session.config?.agentName || 'Live assist',
    status,
    startedAt: session.createdAt,
    endedAt: session.endedAt || undefined,
    // The card prints "label: done", so the number is what the label names.
    progress: {
      done: run?.stats?.totalCards ?? 0,
      label: session.status === 'paused' ? 'paused (cards)' : 'cards',
    },
    feed: (run?.cards || [])
      .map((c) => ({
        ts: new Date(c.timestamp).getTime(),
        who: 'card',
        text: `${c.title}: ${c.summary || c.fullContent || ''}`.slice(0, 2000),
      }))
      .slice(-50),
    // No REST route acts on a session from outside its own browser tab -- see
    // the module header. Offering a `stop` control here would show a button
    // that has nothing to call.
    controls: [],
    page: LIVE_ASSIST_PAGE,
  };
}

/**
 * Absolute paths to watch. Sessions are ONE FILE EACH in a flat directory
 * (`LIVE-ASSIST-SESSIONS/<date>_<time>_<agent>.json`, live-assist-session.js),
 * not one directory per session, and the id -> filename mapping is not known
 * without reading every file (`loadSession` scans them all). Watching the
 * whole directory is the closest available approximation to "the session's
 * directory" and is what actually changes on every save.
 */
function watch(id, ctx) {
  return [path.join(ctx.dataRoot, 'LIVE-ASSIST-SESSIONS')];
}

export default {
  id: 'live_assist',
  title: 'Live assist',
  description: 'Open a live-assist session with a chosen agent and watch its findings.',
  page: () => LIVE_ASSIST_PAGE,
  actions: {
    open: OPEN_ACTION,
    list: LIST_ACTION,
    get: GET_ACTION,
  },
  job: { snapshot, watch },
  clientAction: { type: 'open_live_assist', label: 'Open live assist' },
};
