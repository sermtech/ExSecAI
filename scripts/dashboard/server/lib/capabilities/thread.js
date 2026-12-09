/**
 * capabilities/thread.js -- the 'thread' chat capability: hand a coding job to a
 * workspace THREAD, steer it while it runs, and look at it (plan
 * docs/plans/2026-11-02-gm-super-agent-router.md, P2).
 *
 * Every action is a thin call to /api/workspaces/:id/threads (routes/workspace/threads.js)
 * through ctx.api; the route owns validation and refusals. A thread is named by its HANDLE
 * `thread/<workspaceId>/<threadId>`, which `delegate` prints and the fleet note repeats when
 * the thread ends (lib/worker-events.js).
 *
 * NO HARNESS PARAM: threads run on Pi only (thread-manager.js builds a ChatSessionManager
 * with no harness choice), so there is nothing to choose. NO `stop`: a worker is stopped by
 * the owner, not the router. A new thread PLANS FIRST (the route's default), so it waits for
 * the owner's approval of the plan in the thread view before it runs.
 *
 * No action starts a job card, so the job adapter is the registry's minimum: `snapshot`
 * refuses and `watch` watches nothing.
 */

const LIST_MAX = 10;
const EXCERPT_MAX = 160;

const oneLine = (text, max = EXCERPT_MAX) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};

const handleOf = (workspace, threadId) => `thread/${workspace}/${threadId}`;
const basePath = (workspace) => `/api/workspaces/${encodeURIComponent(workspace)}/threads`;
const threadPath = (workspace, threadId) => `${basePath(workspace)}/${encodeURIComponent(threadId)}`;

/** "worktree" or "worktree, some/model". */
const runtimeText = (t) => (t.model ? `${t.mode}, ${t.model}` : t.mode);

const WORKSPACE_PARAM = { type: 'string', minLength: 1, description: 'Workspace id (the project the thread works in)' };
const THREAD_PARAM = { type: 'string', minLength: 1, description: 'Thread id, the last part of the handle thread/<workspace>/<threadId>' };

export default {
  id: 'thread',
  title: 'Thread',
  description: 'Delegate a coding job to a workspace thread (an isolated agent session that plans, works and '
    + 'waits for review), steer a running thread, and check on one or list them. The thread plans first and '
    + 'the owner approves the plan; it is reported to you when it needs review, fails or ends.',

  actions: {
    delegate: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_PARAM,
          prompt: { type: 'string', minLength: 1, description: 'The job, as the thread\'s first message' },
          title: { type: 'string', minLength: 1, maxLength: 80, description: 'Short name; omit to use the prompt\'s first line' },
          mode: { type: 'string', enum: ['local', 'worktree'], description: 'worktree (default): its own git worktree, runs in parallel; local: the workspace folder itself, one at a time' },
          model: { type: 'string', minLength: 1, description: 'Model name; omit for the workspace default' },
        },
        required: ['workspace', 'prompt'],
        additionalProperties: false,
      },
      summary: 'Start a coding thread in a workspace; it plans first and the owner approves the plan.',
      run: async (params, ctx) => {
        const body = { prompt: params.prompt };
        for (const k of ['title', 'mode', 'model']) if (params[k] !== undefined) body[k] = params[k];
        const t = await ctx.api('POST', basePath(params.workspace), body);
        return { text: `Delegated ${handleOf(params.workspace, t.id)} (${runtimeText(t)}, ${t.status}): "${t.title}". `
          + 'It plans first; the owner approves the plan in the thread view. You hear when it needs review or ends.' };
      },
    },

    steer: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_PARAM,
          threadId: THREAD_PARAM,
          text: { type: 'string', minLength: 1, description: 'What to tell the running thread' },
        },
        required: ['workspace', 'threadId', 'text'],
        additionalProperties: false,
      },
      summary: 'Send a running thread a steering message.',
      run: async (params, ctx) => {
        const t = await ctx.api('POST', `${threadPath(params.workspace, params.threadId)}/steer`, { text: params.text });
        return { text: `Steered ${handleOf(params.workspace, params.threadId)} (${t.status}).` };
      },
    },

    status: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_PARAM,
          threadId: { ...THREAD_PARAM, description: 'One thread; omit to list the newest threads in the workspace' },
        },
        required: ['workspace'],
        additionalProperties: false,
      },
      summary: 'One thread\'s state and result, or the workspace\'s newest threads.',
      run: async (params, ctx) => {
        if (params.threadId !== undefined) {
          const t = await ctx.api('GET', threadPath(params.workspace, params.threadId));
          const bits = [`${handleOf(params.workspace, t.id)}: "${t.title}" -- ${t.status} (${runtimeText(t)})`];
          if (t.result?.summary) bits.push(`result: ${oneLine(t.result.summary)}`);
          return { text: bits.join(' | ') };
        }
        const all = await ctx.api('GET', basePath(params.workspace));
        if (!all.length) return { text: `No threads in ${params.workspace}.` };
        const shown = all.slice(0, LIST_MAX);
        const head = `Threads in ${params.workspace}: ${all.length} (${shown.length} shown, newest first)`
          + (all.length > shown.length ? `, ${all.length - shown.length} more not shown` : '') + ':';
        return { text: [head, ...shown.map((t) => `- ${t.status} | "${t.title}" | ${runtimeText(t)} [${handleOf(params.workspace, t.id)}]`)].join('\n') };
      },
    },
  },

  job: {
    snapshot: async (id) => { throw new Error(`thread actions start no jobs; there is no thread job ${JSON.stringify(id)}`); },
    watch: () => [],
  },
};
