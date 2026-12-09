/**
 * Singleton model catalog for the dashboard server.
 * Initialised once at startup via initModelCatalog(); all routes share the same registry.
 */
import { initSDKInfra, clearSDKInfraCache } from './pi-sdk-adapter.js';

let _registry = null;

/**
 * Build and cache the model registry.
 * Must be called once at server startup before any route uses getAllModels/resolveModelSpec.
 * @param {string} projectRoot
 * @param {object} [seams] - injected for tests; production passes nothing
 * @param {Function} [seams.buildInfra] - defaults to the real initSDKInfra
 */
export async function initModelCatalog(projectRoot, { buildInfra = initSDKInfra } = {}) {
  const { modelRegistry } = await buildInfra(projectRoot, { logPrefix: '[ModelCatalog]' });
  _registry = modelRegistry;
  console.log('[ModelCatalog] Registry initialised');
}

/**
 * Rebuild the registry against the world as it is NOW.
 *
 * A provider can register its models from the network at extension-load time
 * (`hub-auto-discovery` fetches localhost:8765 with a 3s abort). Since
 * 2026-10-13 it falls back to its last-known-good roster
 * (`~/.pi/agent/extensions/hub-auto-discovery/hub-models-cache.json`) when the
 * hub is down, so a dashboard that boots before the hub still has the hub
 * models; the provider is empty only if the hub has never answered on this
 * machine. A refresh is still what picks up a roster the hub CHANGED while
 * this process was running. `pi` re-runs discovery on every invocation.
 *
 * THE CACHE IS CLEARED FIRST, AND THAT ORDER IS LOAD-BEARING. This singleton is
 * what the picker reads; every agent session resolves its model through
 * `getSharedSDKInfra`'s separate cache (`agent-bootstrap.js`). Rebuilding only
 * the singleton would offer models that each new session then fails to resolve.
 *
 * Costs ~1s of blocked event loop (`resourceLoader.reload()` re-scans every
 * skill and extension), so this belongs on an explicit user action -- never a
 * timer, and never the GET path.
 *
 * @param {string} projectRoot
 * @param {object} [seams] - injected for tests; production passes nothing
 * @param {Function} [seams.buildInfra] - defaults to the real initSDKInfra
 * @param {Function} [seams.clearCache] - defaults to the real clearSDKInfraCache
 * @returns {Promise<{ all: number, available: number }>} counts after the rebuild
 */
export async function refreshModelCatalog(
  projectRoot,
  { buildInfra = initSDKInfra, clearCache = clearSDKInfraCache } = {},
) {
  clearCache();
  const { modelRegistry } = await buildInfra(projectRoot, { logPrefix: '[ModelCatalog]' });
  _registry = modelRegistry;
  const counts = { all: getAllModels().length, available: getAvailableModels().length };
  console.log(`[ModelCatalog] Registry refreshed: ${counts.available}/${counts.all} models available`);
  return counts;
}

/**
 * Returns all known models as plain objects.
 * @returns {Array<{ provider: string, id: string, name: string, api: string, contextWindow?: number, maxTokens?: number, cost?: object }>}
 */
export function getAllModels() {
  if (!_registry) return [];
  try {
    return _registry.getAll().map(m => ({
      provider: m.provider,
      id: m.id,
      name: m.name || m.id,
      api: m.api,
      reasoning: m.reasoning || false,
      input: m.input,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      cost: m.cost,
    }));
  } catch {
    return [];
  }
}

/**
 * Returns only models that have auth configured (API key or OAuth).
 * @returns {Array<{ provider: string, id: string, name: string, api: string, available: boolean, contextWindow?: number, maxTokens?: number, cost?: object }>}
 */
export function getAvailableModels() {
  if (!_registry) return [];
  try {
    return _registry.getAvailable().map(m => ({
      provider: m.provider,
      id: m.id,
      name: m.name || m.id,
      api: m.api,
      reasoning: m.reasoning || false,
      input: m.input,
      available: true,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      cost: m.cost,
    }));
  } catch {
    return [];
  }
}

/**
 * Split "provider/modelId" spec and find the model in the given registry.
 * Pure function -- no singleton dependency. Usable from any context (supervisor, councils, etc.).
 * @param {string} spec  e.g. "anthropic/claude-sonnet-4-6"
 * @param {object} registry  ModelRegistry instance
 * @returns {object|null}
 */
export function parseModelSpec(spec, registry) {
  if (!spec || !registry) return null;
  const slash = spec.indexOf('/');
  if (slash < 1) return null;
  const provider = spec.slice(0, slash);
  const modelId = spec.slice(slash + 1);
  try {
    return registry.find(provider, modelId) || null;
  } catch {
    return null;
  }
}

/** Edit distance between two strings (insert/delete/substitute = 1). */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * The registry specs closest to `spec`, nearest first -- what a "not found"
 * error offers, because the usual cause is an upstream rename
 * (deepseek-v4-flash -> deepseek-v4.1-flash), not a typo the owner made.
 * @param {string} spec
 * @param {object} registry  ModelRegistry instance
 * @param {number} [limit]
 * @returns {string[]}
 */
export function suggestModelSpecs(spec, registry, limit = 3) {
  const all = registry?.getAll?.() || [];
  return all
    .map((m) => `${m.provider}/${m.id}`)
    .map((s) => ({ s, d: editDistance(spec.toLowerCase(), s.toLowerCase()) }))
    .sort((x, y) => x.d - y.d)
    .slice(0, limit)
    .map((x) => x.s);
}

/**
 * A configured model that the registry does not have. Thrown instead of
 * falling through to another tier or letting the pi SDK pick a provider: a
 * silent substitute is how a renamed hub model became a dead openai-codex
 * session that answered every turn with nothing (2026-10-17).
 */
export class ModelNotFoundError extends Error {
  /**
   * @param {string} spec  the "provider/modelId" that did not resolve
   * @param {string} source  where it was configured, in words the owner can act on
   * @param {object} registry
   */
  constructor(spec, source, registry) {
    const suggestions = suggestModelSpecs(spec, registry);
    super(`Model "${spec}" (${source}) is not in the model registry.`
      + (suggestions.length ? ` Closest available: ${suggestions.join(', ')}.` : '')
      + ' Pick another model or fix that setting.');
    this.name = 'ModelNotFoundError';
    this.spec = spec;
    this.source = source;
    this.suggestions = suggestions;
  }
}

/**
 * One tier of the cascade: a "provider/modelId" (or nothing) and, in words the
 * owner can act on, where it was set.
 * @typedef {{ spec: string|null|undefined, source: string }} ModelTier
 */

/**
 * Which tier of THE ONE MODEL CASCADE (below) decides: the first SET one of the
 * surface's `overrides`, the Settings `default_model`, pi's settings.json default.
 * Not checked against the registry -- `resolveConfiguredModel` does that. Null
 * when no tier is set. Also what the chat composer's "Default (...)" names
 * (`GET /api/chat/default-models`), so the label and the session cannot disagree.
 * @param {{ overrides?: ModelTier[], advSettings?: object, settingsManager?: object }} args
 * @returns {{ spec: string, source: string }|null}
 */
export function selectModelTier({ overrides = [], advSettings, settingsManager }) {
  const piProvider = settingsManager?.getDefaultProvider?.();
  const piModelId = settingsManager?.getDefaultModel?.();
  const tiers = [
    ...overrides,
    { spec: advSettings?.default_model, source: 'Settings default_model in CONFIG/advanced-settings.json' },
    { spec: piProvider && piModelId ? `${piProvider}/${piModelId}` : null, source: 'pi defaultModel in ~/.pi/agent/settings.json' },
  ];
  return tiers.find((t) => t.spec) ?? null;
}

/**
 * THE ONE MODEL CASCADE. A surface's own `overrides` (highest first: a task's
 * Model: field, an agent's model:, a chat or seat pick), then the Settings
 * `default_model`, then pi's settings.json default.
 *
 * The first tier that is SET decides. A set tier whose model the registry lacks
 * throws `ModelNotFoundError` instead of falling through, and nothing set at all
 * throws too, so this never returns a null model -- a fall-through is how a
 * renamed hub model became a session on a provider nobody chose (2026-10-17).
 *
 * @param {{ overrides?: ModelTier[], advSettings?: object, settingsManager?: object, modelRegistry: object, parse?: typeof parseModelSpec }} args
 *   `overrides` are the surface's own tiers, most specific first; `advSettings`
 *   is the DATA root's; `settingsManager` is pi's (getDefaultProvider / getDefaultModel).
 * @returns {{ model: object, source: string }}
 */
export function resolveConfiguredModel({ overrides = [], advSettings, settingsManager, modelRegistry, parse = parseModelSpec }) {
  const tier = selectModelTier({ overrides, advSettings, settingsManager });
  if (!tier) {
    throw new Error('No model configured: set a default model in Settings (default_model in CONFIG/advanced-settings.json).');
  }
  return { model: requireModelSpec(tier.spec, tier.source, modelRegistry, parse), source: tier.source };
}

/**
 * Resolve a spec the owner (or an agent) explicitly set, or throw
 * `ModelNotFoundError` naming where it was set. The one "a named model must
 * exist" check: a null here is never quietly replaced by another model.
 * @param {string} spec
 * @param {string} source  where it was set, in words the owner can act on
 * @param {object} modelRegistry
 * @param {(spec: string, registry: object) => object|null} [parse]
 * @returns {object}
 */
export function requireModelSpec(spec, source, modelRegistry, parse = parseModelSpec) {
  const model = parse(spec, modelRegistry);
  if (!model) throw new ModelNotFoundError(spec, source, modelRegistry);
  return model;
}

/**
 * Which harness's model names this catalog can CHECK, keyed by every harness in
 * `agent-harness.js#AGENT_HARNESSES` (pinned by test/agent-harness.test.js, so a new
 * harness must say which it is). `'registry'`: the pi model registry above.
 * `null`: NO catalog exists for that harness in this codebase -- claude-code's model
 * is a free string handed to `claude --model` (`chat_claude_model`,
 * `claude_code_default_model`, a chat's `model`), so a name for it cannot be
 * verified before the CLI runs and refuses it.
 */
export const HARNESS_MODEL_CATALOG = Object.freeze({ 'pi': 'registry', 'claude-code': null });

/**
 * Why `spec` is not a model the `harness` can run, or null when it is -- or when that
 * harness has no catalog to check against (see HARNESS_MODEL_CATALOG). A refusal names
 * the closest catalogued names, because the usual cause is an upstream rename.
 * @param {string} harness  one of AGENT_HARNESSES
 * @param {string} spec  e.g. "anthropic/claude-sonnet-4-6"
 * @returns {string|null}
 * @throws for a harness with no entry, and when the registry was never initialised
 */
export function harnessModelError(harness, spec) {
  if (!Object.prototype.hasOwnProperty.call(HARNESS_MODEL_CATALOG, harness)) {
    throw new Error(`model-catalog.js#HARNESS_MODEL_CATALOG has no entry for harness "${harness}"`);
  }
  if (HARNESS_MODEL_CATALOG[harness] === null) return null;
  if (!_registry) throw new Error('the model catalog is not initialised (initModelCatalog runs at server boot)');
  if (parseModelSpec(spec, _registry)) return null;
  const closest = suggestModelSpecs(spec, _registry);
  return `model "${spec}" is not in the ${harness} model catalog`
    + (closest.length ? `; closest: ${closest.join(', ')}` : '');
}

/**
 * Split "provider/modelId" spec and find the model in the singleton registry.
 * Returns the Model object or null.
 * @param {string} spec  e.g. "anthropic/claude-sonnet-4-6"
 * @returns {object|null}
 */
export function resolveModelSpec(spec) {
  return parseModelSpec(spec, _registry);
}
