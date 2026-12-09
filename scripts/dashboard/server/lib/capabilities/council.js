/**
 * capabilities/council.js -- the 'council' chat capability (plan
 * docs/plans/2026-09-28-chat-capabilities.md, step 3a). Every action is a thin
 * call to the existing /api/councils routes through ctx.api; nothing here
 * reimplements council-service.js or council-store.js logic for the ACTIONS.
 *
 * job.snapshot/watch are the one exception: per the plan's section 8 risk
 * note, council deliberation streams on a per-council SSE, not the hub, so the
 * job adapter reads the council's persisted state straight off disk (reusing
 * council-store.js, never re-parsing council.json by hand) rather than
 * round-tripping through HTTP.
 */
import path from 'path';
import * as store from '../council/council-store.js';

// Real council.json status vocabulary (council-store.js normalizeCouncil,
// council-service.js#start/_startRun, council-engine.js) mapped onto the
// frozen JobSnapshot status enum (plan 6.6). A council has no
// 'input_required' equivalent -- it never asks the user anything mid-run --
// so that JobSnapshot value is never produced here.
const STATUS_MAP = {
  idle: 'submitted',
  running: 'working',
  complete: 'completed',
  failed: 'failed',
  stopped: 'canceled',
};

/** Exported so the status mapping can be mutation-checked directly (mirrors task.js#mapTaskStatus). */
export function mapCouncilStatus(status) {
  return STATUS_MAP[status] || 'working';
}

function truncate(text, max = 2000) {
  if (typeof text !== 'string') return text;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function summarizeCouncil(c) {
  const round = c.currentRound || 0;
  return `- ${c.name} [${c.id}] status=${c.status} round=${round}/${c.rounds} panel=${c.panelCount ?? (c.panel ? c.panel.length : '?')}`;
}

/**
 * Resolve the seats for `convene`, per the plan's "seats? count or template
 * name" -- expressed as two separate optional params (`template`, `seatCount`)
 * rather than one polymorphic `seats` field, because the registry's params
 * schema subset (capabilities/validate.js) has no union type and cannot
 * express "string or number or array of objects" as a single property:
 *   - `template` given -> passed through as `template` on create, no network call
 *   - `seatCount` given (or neither given) -> ask /suggest-panel for a panel,
 *     exactly as the dashboard's own "Suggest panel" button does, then keep
 *     the first `seatCount` seats when given
 */
async function resolveConvenePanel(question, { template, seatCount }, ctx) {
  if (typeof template === 'string' && template.trim()) {
    return { template: template.trim() };
  }
  const suggestion = await ctx.api('POST', '/api/councils/suggest-panel', { question });
  const panel = Array.isArray(suggestion?.panel) ? suggestion.panel : [];
  const trimmed = Number.isInteger(seatCount) && seatCount > 0 ? panel.slice(0, seatCount) : panel;
  if (!trimmed.length) throw new Error('Could not suggest a panel for this question; supply a template instead');
  return { panel: trimmed };
}

export default {
  id: 'council',
  title: 'Council',
  description: 'Convene and run multi-agent councils that deliberate a question and produce a verdict.',
  page: (id) => `/councils/${id}`,

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'List recent councils with their status.',
      run: async (_params, ctx) => {
        const councils = await ctx.api('GET', '/api/councils');
        if (!councils.length) return { text: 'No councils exist yet.' };
        const recent = councils.slice(0, 10);
        const more = councils.length > recent.length ? `\n(${councils.length - recent.length} more not shown)` : '';
        return { text: `${councils.length} council(s):\n${recent.map(summarizeCouncil).join('\n')}${more}` };
      },
    },

    get: {
      risk: 'read',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Council id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Get one council\'s status, and its verdict if it has finished.',
      run: async (params, ctx) => {
        const c = await ctx.api('GET', `/api/councils/${encodeURIComponent(params.id)}`);
        const round = c.currentRound || 0;
        let text = `"${c.question}" [${c.id}] status=${c.status}, round ${round}/${c.rounds}, ${c.panel?.length ?? 0} seat(s).`;
        if (c.verdict?.markdown) text += `\n\nVerdict:\n${truncate(c.verdict.markdown, 4000)}`;
        return { text };
      },
    },

    convene: {
      risk: 'spend',
      // The card is titled by the question ("Move to HQ?"), not "Council: convene".
      title: (params) => params.question,
      params: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question the panel deliberates' },
          name: { type: 'string', description: 'Council name; defaults to the question' },
          template: { type: 'string', description: 'Use this named council template\'s panel instead of an AI-suggested one' },
          seatCount: { type: 'integer', minimum: 1, maximum: 8, description: 'Seats to keep from an AI-suggested panel (ignored when template is given)' },
          rounds: { type: 'integer', minimum: 1, maximum: 12 },
          workflow: { type: 'string', enum: ['full', 'quick', 'debate-to-consensus', 'fanout'] },
        },
        required: ['question'],
        additionalProperties: false,
      },
      summary: 'Create and immediately start a council to deliberate a question.',
      describe: (params) => {
        const roundsPart = params.rounds ? `, ${params.rounds} round(s)` : '';
        const seatsPart = params.template ? `, template "${params.template}"`
          : Number.isInteger(params.seatCount) ? `, ${params.seatCount} seat(s)`
          : ', a suggested panel';
        return `Convene a council on "${params.question}"${seatsPart}${roundsPart}. This spends money and starts running immediately.`;
      },
      run: async (params, ctx) => {
        const question = params.question && String(params.question).trim();
        if (!question) throw new Error('question is required');
        const picked = await resolveConvenePanel(question, params, ctx);
        const body = {
          name: (params.name && String(params.name).trim()) || question,
          question,
          workflow: params.workflow || 'quick',
          ...(params.rounds ? { rounds: params.rounds } : {}),
          ...picked,
        };
        const created = await ctx.api('POST', '/api/councils', body);
        await ctx.api('POST', `/api/councils/${encodeURIComponent(created.id)}/start`);
        const seatCount = picked.panel ? picked.panel.length : '';
        return {
          text: `Council "${created.name}" [${created.id}] started${seatCount ? ` with ${seatCount} seat(s)` : ''}.`,
          job: { id: created.id },
        };
      },
    },

    start: {
      risk: 'spend',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Council id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Start an existing, idle council.',
      describe: (params) => `Start council ${params.id}. This wipes its existing transcript and verdict, then spends money running it.`,
      run: async (params, ctx) => {
        await ctx.api('POST', `/api/councils/${encodeURIComponent(params.id)}/start`);
        return { text: `Council ${params.id} started.`, job: { id: params.id } };
      },
    },

    stop: {
      risk: 'write',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Council id' } },
        required: ['id'],
        additionalProperties: false,
      },
      summary: 'Stop a running council.',
      run: async (params, ctx) => {
        const result = await ctx.api('POST', `/api/councils/${encodeURIComponent(params.id)}/stop`);
        return { text: `Council ${params.id} is ${result.status === 'stopping' ? 'stopping' : result.status}.` };
      },
    },

    inject: {
      risk: 'write',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Council id' },
          message: { type: 'string', description: 'Message to inject into the running deliberation' },
        },
        required: ['id', 'message'],
        additionalProperties: false,
      },
      summary: 'Inject a message into a running council.',
      run: async (params, ctx) => {
        const message = params.message && String(params.message).trim();
        if (!message) throw new Error('message is required');
        await ctx.api('POST', `/api/councils/${encodeURIComponent(params.id)}/inject`, { content: message, sender: 'user' });
        return { text: `Message injected into council ${params.id}.` };
      },
    },
  },

  job: {
    /** @returns {Promise<import('./index.js').JobSnapshot>} */
    snapshot: async (id, ctx) => {
      const folder = store.resolveFolder(ctx.dataRoot, id);
      if (!folder) throw new Error(`Council not found: ${id}`);
      const council = store.loadCouncil(ctx.dataRoot, folder);
      if (!council) throw new Error(`Council not found: ${id}`);
      const status = mapCouncilStatus(council.status);
      const feed = council.messages.slice(-50).map((m) => ({
        ts: m.ts, who: m.label, text: truncate(m.content),
      }));
      const controls = [];
      if (council.status === 'running') {
        controls.push({ action: 'stop', label: 'Stop', risk: 'write' });
        controls.push({ action: 'inject', label: 'Inject message', risk: 'write' });
      }
      return {
        capability: 'council',
        id,
        title: council.name,
        status,
        progress: { done: council.currentRound || 0, total: council.rounds },
        feed,
        ...(council.verdict?.markdown ? { result: { text: council.verdict.markdown } } : {}),
        page: `/councils/${id}`,
        controls,
      };
    },
    watch: (id, ctx) => {
      const folder = store.resolveFolder(ctx.dataRoot, id);
      return folder ? [path.join(ctx.dataRoot, 'COUNCILS', folder)] : [];
    },
  },
};
