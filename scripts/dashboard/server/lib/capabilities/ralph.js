/**
 * capabilities/ralph.js -- the 'ralph' chat capability (plan
 * docs/plans/2026-09-28-chat-capabilities.md, step 3b).
 *
 * Every ACTION is a thin call to the existing /api/ralph-loops routes
 * (routes/orchestration/ralph-loops.js) through ctx.api -- nothing here
 * reimplements ralph-loop-service.js for the actions.
 *
 * CREATING a loop stays with the exsecai-ralph skill in v1: a new loop needs a real
 * working directory, a mode and a multi-paragraph PRD/goal/evolve spec, which is a
 * typing-surface job, not a chat action (same ruling the orchestration skill already
 * makes for councils/workflows). This capability only lists, starts and stops loops
 * that already exist.
 *
 * job.snapshot/watch read loop state straight off disk through `RalphLoopService`,
 * the same class `GET /:id` and the `ralph-loop-state:<id>` stream topic already use
 * (scripts/dashboard/server/routes/orchestration/ralph-loops.js), rather than
 * round-tripping through HTTP on every poll.
 */
import path from 'path';
import { RalphLoopService } from '../ralph-loop-service.js';

function loopServiceFor(dataRoot) {
  return new RalphLoopService(path.join(dataRoot, 'CONFIG'), dataRoot);
}

function basename(loop) {
  return (loop.directory || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || loop.name;
}

function truncate(text, max = 2000) {
  if (typeof text !== 'string') return text;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function summarizeLoop(l) {
  const bits = [`- ${basename(l)} [${l.id}] status=${l.status}`];
  if (l.mode) bits.push(`mode=${l.mode}`);
  if (typeof l.currentIteration === 'number') bits.push(`iter=${l.currentIteration}/${l.maxIterations}`);
  return bits.join(' ');
}

/**
 * Real `status` values (ralph-loop-service.js: idle/running/complete/failed) mapped
 * onto the frozen JobSnapshot status enum (plan 6.6). A loop has no distinct
 * "canceled" status field -- `stopLoop` and the initial state both write 'idle' --
 * so an idle loop that has run before (has a `lastRunAt`) is reported canceled,
 * and one that never ran is reported submitted. Exported so the mapping can be
 * mutation-checked directly.
 */
export function mapRalphStatus(loop) {
  switch (loop.status) {
    case 'running': return 'working';
    case 'complete': return 'completed';
    case 'failed': return 'failed';
    case 'idle': return loop.lastRunAt ? 'canceled' : 'submitted';
    default: return 'submitted';
  }
}

export default {
  id: 'ralph',
  title: 'Ralph Loop',
  description: 'List, start and stop Ralph autonomous coding loops. Creating a new loop '
    + 'stays with the exsecai-ralph skill in v1 -- it needs a real working directory and a '
    + 'multi-paragraph PRD/goal/evolve spec, which is a typing-surface job.',
  page: (id) => `/ralph-loops/${id}`,

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'List Ralph loops with their status and progress.',
      run: async (_params, ctx) => {
        const loops = await ctx.api('GET', '/api/ralph-loops');
        if (!loops.length) return { text: 'No Ralph loops exist yet.' };
        const shown = loops.slice(0, 20);
        const more = loops.length > shown.length ? `\n(${loops.length - shown.length} more not shown)` : '';
        return { text: `${loops.length} loop(s):\n${shown.map(summarizeLoop).join('\n')}${more}` };
      },
    },

    status: {
      risk: 'read',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Ralph loop id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: "Get one Ralph loop's status, mode and progress.",
      run: async (params, ctx) => {
        const loop = await ctx.api('GET', `/api/ralph-loops/${encodeURIComponent(params.id)}`);
        const parts = [`${basename(loop)} [${loop.id}]`, `status=${loop.status}`, `mode=${loop.mode || 'prd'}`];
        if (typeof loop.currentIteration === 'number') parts.push(`iteration=${loop.currentIteration}/${loop.maxIterations}`);
        if (typeof loop.storiesDone === 'number') parts.push(`stories=${loop.storiesDone}/${loop.storiesTotal}`);
        return { text: parts.join(', ') };
      },
    },

    start: {
      risk: 'spend',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Ralph loop id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Start an existing, idle Ralph loop.',
      describe: (params) => `Start Ralph loop ${params.id}. This runs an unbounded iterating agent `
        + 'until it finishes, decides it is done, or someone stops it.',
      run: async (params, ctx) => {
        await ctx.api('POST', `/api/ralph-loops/${encodeURIComponent(params.id)}/start`);
        return { text: `Ralph loop ${params.id} started.`, job: { id: params.id } };
      },
    },

    stop: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Ralph loop id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Stop a running Ralph loop.',
      run: async (params, ctx) => {
        const result = await ctx.api('POST', `/api/ralph-loops/${encodeURIComponent(params.id)}/stop`);
        return { text: result.killed ? `Ralph loop ${params.id} stopped.` : `Ralph loop ${params.id} was not running.` };
      },
    },
  },

  job: {
    /** @returns {Promise<import('./index.js').JobSnapshot>} */
    snapshot: async (id, ctx) => {
      const svc = loopServiceFor(ctx.dataRoot);
      const loop = svc.getLoop(id); // 404s (RalphLoopError) on an unknown id
      const status = mapRalphStatus(loop);

      const feed = (loop.output || [])
        .filter((line) => typeof line === 'string' && line.trim().length > 0)
        .slice(-50)
        .map((text) => ({ text: truncate(text) }));

      let progress;
      if (typeof loop.currentIteration === 'number' && typeof loop.maxIterations === 'number') {
        progress = { done: loop.currentIteration, total: loop.maxIterations, label: `iteration ${loop.currentIteration} of ${loop.maxIterations}` };
      } else if (typeof loop.storiesDone === 'number' && typeof loop.storiesTotal === 'number') {
        progress = { done: loop.storiesDone, total: loop.storiesTotal, label: `${loop.storiesDone} of ${loop.storiesTotal} stories` };
      }

      let result;
      if (['completed', 'failed', 'canceled'].includes(status)) {
        const bits = [];
        if (typeof loop.storiesDone === 'number' && typeof loop.storiesTotal === 'number') bits.push(`${loop.storiesDone}/${loop.storiesTotal} stories done`);
        if (typeof loop.bestScore === 'number') bits.push(`best score ${loop.bestScore}`);
        result = { text: bits.length ? bits.join(', ') : `Loop ${status}.` };
      }

      const controls = [];
      if (status === 'working') controls.push({ action: 'stop', label: 'Stop', risk: 'write' });
      else controls.push({ action: 'start', label: 'Start', risk: 'spend' });

      return {
        capability: 'ralph',
        id,
        title: basename(loop),
        status,
        ...(loop.lastRunAt ? { startedAt: loop.lastRunAt } : {}),
        ...(progress ? { progress } : {}),
        feed,
        ...(result ? { result } : {}),
        page: `/ralph-loops/${id}`,
        controls,
      };
    },
    watch: (id, ctx) => {
      let directory;
      try {
        directory = loopServiceFor(ctx.dataRoot).getLoop(id).directory;
      } catch {
        return [];
      }
      return [
        path.join(directory, 'ralph-loop.log'),
        path.join(directory, 'progress.md'),
        path.join(directory, 'evolve-state.json'),
        path.join(directory, 'goal-state.json'),
      ];
    },
  },
};
