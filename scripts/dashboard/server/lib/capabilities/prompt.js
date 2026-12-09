/**
 * capabilities/prompt.js -- the 'prompt' chat capability (plan
 * docs/plans/2026-09-28-chat-capabilities.md, step 3a).
 *
 * MEASURED, not assumed (routes/content/prompts.js, core/prompt-catalog.js,
 * .pi/skills/exsecai-operate/references/sections/prompts.md): a prompt is a
 * reusable Markdown TEMPLATE, not a runnable job. There is no REST route that
 * fires one and returns a run id -- `POST /:id/use` only stamps a "Last Used"
 * timestamp, `POST /:id/schedule` arms it on the supervisor's own clock, and
 * `GET /:id/runs` lists past SCHEDULED runs after the fact. "Running" a
 * prompt from chat has always meant handing its text to the agent to follow
 * (see prompt-catalog.js#formatPromptCatalog: "Read its file and follow it
 * exactly"). So `run` here is a READ action -- it resolves and returns the
 * prompt text for the calling agent to act on, and starts nothing. It
 * deliberately does NOT call `/:id/use`: that is a write, and folding a write
 * into an action declared 'read' is exactly the "control reads as one thing,
 * does another" defect this repo's AGENTS.md warns about.
 */
import path from 'path';
import {
  findPromptFile, parsePromptFromFile, listPromptRuns, getPromptOutputDir,
} from '../../../../core/prompt-catalog.js';

function truncate(text, max = 4000) {
  if (typeof text !== 'string') return text;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** Fill {{var}} placeholders from an input object; leaves unknown ones as-is. */
function fillVariables(text, input) {
  if (!input || typeof input !== 'object') return text;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name) => (
    Object.prototype.hasOwnProperty.call(input, name) ? String(input[name]) : whole
  ));
}

/**
 * Parse the `input` param. It is declared `type: 'string'` because the
 * registry's params schema subset (capabilities/validate.js) has no object
 * type -- so a variable map travels as a JSON string. A trust-boundary value
 * (comes from the calling agent): invalid JSON or a non-object fails fast
 * rather than being silently ignored.
 */
function parseInput(raw) {
  if (raw === undefined) return undefined;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('input must be a JSON object string, e.g. {"name":"Owner"}'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('input must be a JSON object string, e.g. {"name":"Owner"}');
  }
  return parsed;
}

/**
 * Prompts have no live status of their own (see file header) -- only "has it
 * ever recorded a scheduled run". Exported so the mapping can be
 * mutation-checked directly (mirrors task.js#mapTaskStatus).
 */
export function mapPromptJobStatus(hasRecordedRun) {
  return hasRecordedRun ? 'completed' : 'submitted';
}

function summarizePrompt(p) {
  const bits = [`- ${p.title} [${p.id}]`, `folder=${p.folder}`];
  if (p.schedule) bits.push(`schedule=${p.schedule}${p.nextRun ? ` next=${p.nextRun}` : ''}`);
  if (p.status) bits.push(`status=${p.status}`);
  return bits.join(' ');
}

/** Resolve a prompt from the full list by id, or by an exact case-insensitive title match. */
function findByIdOrName(prompts, { id, name }) {
  if (id) return prompts.find((p) => p.id === id) || null;
  if (name) {
    const needle = String(name).trim().toLowerCase();
    const matches = prompts.filter((p) => p.title.toLowerCase() === needle);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new Error(`Multiple prompts are titled "${name}"; use its id`);
  }
  return null;
}

export default {
  id: 'prompt',
  title: 'Prompt',
  description: 'List, read and hand off saved prompt recipes (reusable instruction templates).',
  page: () => '/prompts', // no per-prompt route exists -- the library is one list page

  actions: {
    list: {
      risk: 'read',
      params: { type: 'object', properties: {}, additionalProperties: false },
      summary: 'List saved prompts (title, folder, schedule).',
      run: async (_params, ctx) => {
        const prompts = await ctx.api('GET', '/api/prompts');
        if (!prompts.length) return { text: 'No saved prompts exist yet.' };
        const shown = prompts.slice(0, 30);
        const more = prompts.length > shown.length ? `\n(${prompts.length - shown.length} more not shown)` : '';
        return { text: `${prompts.length} prompt(s):\n${shown.map(summarizePrompt).join('\n')}${more}` };
      },
    },

    get: {
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Prompt id (uuid)' },
          name: { type: 'string', description: 'Exact prompt title, used when id is not known' },
        },
        additionalProperties: false,
      },
      summary: 'Get one prompt\'s text (capped).',
      run: async (params, ctx) => {
        const prompts = await ctx.api('GET', '/api/prompts');
        const prompt = findByIdOrName(prompts, params);
        if (!prompt) throw new Error(`Prompt not found: ${params.id || params.name || '(none given)'}`);
        let text = `"${prompt.title}" [${prompt.id}] folder=${prompt.folder}`;
        if (prompt.schedule) text += ` schedule=${prompt.schedule}`;
        if (prompt.variables?.length) text += `\nVariables: ${prompt.variables.join(', ')}`;
        text += `\n\n${truncate(prompt.text)}`;
        return { text };
      },
    },

    run: {
      // See file header: prompts have no run-as-job route, so this READS and
      // resolves the template text rather than starting anything.
      risk: 'read',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Prompt id (uuid)' },
          name: { type: 'string', description: 'Exact prompt title, used when id is not known' },
          input: { type: 'string', description: 'JSON object string of values to fill the prompt\'s {{variables}}, e.g. {"name":"Owner"}' },
        },
        additionalProperties: false,
      },
      summary: 'Resolve a prompt\'s text (with variables filled) for the agent to follow. Starts nothing.',
      run: async (params, ctx) => {
        const prompts = await ctx.api('GET', '/api/prompts');
        const prompt = findByIdOrName(prompts, params);
        if (!prompt) throw new Error(`Prompt not found: ${params.id || params.name || '(none given)'}`);
        const input = parseInput(params.input);
        const filled = fillVariables(prompt.text, input);
        return {
          text: `Prompt "${prompt.title}" [${prompt.id}]. Follow these instructions:\n\n${filled}`,
        };
      },
    },
  },

  // Prompts have no live job lifecycle (see file header): `run` above starts
  // nothing and returns no job id. This adapter instead gives the same
  // observability the other capabilities get, but keyed to a prompt id and
  // fed from its RECORDED SCHEDULED runs (core/prompt-catalog.js#listPromptRuns) --
  // the only run history a prompt ever has. It is not reachable from `run`.
  job: {
    snapshot: async (id, ctx) => {
      const tasksDir = path.join(ctx.dataRoot, 'TASKS');
      const found = findPromptFile(tasksDir, id);
      if (!found) throw new Error(`Prompt not found: ${id}`);
      const prompt = parsePromptFromFile(found.filePath, found.fileName, found.content);
      const runs = listPromptRuns(tasksDir, id); // newest first
      const latest = runs[0];
      const feed = latest
        ? latest.files.map((f) => ({ ts: f.mtime, who: latest.date, text: f.name }))
        : [];
      return {
        capability: 'prompt',
        id,
        title: prompt?.title || id,
        status: mapPromptJobStatus(Boolean(latest)),
        feed,
        ...(latest ? { result: { text: `Last recorded run ${latest.date}: ${latest.files.map((f) => f.name).join(', ')}` } } : {}),
        page: '/prompts',
        controls: [],
      };
    },
    watch: (id, ctx) => {
      const tasksDir = path.join(ctx.dataRoot, 'TASKS');
      const dir = getPromptOutputDir(tasksDir, id);
      return dir ? [dir] : [];
    },
  },
};
