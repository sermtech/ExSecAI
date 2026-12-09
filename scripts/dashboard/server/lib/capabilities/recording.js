/**
 * capabilities/recording.js -- the `recording` capability module.
 *
 * Frozen shape: docs/plans/2026-09-28-chat-capabilities.md section 6.1 (module),
 * 6.2 (client-action cards), 6.6 (JobSnapshot). This module is registered by
 * `capabilities/index.js` (built separately); it owns no HTTP, no card store and
 * no stream-hub wiring of its own -- every read/write below is a thin call
 * through `ctx.api` onto the EXISTING `/api/captures` router
 * (`routes/content/captures.js`, backed by `lib/capture-store.js` and
 * `lib/capture-summary.js`). Nothing here re-parses `capture.json` or a
 * transcript file directly; the summary row and the transcript endpoint already
 * compute everything this module needs (duration, lag, transcript rows), and a
 * second copy of that arithmetic is exactly how the two would drift apart.
 *
 * WHY `start` HAS NO REAL `run()`. Recording is a CLIENT-ACTION capability
 * (plan 6.2/6.7): a capture cannot be created from the server at all --
 * `createCapture` requires a `deviceId`/`deviceName` that only exist in the
 * browser's device registry, and starting one also needs `getUserMedia`, which
 * has no server-side equivalent. So `start` produces no server state; the
 * registry must recognize it and create a CLIENT-ACTION CARD instead of running
 * it (plan 6.2: "client-action capability start: creates a client-action card").
 *
 * HOW THE REGISTRY IS EXPECTED TO TELL THE TWO APART (documented here because
 * `capabilities/index.js` had not been written yet when this module was): the
 * action name matches the verb prefix of `clientAction.type` up to its first
 * underscore -- `'start_recording'` -> action `start`. A capability with a
 * `clientAction` field is a client-action capability, and invoking that ONE
 * named action must divert to a client-action card without calling its `run`.
 * `run` below still exists and THROWS on purpose (fail fast, per this repo's
 * standing rule): if the registry ever calls it directly, that is a wiring bug
 * in the registry, and a thrown error naming the problem is far better than a
 * silent no-op that looks like a working "start" button.
 *
 * The browser's actual sequence (Layout.tsx's `toggleCapture` /
 * `useCaptureRecorder`, unchanged by this module): the user taps the
 * client-action card -> the browser calls the EXISTING `POST /api/captures` to
 * create the capture and begins uploading chunks -> the browser reports the new
 * capture id back with `POST /api/capabilities/cards/:id/started {jobId}` (plan
 * 6.2), which is what turns the card into a live job card.
 */
import path from 'path';

/** Require a non-empty string `id` param. Fails fast on a malformed call. */
function requireId(params) {
  const id = params?.id;
  if (typeof id !== 'string' || !id) {
    throw new Error('id is required');
  }
  return id;
}

/** Clamp a requested list `limit` into [1, max], defaulting when absent/invalid. */
function clampLimit(value, def, max) {
  const n = Number.isInteger(value) ? value : def;
  return Math.min(Math.max(n, 1), max);
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round((ms ?? 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

/** One line for the `list` action's summary text. */
function describeCaptureRow(row) {
  const state = row.live ? 'recording' : 'ended';
  const lag = row.lagMs > 0 ? `, ${formatDuration(row.lagMs)} untranscribed` : '';
  const title = row.title ? ` -- ${row.title}` : '';
  return `- ${row.id} (${row.deviceName}, ${state}, ${formatDuration(row.durationMs)}${lag})${title}`;
}

/**
 * The summary row for one capture, from the SAME payload the `captures` stream
 * topic and the Captures inbox use (`GET /api/captures` -> `summarizeCaptures`).
 * Fetching the whole list to find one row is deliberately simple: capture counts
 * in this app are small, and it avoids a second read shape (the full record)
 * that would need its own duration/lag arithmetic.
 *
 * Throws when `id` is not a live/known capture -- there is no dedicated
 * not-found status from the list endpoint itself, so the check happens here.
 */
async function findCaptureRow(id, ctx) {
  const rows = await ctx.api('GET', '/api/captures');
  const row = rows.find((r) => r.id === id);
  if (!row) throw new Error(`capture not found: ${id}`);
  return row;
}

/**
 * The merged transcript, mapped to a small feed shape.
 *
 * `startedAtMs` converts each row's capture-relative `t0` into an absolute
 * epoch ms, because a job feed is compared across capabilities that all use
 * wall-clock time (task log lines, council seat messages) -- a bare offset
 * would read as if the capture always started at time zero.
 *
 * A failed transcription window (`row.failed`, capture-transcriber.js) carries
 * empty text and a stored error; it is surfaced as a placeholder line rather
 * than silently dropped, because a hole in the transcript that never shows up
 * in the feed reads as "nothing was said" instead of "the model failed here".
 */
function toFeedRows(rows, startedAtMs) {
  return rows
    .filter((r) => (r.text && r.text.trim()) || r.failed)
    .map((r) => ({
      ts: (startedAtMs ?? 0) + (r.t0 ?? 0),
      who: r.lane,
      text: (r.failed ? '[transcription failed for this window]' : r.text || '').slice(0, 2000),
    }));
}

/** `/captures` has no per-id route today (App.tsx mounts it bare) -- see the
 *  module-level note in `page()` below for why this is a query param. */
function capturesPage(id) {
  return `/captures?open=${encodeURIComponent(id)}`;
}

const START_ACTION = {
  risk: 'write',
  summary: 'Start a new recording (shown to the user as a one-tap client-action card).',
  params: {
    type: 'object',
    properties: { label: { type: 'string', maxLength: 200 } },
    additionalProperties: false,
  },
  describe: (params) => (params?.label ? `Start recording: ${params.label}` : 'Start recording'),
  run: async () => {
    throw new Error(
      'recording.start creates no server state and must never be run directly: '
      + 'a capture needs a browser-declared deviceId/deviceName and getUserMedia, '
      + 'neither of which exist on the server. The registry must recognize this '
      + "capability's clientAction and turn this action into a client_action card "
      + 'instead of calling run() (plan 2026-09-28-chat-capabilities.md, 6.2). The '
      + 'browser starts the capture through the existing POST /api/captures and '
      + 'reports the created id back via POST /api/capabilities/cards/:id/started.',
    );
  },
};

const STOP_ACTION = {
  risk: 'write',
  summary: 'Stop a live recording.',
  params: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  },
  run: async (params, ctx) => {
    const id = requireId(params);
    const stopped = await ctx.api('POST', `/api/captures/${id}/stop`);
    return {
      text: `Stopped recording ${id} (${stopped.deviceName ?? 'unknown device'}).`,
      job: { id },
    };
  },
};

const LIST_ACTION = {
  risk: 'read',
  summary: 'List recent recordings.',
  params: {
    type: 'object',
    properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
    additionalProperties: false,
  },
  run: async (params, ctx) => {
    const limit = clampLimit(params?.limit, 10, 50);
    const rows = await ctx.api('GET', '/api/captures');
    if (!rows.length) return { text: 'No recordings yet.' };
    const shown = rows.slice(0, limit);
    const lines = shown.map(describeCaptureRow).join('\n');
    return { text: `${rows.length} recording(s), showing ${shown.length}:\n${lines}` };
  },
};

const GET_ACTION = {
  risk: 'read',
  summary: "Read one recording's status and the start of its transcript.",
  params: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  },
  run: async (params, ctx) => {
    const id = requireId(params);
    const row = await findCaptureRow(id, ctx);
    const transcript = await ctx.api('GET', `/api/captures/${id}/transcript?merged=1`);
    const head = transcript.filter((r) => r.text && r.text.trim()).slice(0, 10);
    const state = row.live ? 'recording' : 'ended';
    const lagLine = row.lagMs > 0 ? ` (${formatDuration(row.lagMs)} behind)` : '';
    const status = `${id}: ${state}, ${formatDuration(row.durationMs)} recorded, `
      + `${formatDuration(row.transcribedThroughMs)} transcribed${lagLine}`;
    const headText = head.length
      ? `Transcript head:\n${head.map((r) => `[${r.lane}] ${r.text.slice(0, 200)}`).join('\n')}`
      : 'No transcript yet.';
    return { text: `${status}\n${headText}` };
  },
};

/**
 * The live card's data (plan 6.6). Reuses the SAME summary row `list`/`get` use,
 * plus the transcript and notes endpoints -- never a direct read of
 * `capture.json`.
 *
 * STATUS MAPPING, and its one known gap: `capture-store.js` has exactly three
 * capture states (`recording`, `ending`, `ended`) and no failure state, so this
 * capability can only ever report `working` or `completed` in v1 -- never
 * `failed`, `submitted`, `input_required` or `canceled`. A capture whose audio
 * decode or transcription window failed still shows as `completed` with
 * `failedWindows` reflected nowhere in this snapshot (only in the raw summary
 * row); that is a real gap against the frozen `JobSnapshot.status` enum, not an
 * oversight to silently paper over, and it is called out in the implementation
 * report rather than invented here.
 */
async function snapshot(id, ctx) {
  const row = await findCaptureRow(id, ctx);
  const transcript = await ctx.api('GET', `/api/captures/${id}/transcript?merged=1`);
  const notes = await ctx.api('GET', `/api/captures/${id}/notes`);

  const stillTranscribing = !row.live && row.lagMs > 0;
  const status = (row.live || stillTranscribing) ? 'working' : 'completed';

  return {
    capability: 'recording',
    id,
    title: row.title || `Recording (${row.deviceName})`,
    status,
    startedAt: row.startedAt,
    endedAt: row.endedAtMs != null ? new Date(row.endedAtMs).toISOString() : undefined,
    // JobSnapshot.progress is a count the card prints bare ("done / total"), so
    // it is whole seconds with the unit in the label -- milliseconds read "0 / 349".
    progress: {
      done: Math.floor((row.transcribedThroughMs ?? 0) / 1000),
      total: Math.floor((row.durationMs ?? 0) / 1000),
      label: stillTranscribing ? 'transcribing (seconds)' : 'transcribed (seconds)',
    },
    feed: toFeedRows(transcript, row.startedAtMs).slice(-50),
    result: notes?.text ? { text: notes.text } : undefined,
    page: capturesPage(id),
    controls: row.live ? [{ action: 'stop', label: 'Stop recording', risk: 'write' }] : [],
  };
}

/**
 * Absolute paths to watch for this job. Transcript files grow inside the
 * capture's own directory while it records (`transcript/<trackId>.jsonl`,
 * capture-store.js), and `capture.json` itself changes on every chunk (the
 * chunk upload is the liveness heartbeat) and on stop -- watching the whole
 * capture directory catches all of it with one watcher.
 */
function watch(id, ctx) {
  return [path.join(ctx.dataRoot, 'CAPTURES', id)];
}

export default {
  id: 'recording',
  title: 'Recording',
  description: 'Start, stop and inspect long-form voice recordings with a live transcript.',
  page: capturesPage,
  actions: {
    start: START_ACTION,
    stop: STOP_ACTION,
    list: LIST_ACTION,
    get: GET_ACTION,
  },
  job: { snapshot, watch },
  clientAction: { type: 'start_recording', label: 'Start recording' },
};
