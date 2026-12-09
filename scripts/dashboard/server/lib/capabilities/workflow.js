/**
 * capabilities/workflow.js -- the 'workflow' chat capability (plan
 * docs/plans/2026-09-28-chat-capabilities.md, step 3b).
 *
 * Every ACTION is a thin call to the existing /api/workflows routes
 * (routes/orchestration/workflows.js) through ctx.api -- nothing here
 * reimplements workflow-service.js for the actions.
 *
 * CREATING a workflow stays out of scope for the same reason as ralph loops:
 * it needs a multi-paragraph project brief, a typing-surface job.
 *
 * job.snapshot/watch read workflow state straight off disk through `loadWorkflow` /
 * `loadOrCreateState` (scripts/supervisor/workflow-state.js) -- the exact two
 * functions `WorkflowService#getWorkflow` calls for state -- rather than
 * round-tripping through HTTP on every poll. They do NOT go through
 * `new WorkflowService(...)`: that constructor calls `reconcileWorkflows()`,
 * which treats ANY persisted `status: 'running'` as a zombie from a crashed
 * process (no `_runningWorkflows` entry exists on a freshly-constructed
 * instance) and flips it to `halted` on the spot -- exactly the status this job
 * adapter is polled to report. A snapshot must read state, never mutate it.
 * Unlike tasks and Ralph loops, a workflow has no stream-hub topic of its own
 * (plan section 8's Risk note covers only council for this); `watch` names the
 * workflow's own state and log files, the natural analog.
 */
import fs from 'fs';
import path from 'path';
import { loadWorkflow, loadOrCreateState } from '../../../../supervisor/workflow-state.js';

function truncate(text, max = 2000) {
  if (typeof text !== 'string') return text;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** Same folder-or-id resolution `WorkflowService#_resolveDir` uses, needed here only to
 *  locate the directory for `watch` without an HTTP round trip. Returns null, never throws. */
function resolveWorkflowDir(dataRoot, idOrFolder) {
  const workflowsDir = path.join(dataRoot, 'WORKFLOWS');
  const byFolder = path.join(workflowsDir, idOrFolder);
  if (fs.existsSync(path.join(byFolder, 'workflow.json'))) return byFolder;
  if (!fs.existsSync(workflowsDir)) return null;
  for (const entry of fs.readdirSync(workflowsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const wfPath = path.join(workflowsDir, entry.name, 'workflow.json');
    if (!fs.existsSync(wfPath)) continue;
    try {
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      if (wf.id === idOrFolder) return path.join(workflowsDir, entry.name);
    } catch { /* skip malformed */ }
  }
  return null;
}

function summarizeWorkflow(w) {
  const bits = [`- ${w.name} [${w.id}] status=${w.status}`];
  if (w.currentPhase) bits.push(`phase=${w.currentPhase}`);
  bits.push(`phases=${w.phaseCount}`);
  return bits.join(' ');
}

/**
 * Real `workflow-state.json` status values (workflow-state.js/workflow-graph-runner.js:
 * idle/pending/running/halted/complete/failed) mapped onto the frozen JobSnapshot status
 * enum (plan 6.6). 'halted' splits in two by `haltReason`: `stopWorkflow` stamps
 * 'user_stopped' on a manual stop (-> canceled); every other halt (a gate exhausted, a
 * gate evaluator failure, a failed phase, or none recorded) means the run stopped for a
 * reason a human needs to look at (-> input_required). Exported so the mapping can be
 * mutation-checked directly.
 */
export function mapWorkflowStatus(state) {
  switch (state.status) {
    case 'running': return 'working';
    case 'complete': return 'completed';
    case 'failed': return 'failed';
    case 'halted': return state.haltReason === 'user_stopped' ? 'canceled' : 'input_required';
    case 'pending':
    case 'idle':
    default:
      return 'submitted';
  }
}

export default {
  id: 'workflow',
  title: 'Workflow',
  description: 'List, start and stop multi-phase Ralph workflows. Creating a new workflow '
    + 'stays out of scope in v1 -- it needs a multi-paragraph project brief.',
  page: (id) => `/workflows/${id}`,

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'List workflows with their status and phase.',
      run: async (_params, ctx) => {
        const workflows = await ctx.api('GET', '/api/workflows');
        if (!workflows.length) return { text: 'No workflows exist yet.' };
        const shown = workflows.slice(0, 20);
        const more = workflows.length > shown.length ? `\n(${workflows.length - shown.length} more not shown)` : '';
        return { text: `${workflows.length} workflow(s):\n${shown.map(summarizeWorkflow).join('\n')}${more}` };
      },
    },

    status: {
      risk: 'read',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Workflow id or folder name' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: "Get one workflow's status and current phase.",
      run: async (params, ctx) => {
        const wf = await ctx.api('GET', `/api/workflows/${encodeURIComponent(params.id)}`);
        const parts = [`${wf.name} [${wf.id}]`, `status=${wf.state?.status}`];
        if (wf.state?.currentPhase) parts.push(`phase=${wf.state.currentPhase}`);
        if (typeof wf.state?.cost?.total === 'number') parts.push(`cost=$${wf.state.cost.total.toFixed(2)}`);
        return { text: parts.join(', ') };
      },
    },

    start: {
      risk: 'spend',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Workflow id or folder name' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Start (or resume a halted) workflow.',
      describe: (params) => `Start workflow ${params.id}. This runs multiple agent branches and spends money.`,
      run: async (params, ctx) => {
        await ctx.api('POST', `/api/workflows/${encodeURIComponent(params.id)}/start`);
        return { text: `Workflow ${params.id} started.`, job: { id: params.id } };
      },
    },

    stop: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Workflow id or folder name' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Stop a running workflow.',
      run: async (params, ctx) => {
        await ctx.api('POST', `/api/workflows/${encodeURIComponent(params.id)}/stop`);
        return { text: `Workflow ${params.id} stopped.` };
      },
    },
  },

  job: {
    /** @returns {Promise<import('./index.js').JobSnapshot>} */
    snapshot: async (id, ctx) => {
      const dir = resolveWorkflowDir(ctx.dataRoot, id);
      if (!dir) throw new Error(`Workflow not found: ${id}`);
      const wf = loadWorkflow(dir);
      const state = loadOrCreateState(dir, wf);
      const status = mapWorkflowStatus(state);

      let feedLines = [];
      const logPath = path.join(dir, 'workflow.log');
      if (fs.existsSync(logPath)) feedLines = fs.readFileSync(logPath, 'utf8').split('\n');
      const feed = feedLines
        .filter((line) => typeof line === 'string' && line.trim().length > 0)
        .slice(-50)
        .map((text) => ({ text: truncate(text) }));

      let progress;
      if (Array.isArray(wf.phases) && wf.phases.length > 0) {
        const idx = state.currentPhase ? wf.phases.findIndex((p) => p.id === state.currentPhase) : -1;
        progress = {
          done: idx >= 0 ? idx + 1 : 0,
          total: wf.phases.length,
          ...(idx >= 0 ? { label: wf.phases[idx].name } : {}),
        };
      }

      let result;
      if (['completed', 'failed', 'canceled', 'input_required'].includes(status) && (state.stoppedBy || state.haltReason)) {
        const bits = [state.stoppedBy || state.haltReason];
        if (typeof state.cost?.total === 'number') bits.push(`$${state.cost.total.toFixed(2)}`);
        result = { text: bits.join(', ') };
      }

      const controls = [];
      if (status === 'working') controls.push({ action: 'stop', label: 'Stop', risk: 'write' });
      else controls.push({ action: 'start', label: 'Start', risk: 'spend' });

      return {
        capability: 'workflow',
        id,
        title: wf.name,
        status,
        ...(state.startedAt ? { startedAt: state.startedAt } : {}),
        ...(progress ? { progress } : {}),
        feed,
        ...(result ? { result } : {}),
        page: `/workflows/${id}`,
        controls,
      };
    },
    watch: (id, ctx) => {
      const dir = resolveWorkflowDir(ctx.dataRoot, id);
      return dir ? [path.join(dir, 'workflow-state.json'), path.join(dir, 'workflow.log')] : [];
    },
  },
};
