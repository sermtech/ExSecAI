/**
 * chat-activity.js -- what each agent CHAT is doing, right now.
 *
 * Feeds the `chat-activity` stream topic: the status dot and "running for 40s,
 * Bash npx tsx ..." line on every chat row, for workspace agent chats
 * (WorkspaceAgentManager) and the General project's two main-chat lanes
 * (agent-chat.js ChatSessionManager). Both holders keep one ROW per chat and
 * move it with `reduceActivity`, so the transition rules exist once.
 *
 * States: running | queued | error | unread | idle.
 *  - running: a turn is in flight (startedAt = when it began).
 *  - queued:  a prompt is waiting (the parallel-chat cap, or a merge window).
 *  - error:   the last turn ended on a terminal error; sticky until read.
 *  - unread:  the last turn finished while nobody was viewing that chat.
 *  - idle:    nothing to report. OMITTED from the snapshot, like
 *             workspace-activity: an absent chat is idle, so nothing has to send
 *             a stop event and a quiet system sends a near-empty frame.
 *
 * Unread is SERVER state because the app answers on four origins (localhost,
 * LAN, Tailscale, HTTPS) and localStorage is per origin. Rows live in memory;
 * unread and error marks are also written to disk by chat-activity-store.js and
 * restored at boot, while running/queued are not (nothing runs after a restart).
 *
 * Pure: no I/O, no timers, no clock of its own (`now` is passed in).
 */

/**
 * Key of one chat's activity row / live state, `<workspaceId>/<chatId>`.
 * Shared with WorkspaceAgentManager, whose `this.live` and `this._activity`
 * maps are keyed the same way, so the two can never disagree on a chat's identity.
 */
export function chatKey(workspaceId, chatId) {
  return `${workspaceId}/${chatId}`;
}

/** Longest errorText a row carries. The full error reaches the chat itself. */
export const ERROR_TEXT_MAX = 120;

/** Longest lastAction a row carries (tool name + short arg). */
const LAST_ACTION_MAX = 80;

/**
 * Tool-input keys whose string value is a meaningful one-line summary. Only
 * these are read; any other input shape yields the bare tool name rather than
 * an invented description.
 */
const SHORT_ARG_KEYS = ['command', 'path', 'file_path', 'pattern', 'url', 'query'];

/**
 * @param {{workspaceId:string, chatId:string, harness:string, title:string|null}} ids
 * @returns {object} an idle row
 */
export function idleRow({ workspaceId, chatId, harness, title }) {
  return {
    workspaceId, chatId, state: 'idle', startedAt: null, lastAction: null,
    harness, title: title ?? null, errorText: null,
  };
}

/**
 * "tool" or "tool <short arg>" from a tool name and its (optional) input.
 * @param {string} tool
 * @param {object|null|undefined} input
 */
export function describeToolAction(tool, input) {
  let arg = null;
  if (input && typeof input === 'object') {
    for (const k of SHORT_ARG_KEYS) {
      if (typeof input[k] === 'string' && input[k].trim()) { arg = input[k].trim().split('\n')[0]; break; }
    }
  }
  return (arg ? `${tool} ${arg}` : String(tool)).slice(0, LAST_ACTION_MAX);
}

/**
 * The one transition function. Returns the SAME row object when nothing
 * changes, so a holder can tell a real transition from a no-op by identity.
 *
 * Events:
 *  - {type:'queued'}                 a prompt is waiting
 *  - {type:'unqueued'}               the last waiting prompt was taken back: queued -> idle
 *  - {type:'start'}                  a turn began          (ctx.now)
 *  - {type:'tool', tool, input?}     a tool started        (only while running)
 *  - {type:'end'}                    the turn finished     (ctx.viewed)
 *  - {type:'error', error}           terminal error
 *  - {type:'stopped'}                aborted / torn down: running -> idle
 *  - {type:'read'}                   someone looked: unread/error -> idle
 *  - {type:'ask'}                    a message landed with no turn (an agent's question): idle -> unread   (ctx.viewed)
 *
 * @param {object} row
 * @param {object} event
 * @param {{now?:number, viewed?:boolean}} ctx
 */
export function reduceActivity(row, event, ctx = {}) {
  switch (event.type) {
    case 'queued':
      if (row.state === 'running' || row.state === 'queued') return row;
      return { ...row, state: 'queued', errorText: null };
    case 'unqueued':
      if (row.state !== 'queued') return row;
      return { ...row, state: 'idle' };
    case 'start':
      return { ...row, state: 'running', startedAt: ctx.now, lastAction: null, errorText: null };
    case 'tool':
      if (row.state !== 'running') return row;
      return { ...row, lastAction: describeToolAction(event.tool, event.input) };
    case 'end':
      if (row.state !== 'running') return row; // an error stays; a stopped turn stays idle
      return { ...row, state: ctx.viewed ? 'idle' : 'unread' };
    case 'error':
      return { ...row, state: 'error', errorText: String(event.error ?? '').slice(0, ERROR_TEXT_MAX) };
    case 'stopped':
      if (row.state !== 'running') return row;
      return { ...row, state: 'idle' };
    case 'ask':
      if (row.state !== 'idle' || ctx.viewed) return row; // a turn or error already marks it; a viewer sees it
      return { ...row, state: 'unread' };
    case 'read':
      if (row.state !== 'unread' && row.state !== 'error') return row;
      return { ...row, state: 'idle', errorText: null };
    default:
      throw new Error(`unknown chat activity event: ${event.type}`);
  }
}

/**
 * The topic payload: every NON-idle row from every source, keyed
 * `<workspaceId>/<chatId>`.
 * @param {Array<Iterable<object>>} sources - each an iterable of rows
 * @returns {{chats: Record<string, object>}}
 */
export function computeChatActivity(sources) {
  const chats = {};
  for (const rows of sources) {
    for (const row of rows) {
      if (row.state === 'idle') continue;
      chats[chatKey(row.workspaceId, row.chatId)] = row;
    }
  }
  return { chats };
}
