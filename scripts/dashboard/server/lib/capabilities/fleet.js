/**
 * capabilities/fleet.js -- the 'fleet' chat capability: the General Manager's view of
 * every chat across projects, and its two moves (plan
 * docs/plans/2026-10-21-general-manager.md, step A4).
 *
 * Every action is a thin call to /api/fleet (routes/workspace/fleet.js) through
 * ctx.api; the route owns validation and refusals. This file only turns the answers
 * into compact text for a model.
 *
 * A chat is named by its HANDLE `<kind>/<projectId>/<chatId>` and a project by
 * `<kind>/<projectId>`; the overview prints both, so the model copies them rather
 * than composing ids.
 *
 * The CALLING chat (`ctx.caller`, a chat key the chat's own tools send) is left out
 * of `overview` (`exclude`) and refused as a `message` target (`from`), so the
 * General Manager never lists or messages itself.
 *
 * No action starts a job, so the job adapter is the registry's minimum: `snapshot`
 * refuses (nothing ever made a fleet card) and `watch` watches nothing.
 */
import { CapabilityError } from './index.js';

const GROUPS = [
  { title: 'Probably waiting on you', test: (r) => r.needsYou },
  { title: 'Errored', test: (r) => r.state === 'error' },
  { title: 'Running', test: (r) => r.state === 'running' },
  { title: 'Queued', test: (r) => r.state === 'queued' },
  { title: 'Quiet (newest first)', test: () => true },
];
const EXCERPT_MAX = 120;

/** Local HH:MM. */
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

/** "40s", "12m", "3h", "2d". */
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const oneLine = (text, max = EXCERPT_MAX) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};

/** "pi" or "pi <model>". */
const runtimeText = (harness, model) => (model ? `${harness} ${model}` : harness);

/** `?a=b...`, or nothing for an empty query. */
const queryOf = (qs) => (qs.toString() ? `?${qs}` : '');

/** The state word a line starts with. */
function stateWord(row, asOf) {
  if (row.needsYou) return 'waiting?';
  if (row.state === 'running') return `running ${ago(asOf - row.startedAt)}`;
  if (row.state === 'unknown') return 'unknown since restart';
  return row.state;
}

/** One chat, one line, state first. */
export function overviewLine(row, asOf) {
  const handle = `${row.kind}/${row.projectId}/${row.chatId}`;
  const bits = [
    `- ${stateWord(row, asOf)}`,
    `${row.projectName} / "${row.title || 'untitled'}"`,
    runtimeText(row.backend, row.model),
    `last ${ago(asOf - Date.parse(row.updatedAt))} ago`,
  ];
  if (row.lastAction) bits.push(row.lastAction);
  if (row.errorText) bits.push(`error: ${oneLine(row.errorText)}`);
  const last = row.tail?.at(-1);
  if (last) bits.push(`${last.role}: "${oneLine(last.content)}"`);
  return `${bits.join(' | ')} [${handle}]`;
}

/** The overview as compact text: grouped, state-first, stamped. */
export function formatOverview(view) {
  const lines = [`Chats as of ${clock(view.asOf)}: ${view.rows.length} shown`
    + (view.omitted ? `, ${view.omitted} more not shown (narrow with project or since)` : '') + '.'];
  if (view.stateUnknown) {
    lines.push(`State unknown since the restart at ${clock(view.bootedAt)}: anything not running now `
      + 'reads "unknown since restart", because errors and finished turns before it were not kept.');
  }
  const left = [...view.rows];
  for (const g of GROUPS) {
    const mine = left.filter(g.test);
    if (!mine.length) continue;
    for (const r of mine) left.splice(left.indexOf(r), 1);
    lines.push('', `${g.title}:`, ...mine.map((r) => overviewLine(r, view.asOf)));
  }
  if (!view.rows.length) lines.push('', 'No chats match.');
  for (const e of view.errors) lines.push('', `Could not read ${e.projectName} [${e.projectId}]: ${e.error}`);
  return lines.join('\n');
}

/** A handle of `partCount` non-empty segments -> its /api/fleet path prefix; else a 400 starting `usage`. */
function fleetPath(handle, partCount, usage) {
  const parts = String(handle).split('/');
  if (parts.length !== partCount || parts.some((p) => !p)) {
    throw new CapabilityError(`${usage}, got ${JSON.stringify(handle)}`, 400);
  }
  return `/api/fleet/${parts.map(encodeURIComponent).join('/')}`;
}

/** `<kind>/<projectId>/<chatId>` -> the route path prefix for that chat. */
const chatPath = (handle) => fleetPath(handle, 3, 'chat must be a handle "<kind>/<projectId>/<chatId>" as the overview prints it');

/** `<kind>/<projectId>` -> the route path prefix for that project. */
const projectPath = (handle) => fleetPath(handle, 2, 'project must be "<kind>/<projectId>" (e.g. "general/general", "workspace/<id>")');

const CHAT_PARAM = { type: 'string', minLength: 1, description: 'Chat handle "<kind>/<projectId>/<chatId>", copied from the overview' };

export default {
  id: 'fleet',
  title: 'Fleet',
  description: 'See every agent chat across projects (General and workspaces, any harness): what each is doing, '
    + 'which errored, which probably wait on the owner; read a chat\'s last messages; send a chat a message '
    + '(tagged "[From Chief]", delivered when its current turn ends); start a new chat in a project; '
    + 'open a chat on the owner\'s screen when this reply ends (only during a turn the owner sent).',

  actions: {
    overview: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['active', 'all'], description: 'active (default): running or used in the last 4 h; all: every chat' },
          project: { type: 'string', description: 'Only this project (its id or name)' },
          since: { type: 'string', description: 'Only chats active since this ISO time' },
          tail: { type: 'integer', minimum: 0, maximum: 20, description: 'Messages to fetch per chat (default 2); the line shows the last' },
        },
        additionalProperties: false,
      },
      summary: 'Every chat, grouped: probably waiting on you, errored, running, queued, quiet.',
      run: async (params, ctx) => {
        const qs = new URLSearchParams();
        for (const k of ['scope', 'project', 'since', 'tail']) if (params[k] !== undefined) qs.set(k, String(params[k]));
        if (ctx.caller) qs.set('exclude', ctx.caller);
        const view = await ctx.api('GET', `/api/fleet${queryOf(qs)}`);
        return { text: formatOverview(view) };
      },
    },

    read: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          chat: CHAT_PARAM,
          last: { type: 'integer', minimum: 1, maximum: 20, description: 'How many messages (default 6)' },
          maxChars: { type: 'integer', minimum: 1, maximum: 2000, description: 'Characters per message (default 400)' },
        },
        required: ['chat'],
        additionalProperties: false,
      },
      summary: 'A chat\'s last few messages (bounded; never the whole transcript).',
      run: async (params, ctx) => {
        const qs = new URLSearchParams();
        if (params.last !== undefined) qs.set('last', String(params.last));
        if (params.maxChars !== undefined) qs.set('maxChars', String(params.maxChars));
        const t = await ctx.api('GET', `${chatPath(params.chat)}/tail${queryOf(qs)}`);
        const head = `${params.chat} (${runtimeText(t.harness, t.model)})`
          + (t.omitted ? `, ${t.omitted} earlier messages not shown` : '') + ':';
        const body = t.messages.map((m) => `${m.role}: ${m.content}${m.truncated ? ' [cut]' : ''}`);
        return { text: [head, ...(body.length ? body : ['(nothing said yet)'])].join('\n') };
      },
    },

    message: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { chat: CHAT_PARAM, text: { type: 'string', minLength: 1, description: 'What to tell that chat' } },
        required: ['chat', 'text'],
        additionalProperties: false,
      },
      summary: 'Send a chat a message as the General Manager (your role\'s permission rule says when to ask the owner first).',
      run: async (params, ctx) => {
        const r = await ctx.api('POST', `${chatPath(params.chat)}/message`, { text: params.text, ...(ctx.caller ? { from: ctx.caller } : {}) });
        // QUEUED, never "delivered": the route answers before delivery (routes/workspace/fleet.js).
        return { text: `Queued for ${params.chat}; ${r.whenTurnEnds ? 'it is delivered when that chat\'s current turn ends' : 'that chat is idle, so it is delivered next'}. `
          + 'Not confirmed delivered.' };
      },
    },

    show: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { chat: CHAT_PARAM },
        required: ['chat'],
        additionalProperties: false,
      },
      summary: 'Open a chat on the owner\'s screen when this reply ends -- only when the owner asked to see it.',
      // The route answers to the CALLER's tab: the one that sent this turn. With no
      // caller there is no tab, and the route's 400 says so.
      run: async (params, ctx) => {
        await ctx.api('POST', `${chatPath(params.chat)}/show`, ctx.caller ? { from: ctx.caller } : {});
        return { text: `Will open ${params.chat} on the owner's screen when this reply ends.` };
      },
    },

    new_chat: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', minLength: 1, description: 'Project handle "<kind>/<projectId>", e.g. "general/general"' },
          harness: { type: 'string', minLength: 1, description: 'Which harness runs it (e.g. "pi", "claude-code")' },
          model: { type: 'string', minLength: 1, description: 'Model name; omit for the harness default' },
          text: { type: 'string', minLength: 1, description: 'First message to send it' },
        },
        required: ['project', 'harness'],
        additionalProperties: false,
      },
      summary: 'Start a new chat in a project on a named harness (and model), optionally with a first message.',
      run: async (params, ctx) => {
        const body = { harness: params.harness };
        if (params.model !== undefined) body.model = params.model;
        if (params.text !== undefined) body.text = params.text;
        const r = await ctx.api('POST', `${projectPath(params.project)}/new-chat`, body);
        return { text: `Started ${params.project}/${r.chatId} on ${runtimeText(r.harness, r.model)}`
          + (r.firstMessage ? '; first message sent.' : '.') };
      },
    },

    subscribe: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          task: { type: 'string', minLength: 1, description: 'Name of a trigger task as `task list` prints it: project folder and file, e.g. "Personal/watch-inbox.md"' },
          worker: { type: 'string', minLength: 1, description: 'Live worker handle: a chat "<kind>/<projectId>/<chatId>" or a thread "thread/<workspaceId>/<threadId>"' },
          hours: { type: 'integer', minimum: 1, maximum: 168, description: 'How long the subscription lasts (default 24)' },
        },
        required: ['task', 'worker'],
        additionalProperties: false,
      },
      summary: 'Send a trigger task\'s events straight to a live worker instead of starting a run (expires; one worker per task).',
      run: async (params, ctx) => {
        const hours = params.hours ?? 24;
        await ctx.api('POST', '/api/fleet/subscriptions', { task: params.task, worker: params.worker, hours });
        return { text: `Events of ${params.task} now go to ${params.worker} for ${hours}h; no run starts while it stays live. `
          + 'If the worker stops being live the subscription is dropped and the task fires normally.' };
      },
    },

    unsubscribe: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { task: { type: 'string', minLength: 1, description: 'Trigger task name' } },
        required: ['task'],
        additionalProperties: false,
      },
      summary: 'Stop sending a trigger task\'s events to a worker; the task fires normally again.',
      run: async (params, ctx) => {
        const r = await ctx.api('DELETE', `/api/fleet/subscriptions/${encodeURIComponent(params.task)}`);
        return { text: r.removed ? `${params.task} fires normally again.` : `${params.task} had no subscription.` };
      },
    },

    subscriptions: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'Which trigger tasks currently send their events to a worker.',
      run: async (params, ctx) => {
        const { subscriptions } = await ctx.api('GET', '/api/fleet/subscriptions');
        if (!subscriptions.length) return { text: 'No trigger task is subscribed to a worker.' };
        const now = Date.now();
        return { text: subscriptions.map((r) => `- ${r.task} -> ${r.worker}, ${ago(Math.max(0, r.expiresAt - now))} left`).join('\n') };
      },
    },
  },

  job: {
    snapshot: async (id) => { throw new Error(`fleet actions start no jobs; there is no fleet job ${JSON.stringify(id)}`); },
    watch: () => [],
  },
};
