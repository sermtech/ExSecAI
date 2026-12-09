/**
 * capabilities/task.js -- the 'task' chat capability (plan
 * docs/plans/2026-09-28-chat-capabilities.md, step 3b).
 *
 * Every ACTION is a thin call to the existing /api/tasks routes (routes/task/tasks.js)
 * through ctx.api -- nothing here reimplements task-service.js for the actions.
 * `run` and `abort` use the project-qualified `by-name/*` form, never the legacy
 * bare-name routes, because a bare name cannot resolve a task inside a project.
 *
 * job.snapshot/watch are the one exception, same as council.js and prompt.js: they
 * read task state straight off disk through `TaskService` -- the exact class the
 * route itself is built on -- rather than round-tripping through HTTP on every poll.
 *
 * The chat already has a `create_task` tool (shared-agent-tools.js); this capability
 * deliberately has NO create action, so a task is never defined twice.
 */
import path from 'path';
import { TaskService } from '../task-service.js';

/** Percent-encode each path segment but keep '/' as the project separator. */
function encodeTaskName(name) {
  return String(name).split('/').map(encodeURIComponent).join('/');
}

function taskServiceFor(dataRoot) {
  return new TaskService(path.join(dataRoot, 'TASKS'), path.join(dataRoot, 'CONFIG'));
}

function truncate(text, max = 2000) {
  if (typeof text !== 'string') return text;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/**
 * Real `Status:` frontmatter values (core/parse-task.js#parseTaskSummary) mapped onto
 * the frozen JobSnapshot status enum (plan 6.6). Exported so the mapping can be
 * mutation-checked directly, without going through a fixture + router round trip.
 */
export function mapTaskStatus(status) {
  switch (status) {
    case 'Pending': return 'submitted';
    case 'In Progress': return 'working';
    case 'Paused': return 'input_required';
    case 'Completed': return 'completed';
    case 'Failed': return 'failed';
    case 'Cancelled': return 'canceled';
    default: return 'submitted';
  }
}

function summarizeTask(t) {
  const bits = [`- ${t.name} [${t.status}]`];
  if (t.title) bits.push(t.title);
  if (t.project) bits.push(`project=${t.project}`);
  return bits.join(' ');
}

export default {
  id: 'task',
  title: 'Task',
  description: 'List, run and control tasks (Markdown files under TASKS/). Running or '
    + 'aborting spawns or kills the supervisor process for that task.',
  page: (id) => `/tasks/by-name/${encodeTaskName(id)}`,

  actions: {
    list: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Project name to filter by' },
          status: { type: 'string', description: 'Status to filter by, e.g. Pending' },
        },
        additionalProperties: false,
      },
      summary: 'List tasks (project- and status-filterable), excluding saved prompts.',
      run: async (params, ctx) => {
        const qs = new URLSearchParams({ includePrompts: 'false' });
        if (params.project) qs.set('project', params.project);
        if (params.status) qs.set('status', params.status);
        const tasks = await ctx.api('GET', `/api/tasks?${qs.toString()}`);
        if (!tasks.length) return { text: 'No tasks match.' };
        const shown = tasks.slice(0, 20);
        const more = tasks.length > shown.length ? `\n(${tasks.length - shown.length} more not shown)` : '';
        return { text: `${tasks.length} task(s):\n${shown.map(summarizeTask).join('\n')}${more}` };
      },
    },

    status: {
      risk: 'read',
      params: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Project-qualified task name, e.g. "Work/my-task.md"' } },
        required: ['name'],
        additionalProperties: false,
      },
      summary: "Get one task's status, title, agent and schedule.",
      run: async (params, ctx) => {
        const task = await ctx.api('GET', `/api/tasks/by-name/${encodeTaskName(params.name)}`);
        const parts = [`"${task.title || task.name}" [${task.name}]`, `status=${task.status}`];
        if (task.agent) parts.push(`agent=${task.agent}`);
        if (task.schedule) parts.push(`schedule=${task.schedule}`);
        return { text: parts.join(', ') };
      },
    },

    run: {
      risk: 'spend',
      params: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Project-qualified task name, e.g. "Work/my-task.md"' } },
        required: ['name'],
        additionalProperties: false,
      },
      summary: 'Run a task now (spawns the supervisor for it).',
      describe: (params) => `Run task "${params.name}" now. This spawns an agent session.`,
      run: async (params, ctx) => {
        const result = await ctx.api('POST', `/api/tasks/by-name/${encodeTaskName(params.name)}/run`);
        return { text: result?.message || `Task ${params.name} set to Pending.`, job: { id: params.name } };
      },
    },

    abort: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Project-qualified task name, e.g. "Work/my-task.md"' } },
        required: ['name'],
        additionalProperties: false,
      },
      summary: 'Abort a running task.',
      run: async (params, ctx) => {
        const result = await ctx.api('POST', `/api/tasks/by-name/${encodeTaskName(params.name)}/abort`);
        return { text: `Task ${params.name} is now ${result.newStatus}.` };
      },
    },
  },

  job: {
    /** @returns {Promise<import('./index.js').JobSnapshot>} */
    snapshot: async (id, ctx) => {
      const svc = taskServiceFor(ctx.dataRoot);
      const task = svc.getTask(id);
      if (!task) throw new Error(`Task not found: ${id}`);
      const status = mapTaskStatus(task.status);

      let feed = [];
      try {
        const { events } = svc.getSessionEvents(id, { live: status === 'working' });
        feed = events
          .slice(-50)
          .map((evt) => formatSessionEvent(evt))
          .filter((line) => line.text && line.text.trim().length > 0)
          .map((line) => ({ who: line.who, text: truncate(line.text) }));
      } catch { /* no session file yet -- feed stays empty */ }

      let result;
      if (['completed', 'failed', 'canceled'].includes(status) && task.resultData) {
        const summaryText = Array.isArray(task.resultData.summary) ? task.resultData.summary.join(' ') : '';
        const bits = [summaryText || `Task ${status}.`];
        if (typeof task.resultData.durationMs === 'number') bits.push(`${Math.round(task.resultData.durationMs / 1000)}s`);
        if (typeof task.resultData.cost?.usd === 'number') bits.push(`$${task.resultData.cost.usd.toFixed(4)}`);
        result = { text: bits.join(' -- ') };
      }

      const controls = [];
      if (status === 'working') controls.push({ action: 'abort', label: 'Abort', risk: 'write' });
      else if (status === 'submitted') controls.push({ action: 'run', label: 'Run now', risk: 'spend' });

      return {
        capability: 'task',
        id,
        title: task.title || id,
        status,
        ...(task.lastRun ? { startedAt: task.lastRun } : {}),
        ...(task.resultData?.completedAt ? { endedAt: task.resultData.completedAt } : {}),
        feed,
        ...(result ? { result } : {}),
        page: `/tasks/by-name/${encodeTaskName(id)}`,
        controls,
      };
    },
    // Reuses exactly what the 'tasks' stream topic watches (routes/task/tasks.js):
    // the whole TASKS directory, since a task's own output dir does not exist
    // until it has run once.
    watch: (id, ctx) => [path.join(ctx.dataRoot, 'TASKS')],
  },
};

/**
 * A task's session file is the Pi/Claude SDK's own event JSONL (session-events
 * route). Its exact per-event shape varies by harness and event type, so this is
 * deliberately lenient: prefer a plain `.text`, then SDK-style `content` blocks
 * (`{type:'text',text}` / `{type:'tool_use',name}` / `{type:'tool_result'}`), then a
 * plain string `content`, then fall back to the raw JSON so nothing is silently lost.
 * Pi's own file wraps each turn as `{type:'message', message:{role, content}}` with
 * `toolCall` blocks and `toolResult` messages, and interleaves bookkeeping events
 * (session, model_change, thinking_level_change) that carry nothing to read.
 * Exported for direct testing of the mapping.
 */
const PI_BOOKKEEPING = new Set(['session', 'model_change', 'thinking_level_change']);

export function formatSessionEvent(evt) {
  if (!evt || typeof evt !== 'object') return { who: undefined, text: String(evt) };
  if (PI_BOOKKEEPING.has(evt.type)) return { who: evt.type, text: '' };
  if (evt.type === 'message' && evt.message && typeof evt.message === 'object') evt = evt.message;
  if (evt.role === 'toolResult') return { who: evt.role, text: '[tool result]' };
  const who = evt.role || evt.type;
  if (typeof evt.text === 'string') return { who, text: evt.text };
  if (Array.isArray(evt.content)) {
    const parts = [];
    for (const block of evt.content) {
      if (!block) continue;
      if (typeof block.text === 'string') parts.push(block.text);
      else if (block.type === 'tool_use' || block.type === 'toolCall') parts.push(`[tool: ${block.name || 'unknown'}]`);
      else if (block.type === 'tool_result') parts.push('[tool result]');
    }
    if (parts.length) return { who, text: parts.join(' ') };
  }
  if (typeof evt.content === 'string') return { who, text: evt.content };
  return { who, text: JSON.stringify(evt) };
}
