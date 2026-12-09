/**
 * council-builder.js -- validate + normalize a council config produced by the
 * main chat agent (build-via-chat) or a raw API body, before it reaches the
 * store. Fail-fast: explicitly invalid enums are rejected (400), not coerced.
 */
import { CouncilError } from './council-errors.js';

const BACKENDS = ['pi', 'claude'];
const TOOLS = ['none', 'read-only', 'full'];
const WORKFLOWS = ['full', 'quick', 'debate-to-consensus', 'fanout'];

/**
 * @param {object} config { name?, question?, brief?, panel:[...], workflow?, rounds? }
 * @returns {object} a clean council-create input (store normalizes seat defaults)
 */
export function normalizeConfig(config) {
  if (!config || typeof config !== 'object') {
    throw new CouncilError('Council config must be an object', 400);
  }
  const name = String(config.name || '').trim();
  const question = String(config.question || '').trim();
  if (!name && !question) {
    throw new CouncilError('Council config needs a name or a question', 400);
  }
  if (!Array.isArray(config.panel) || config.panel.length === 0) {
    throw new CouncilError('Council config needs a non-empty panel', 400);
  }
  const panel = config.panel.map((s, i) => {
    if (!s || typeof s !== 'object') throw new CouncilError(`Seat ${i} must be an object`, 400);
    if (s.backend != null && !BACKENDS.includes(s.backend)) {
      throw new CouncilError(`Seat ${i}: invalid backend "${s.backend}"`, 400);
    }
    if (s.tools != null && !TOOLS.includes(s.tools)) {
      throw new CouncilError(`Seat ${i}: invalid tools "${s.tools}"`, 400);
    }
    return s;
  });
  if (config.workflow != null && !WORKFLOWS.includes(config.workflow)) {
    throw new CouncilError(`Invalid workflow "${config.workflow}"`, 400);
  }
  return {
    name: name || question,
    question: question || name,
    brief: config.brief != null ? String(config.brief) : null,
    panel,
    workflow: config.workflow || 'full',
    rounds: Number.isFinite(config.rounds) ? config.rounds : undefined,
  };
}

/**
 * Map AiExpandService('suggest-archetypes') output to a council panel.
 * @param {{archetypes:Array<{name,persona,temperature,color}>}} expanded
 * @returns {Array<object>} seats
 */
export function archetypesToPanel(expanded) {
  const arr = (expanded && expanded.archetypes) || [];
  return arr.map((a) => ({
    label: a.name || 'Voice',
    persona: a.persona || `You are ${a.name || 'a panelist'}.`,
    temperature: typeof a.temperature === 'number' ? a.temperature : 0.7,
    backend: 'pi',
    tools: 'none',
  }));
}
