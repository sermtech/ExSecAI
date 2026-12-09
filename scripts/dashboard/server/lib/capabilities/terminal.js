/**
 * capabilities/terminal.js -- the 'terminal' chat capability: list, open, type into, read,
 * restart and close a project's terminals.
 *
 * Every action is a thin call to /api/terminal (routes/realtime/terminal.js) through ctx.api;
 * the route owns validation, the caller check and the notice. A terminal is named by its
 * HANDLE `terminal/<projectKey>/<id>`, where projectKey is the workspace id or 'general'.
 *
 * `send` ALWAYS posts a `caller` (null when absent): its presence marks the agent path, and
 * the route refuses a null one. A terminal the caller did not open comes back with a notice,
 * which the text repeats first so the agent tells the owner.
 *
 * No action starts a job card, so the job adapter is the registry's minimum: `snapshot`
 * refuses and `watch` watches nothing.
 */

const SENT_MAX = 120;

const keyOf = (row) => row.workspaceId ?? 'general';
const handleOf = (row) => `terminal/${keyOf(row)}/${row.id}`;
const projectPath = (ws) => `/api/terminal/projects/${encodeURIComponent(ws)}`;
/** The route's notice (acting on a terminal this chat did not open) goes FIRST, so the agent repeats it. */
const withNotice = (notice, text) => (notice ? `NOTICE (repeat this to the owner): ${notice}\n${text}` : text);

const WORKSPACE_PARAM = { type: 'string', minLength: 1, description: "Workspace id, or 'general'" };
const TERMINAL_PARAM = { type: 'string', minLength: 1, description: 'Terminal id, the last part of the handle terminal/<project>/<id>' };

export default {
  id: 'terminal',
  title: 'Terminal',
  description: 'List, open, type into, read, restart and close the terminals of a project. A send types into a '
    + 'REAL shell; one into a terminal you did not open carries a notice you must repeat to the owner. '
    + 'Reading returns the screen as shown.',

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: { workspace: WORKSPACE_PARAM }, required: ['workspace'], additionalProperties: false },
      summary: "List a project's terminals with their state, folder and handle.",
      run: async (params, ctx) => {
        const { terminals } = await ctx.api('GET', projectPath(params.workspace));
        if (!terminals.length) return { text: `No terminals in ${params.workspace}.` };
        const lines = terminals.map((t) => `- ${t.name} | ${t.alive ? 'running' : 'stopped'} | ${t.cwd}`
          + `${typeof ctx.caller === 'string' && t.createdBy === ctx.caller ? ' | opened by you' : ''} [${handleOf(t)}]`);
        return { text: [`Terminals in ${params.workspace}: ${terminals.length}`, ...lines].join('\n') };
      },
    },

    create: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_PARAM,
          name: { type: 'string', minLength: 1, maxLength: 40, description: 'Terminal name; omit for the next default' },
          subdir: { type: 'string', minLength: 1, description: 'Folder inside the project to start in' },
        },
        required: ['workspace'],
        additionalProperties: false,
      },
      summary: 'Open a new terminal (a real shell) in a project, optionally in a subfolder.',
      run: async (params, ctx) => {
        const body = {};
        for (const k of ['name', 'subdir']) if (params[k] !== undefined) body[k] = params[k];
        if (typeof ctx.caller === 'string') body.createdBy = ctx.caller;
        const t = await ctx.api('POST', `${projectPath(params.workspace)}/terminals`, body);
        return { text: `Opened ${handleOf(t)} "${t.name}" in ${t.cwd}.` };
      },
    },

    send: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          terminal: TERMINAL_PARAM,
          text: { type: 'string', minLength: 1, description: 'Text to type into the shell (not submitted without key enter)' },
          key: { type: 'string', enum: ['enter', 'ctrl-c'], description: 'Key to press after the text' },
        },
        required: ['terminal'],
        additionalProperties: false,
      },
      summary: 'Type text and/or press enter or ctrl-c in a real terminal; a terminal you did not open returns a notice to repeat to the owner.',
      run: async (params, ctx) => {
        if (params.text === undefined && params.key === undefined) throw new Error('send needs text, key, or both');
        const body = { sessionId: params.terminal, caller: ctx.caller ?? null };
        for (const k of ['text', 'key']) if (params[k] !== undefined) body[k] = params[k];
        const r = await ctx.api('POST', '/api/terminal/input', body);
        const what = [];
        // What the route TYPED (after sanitising), not what was asked for.
        if (r.typed) what.push(`text "${r.typed.length > SENT_MAX ? `${r.typed.slice(0, SENT_MAX - 3)}...` : r.typed}"`);
        if (params.key !== undefined) what.push(`key ${params.key}`);
        return { text: withNotice(r.notice, `Sent to ${params.terminal}: ${what.join(' + ')}`) };
      },
    },

    read: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          terminal: TERMINAL_PARAM,
          lines: { type: 'integer', minimum: 1, maximum: 400, description: 'How many screen lines from the bottom (default 60)' },
        },
        required: ['terminal'],
        additionalProperties: false,
      },
      summary: "Read the last lines of a running terminal's screen, as shown.",
      run: async (params, ctx) => {
        const q = params.lines === undefined ? '' : `?lines=${params.lines}`;
        const r = await ctx.api('GET', `/api/terminal/terminals/${encodeURIComponent(params.terminal)}/tail${q}`);
        if (!r.lines.length) return { text: `${r.name} screen is empty.` };
        return { text: [`${r.name} (last ${r.lines.length} lines):`, ...r.lines].join('\n') };
      },
    },

    restart: {
      risk: 'write',
      params: { type: 'object', properties: { terminal: TERMINAL_PARAM }, required: ['terminal'], additionalProperties: false },
      summary: 'Restart a terminal with a fresh shell in the same folder; what it was running ends.',
      run: async (params, ctx) => {
        const t = await ctx.api('POST', `/api/terminal/terminals/${encodeURIComponent(params.terminal)}/restart`, { caller: ctx.caller ?? null });
        return { text: withNotice(t.notice, `Restarted ${t.name} [${handleOf(t)}].`) };
      },
    },

    close: {
      risk: 'write',
      params: { type: 'object', properties: { terminal: TERMINAL_PARAM }, required: ['terminal'], additionalProperties: false },
      summary: 'Close a terminal and end its shell.',
      run: async (params, ctx) => {
        const r = await ctx.api('DELETE', `/api/terminal/sessions/${encodeURIComponent(params.terminal)}`, { caller: ctx.caller ?? null });
        return { text: withNotice(r.notice, `Closed terminal ${params.terminal}.`) };
      },
    },
  },

  job: {
    snapshot: async (id) => { throw new Error(`terminal actions start no jobs; there is no terminal job ${JSON.stringify(id)}`); },
    watch: () => [],
  },
};
