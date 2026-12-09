/**
 * Shared bootstrap utilities for Pi SDK agent sessions.
 * Consolidates duplicated setup logic from agent-chat.js and live-assist-session.js.
 */
import {
  createAgentSession,
  createCodingTools,
  createGrepTool,
  createFindTool,
  createLsTool,
  SessionManager,
  getApiProvider,
  getSharedSDKInfra,
  makePerSessionResourceLoader,
} from '../../../core/pi-sdk-adapter.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { resolveFast, fastBlockOrEmpty } from '../../../core/fast-mode.js';
import { resolveConfiguredModel } from '../../../core/model-catalog.js';
import { createSharedAgentTools } from '../../../supervisor/shared-agent-tools.js';
import { loadBootstrapContext } from '../../../supervisor/bootstrap-context.js';
import { buildPromptCatalogBlock } from '../../../core/prompt-catalog.js';
import { searchScope } from '../../../core/memory-scope.js';
import { armLiveDeadline } from '../../../core/live-deadline.js';
import { getSharedMemoryIndex } from './memory-index-singleton.js';

/**
 * Build the default chat system-prompt context parts: the bootstrap context
 * (per the chat profile) plus the prompt recipe catalog. Used by both chat
 * bootstrap override closures. Caller is responsible for filtering Boolean.
 * @param {string} projectRoot
 * @returns {Array<string|null>}
 */
export function buildDefaultChatContext(projectRoot) {
  const settings = readAdvancedSettings(projectRoot);
  const chatProfile = settings.context_defaults?.chat || 'full';
  const bootstrap = loadBootstrapContext(chatProfile, projectRoot);
  const catalog = buildPromptCatalogBlock(projectRoot);
  return [bootstrap, catalog];
}

/**
 * Build the default tool array for an agent session.
 * @param {string} projectRoot
 * @returns {object[]}
 */
export function createDefaultTools(projectRoot) {
  return [
    ...createCodingTools(projectRoot),
    createGrepTool(projectRoot),
    createFindTool(projectRoot),
    createLsTool(projectRoot),
  ];
}

/**
 * Log diagnostic info about a model's api field and global registry state.
 * @param {object|null} model
 * @param {string} logPrefix
 */
export function logModelDiagnostic(model, logPrefix) {
  if (!model) return;
  const apiField = model.api || 'undefined';
  const providerInRegistry = !!getApiProvider(apiField);
  console.log(`${logPrefix} model api="${apiField}", provider in registry: ${providerInRegistry}`);
}

/**
 * Re-read settings from disk and resolve the configured default model.
 * Three tiers: per-surface override > global dashboard setting > Pi SDK default.
 *
 * THE FIRST TIER THAT IS SET DECIDES. If it names a model the registry does not
 * have, this throws `ModelNotFoundError` (naming the id, where it was set, and
 * the closest ids) instead of falling through: a fallthrough is how a renamed
 * hub model ended as a dead openai-codex session answering every turn with
 * nothing (2026-10-17). It never returns a null model.
 *
 * @param {string} projectRoot  where the session works (cwd, skills)
 * @param {string} logPrefix
 * @param {string|null} [modelSpec] - Tier-1 override in "provider/modelId" format
 * @param {object} [loaderOptions] - Optional overrides for DefaultResourceLoader
 * @param {function} [loaderOptions.appendSystemPromptOverride] - Custom system prompt override
 * @param {string} [dataRoot] - where CONFIG/advanced-settings.json lives; differs from
 *   projectRoot for a workspace chat or a thread (see ChatSessionManager's `dataRoot`)
 * @returns {Promise<{ model: object, provider: string, modelId: string, settingsManager: object, modelRegistry: object, resourceLoader: object, authStorage?: object, agentDir?: string, advSettings?: object }>}
 */
export async function resolveDefaultModel(projectRoot, logPrefix, modelSpec = null, loaderOptions = {}, dataRoot = projectRoot) {
  return resolveSessionModel(projectRoot, logPrefix, [{ spec: modelSpec, source: "this chat's model override" }], loaderOptions, dataRoot);
}

/**
 * `resolveDefaultModel` with the surface's own tiers (`core/model-catalog.js`
 * ModelTier, most specific first) instead of one chat override -- what a
 * subagent spawner passes `spawnSubagent`, which puts the subagent's own tier
 * on top of the data root's default and pi's.
 * @param {import('../../../core/model-catalog.js').ModelTier[]} overrides
 */
export async function resolveSessionModel(projectRoot, logPrefix, overrides, loaderOptions = {}, dataRoot = projectRoot) {
  // Default: inject chat bootstrap context into system prompt.
  // Callers can override (e.g. live-assist suppresses APPEND_SYSTEM.md entirely).
  const systemPromptOverride = loaderOptions.appendSystemPromptOverride
    || ((base) => [...base, ...buildDefaultChatContext(projectRoot)].filter(Boolean));

  // Use cached SDK infra (skills/extensions loaded once at boot) and apply the
  // per-session system-prompt override via a thin delegate loader, instead of
  // re-running the expensive resourceLoader.reload() on every session create.
  const base = await getSharedSDKInfra(projectRoot, { logPrefix });
  const { agentDir, settingsManager, authStorage, modelRegistry } = base;
  const resourceLoader = makePerSessionResourceLoader(base.resourceLoader, systemPromptOverride);

  // Read advanced settings once -- used for Tier-2 model resolution and returned
  // for compaction configuration in bootstrapAgentSession (avoids double readFileSync)
  const advSettings = readAdvancedSettings(dataRoot);

  const { model, source } = resolveConfiguredModel({ overrides, advSettings, settingsManager, modelRegistry });
  console.log(`${logPrefix} Model ${model.provider}/${model.id} (from ${source})`);

  return { model, provider: model.provider, modelId: model.id, settingsManager, modelRegistry, resourceLoader, authStorage, agentDir, advSettings };
}

/**
 * Build a "Prior Conversation" system-prompt block from prior chat messages.
 * Used to re-seed a fresh Pi SDK session with context on chat open / rewind.
 *
 * Cap at SEED_MAX_CHARS to stay within reasonable context budgets -- older
 * messages are dropped first (keep recent).
 */
const SEED_MAX_CHARS = 12000;

function buildPriorConversationBlock(seedMessages) {
  if (!Array.isArray(seedMessages) || seedMessages.length === 0) return '';
  const formatted = [];
  let total = 0;
  // Iterate newest-first, trim as we go, then reverse for natural order.
  for (let i = seedMessages.length - 1; i >= 0; i--) {
    const m = seedMessages[i];
    if (!m || typeof m.content !== 'string') continue;
    if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system') continue;
    // The role is sent whole as its own block (composeSessionContext); the copy
    // stored in history may be stale and would only spend the seed's budget.
    if (m.kind === 'agent_role') continue;
    const label = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : 'System';
    const line = `${label}: ${m.content}`;
    if (total + line.length > SEED_MAX_CHARS) break;
    total += line.length + 2;
    formatted.push(line);
  }
  if (formatted.length === 0) return '';
  formatted.reverse();
  return '\n--- Prior Conversation ---\n'
    + 'The user reopened an earlier chat. Below is the transcript so far. '
    + 'Continue as if you produced these turns yourself.\n\n'
    + formatted.join('\n\n')
    + '\n--- End Prior Conversation ---\n';
}

/**
 * The per-session context appended to the system prompt: memory, the chat's
 * agent role, the prior conversation, the Fast block. The role is its own block,
 * outside the capped seed, so a long chat never loses it.
 * @param {{memoryContext?: string, agentRole?: string|null, seedMessages?: object[]|null, fastBlock?: string}} parts
 * @returns {string}
 */
export function composeSessionContext({ memoryContext = '', agentRole = null, seedMessages = null, fastBlock = '' }) {
  return [memoryContext, agentRole, buildPriorConversationBlock(seedMessages), fastBlock].filter(Boolean).join('');
}

/**
 * Full agent session bootstrap. Creates all SDK objects and the session in one call.
 * @param {string} projectRoot
 * @param {object} options
 * @param {'create'|'continueRecent'} options.sessionMode - LiveAssist uses 'create', Chat uses 'continueRecent'
 * @param {string} options.logPrefix - e.g. '[Chat]' or '[LiveAssist]'
 * @param {string|null} [options.modelSpec] - Optional "provider/modelId" override (Tier-1)
 * @param {object[]} [options.customTools] - Additional tools to include
 * @param {object} [options.loaderOptions] - Resource loader options
 * @param {object[]} [options.seedMessages] - Prior ChatMessage[] to seed as "Prior Conversation" system context
 * @param {string|null} [options.agentRole] - The chat's role block (core/agent-role.js#renderAgentRoleBlock)
 * @param {object|null} [options.subagentOptions] - Subagent configuration
 * @returns {Promise<{ session: object, modelFallbackMessage: string|undefined }>}
 */
/**
 * Deadline for EACH memory call in buildMemoryContext. A memory index that is
 * mid-rebuild can go silent for minutes (2026-09-29: 78 s + 485 s, LanceDB
 * "Too many concurrent writers"), and a chat start awaits these calls -- so a
 * slow index must cost some context, never the conversation.
 */
export const MEMORY_CALL_DEADLINE_MS = 3000;

/**
 * Overall deadline on a cached session init (chat, live assist). The memory
 * calls inside the bootstrap have their own, shorter deadline; this one catches
 * everything else. A cached init that never settles wedges every later prompt.
 */
export const SESSION_INIT_DEADLINE_MS = 45_000;

/** Thrown by withDeadline when the deadline wins the race. */
export class DeadlineError extends Error {
  constructor(message, deadlineMs) {
    super(message);
    this.name = 'DeadlineError';
    this.deadlineMs = deadlineMs;
  }
}

/**
 * Race `promise` against a stall-aware deadline (core/live-deadline.js): time the
 * server spent frozen is not charged. Rejects with DeadlineError(`message`) if
 * the deadline wins. The underlying work cannot be cancelled, so the abandoned
 * promise is kept handled: a late rejection is swallowed (no unhandledRejection)
 * and a late RESOLUTION is handed to `onLate` -- the caller's chance to dispose
 * whatever arrived after nobody was waiting for it.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} message
 * @param {{ onLate?: (value: T) => void }} [opts]
 * @returns {Promise<T>}
 */
export function withDeadline(promise, ms, message, { onLate } = {}) {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const disarm = armLiveDeadline(ms, () => {
      timedOut = true;
      reject(new DeadlineError(message, ms));
    });
    promise.then(
      (value) => {
        disarm();
        if (timedOut) { if (onLate) onLate(value); return; }
        resolve(value);
      },
      (err) => {
        disarm();
        if (!timedOut) reject(err);
      },
    );
  });
}

/**
 * Live-memory context for a surface: knowledge-graph + self-evolution-insight
 * retrieval, each gated by its per-context auto_inject setting. Returns '' when
 * nothing is enabled/found. Reused by chat (bootstrapAgentSession) and council 'full'.
 * Each memory call runs under a deadline (MEMORY_CALL_DEADLINE_MS): on timeout the
 * block is skipped, never awaited further.
 * @param {object} [opts] { logPrefix, memIdx, deadlineMs, agent } -- memIdx and deadlineMs injectable for tests; agent
 *   (a slug, or a function returning one) scopes the insight search to its own memory plus the library (core/memory-scope.js)
 */
export async function buildMemoryContext(projectRoot, contextKey, opts = {}) {
  const { logPrefix = '[Memory]', memIdx: injectedIdx, deadlineMs = MEMORY_CALL_DEADLINE_MS, agent = null } = opts;
  const adv = readAdvancedSettings(projectRoot);
  const getIdx = () => injectedIdx || getSharedMemoryIndex(projectRoot);
  // Runs one memory call under the deadline. A DeadlineError is logged as a skip
  // and returns `skipped`; any other error propagates to the caller's own catch.
  const SKIPPED = Symbol('skipped');
  const bounded = async (call, fn) => {
    try {
      return await withDeadline(Promise.resolve().then(fn), deadlineMs,
        `memory context skipped: ${call} exceeded ${deadlineMs}ms`);
    } catch (err) {
      if (err instanceof DeadlineError) {
        console.warn(`${logPrefix} ${err.message}`);
        return SKIPPED;
      }
      throw err;
    }
  };

  // Knowledge Graph: pre-fetch auto-inject context if enabled for this context
  const kgPre = adv.knowledge_graph || {};
  let kgSystemContext = '';
  if (kgPre.enabled !== false && kgPre.auto_inject?.[contextKey]) {
    try {
      const memIdx = getIdx();
      // Use a broad query derived from the context profile files (SOUL + core = identity)
      const maxE = kgPre.auto_inject_max_entities || 5;
      const maxR = kgPre.auto_inject_max_relationships || 10;
      const result = await bounded('graphSearch', () => memIdx.graphSearch('key entities relationships people topics', { mode: 'hybrid', maxResults: maxE, hops: 1 }));
      if (result !== SKIPPED && (result.entities.length > 0 || result.relationships.length > 0)) {
        const parts = [];
        if (result.entities.length > 0) {
          parts.push('Key entities: ' + result.entities.slice(0, maxE).map(
            e => `${e.entity_name} (${e.entity_type})`
          ).join(', '));
        }
        if (result.relationships.length > 0) {
          parts.push('Key relationships: ' + result.relationships.slice(0, maxR).map(r => {
            const src = r.source_name || r.source || r.source_entity || '?';
            const tgt = r.target_name || r.target || r.target_entity || '?';
            return `${src} -[${r.keywords}]-> ${tgt}`;
          }).join('; '));
        }
        kgSystemContext = '\n--- Knowledge Graph Context ---\n' + parts.join('\n') + '\n--- End Knowledge Graph Context ---\n';
        console.log(`${logPrefix} KG auto-inject: ${result.entities.length} entities, ${result.relationships.length} relationships`);
      }
    } catch (err) {
      console.warn(`${logPrefix} KG auto-inject failed: ${err.message}`);
    }
  }

  // Self-Evolution: pre-fetch insight context if auto_inject enabled for this context
  const sePre = adv.self_evolution || {};
  let insightContext = '';
  if (sePre.enabled !== false && sePre.auto_inject?.[contextKey] !== false) {
    try {
      const memIdx = getIdx();
      const maxChars = sePre.insight_injection_max_chars || 1500;
      const maxResults = sePre.insight_injection_max_results || 5;
      const results = await bounded('search', () => memIdx.search('insights patterns lessons learned', maxResults, searchScope(typeof agent === 'function' ? agent() : agent)));
      const insightChunks = results === SKIPPED ? [] : results.filter(r => r.source && r.source.includes('evolution/'));
      if (insightChunks.length > 0) {
        let text = insightChunks.map(r => r.text.slice(0, 300)).join('\n---\n');
        if (text.length > maxChars) text = text.slice(0, maxChars);
        insightContext = '\n--- Learned Insights ---\n' + text + '\n--- End Learned Insights ---\n';
        console.log(`${logPrefix} Insight auto-inject: ${insightChunks.length} chunks`);
      }
    } catch (err) {
      console.warn(`${logPrefix} Insight auto-inject failed: ${err.message}`);
    }
  }

  return [kgSystemContext, insightContext].filter(Boolean).join('');
}

/**
 * @param {object} opts
 * @param {object[]|null} [opts.tools] - Built-in tool set override. Omit (the
 *   default) for createDefaultTools; pass an explicit array -- including `[]`
 *   for a session with no CODING tools. Additive: every existing caller keeps
 *   createDefaultTools.
 * @param {boolean} [opts.sharedTools=true] - Include the shared agent tools
 *   (memory_write, create_task, ...). `tools: []` alone does NOT suppress these
 *   -- it replaces only the built-in set, and the shared ones are spread in
 *   unconditionally below. That gap is not theoretical: a captures organizer
 *   built with `tools: []` was handed a meeting transcript and wrote a
 *   COMMITMENT into the user's ledger from it (observed 2026-07-30, via a
 *   `commitment_add` tool that has since been removed with the rest of that
 *   feature). The TOOL is gone; the GAP is not, because memory_write and
 *   create_task are still spread in the same way. Any session whose job is to
 *   read text and write prose wants BOTH `tools: []` and `sharedTools: false`.
 */
/**
 * Which SHARED agent tools a session actually gets.
 *
 * Exported and pure because the `includeSharedTools` branch is a safety rule,
 * not bookkeeping: `tools: []` suppresses only the BUILT-IN coding set, and
 * every caller that reached for it believing it meant "no tools" was still
 * handing the agent memory_write and create_task. A captures organizer built
 * that way wrote a commitment into the user's ledger out of a meeting
 * transcript (2026-07-30) using a `commitment_add` tool that no longer exists
 * -- the ledger was removed later, but the writers that remain are enough to
 * repeat the incident in another file. Testing this through
 * bootstrapAgentSession needs a model and a vector store; testing it here
 * needs neither.
 *
 * @param {object[]} sharedTools - createSharedAgentTools output
 * @param {{includeSharedTools: boolean, toolsEnabledForContext: boolean,
 *          seToolsForContext: boolean}} gates
 * @returns {object[]}
 */
export function selectSharedTools(sharedTools, gates) {
  if (!gates.includeSharedTools) return [];
  return sharedTools.filter(t => {
    if (!gates.toolsEnabledForContext
      && (t.name === 'memory_graph_query' || t.name === 'memory_enrich')) return false;
    if (!gates.seToolsForContext && t.name === 'insight_feedback') return false;
    return true;
  });
}

// `dataRoot` (default: projectRoot) is where the SHARED TOOLS find CONFIG/ and MEMORY/.
// It differs only for a chat that works outside the data root (a workspace chat, a
// thread); see ChatSessionManager's `dataRoot` option.
export async function bootstrapAgentSession(projectRoot, { sessionMode, logPrefix, customTools = [], tools = null, sharedTools: includeSharedTools = true, modelSpec = null, loaderOptions = {}, seedMessages = null, agentRole = null, subagentOptions = null, capabilityTools = false, dataRoot = projectRoot, toolChatId = null, toolWorkspaceId = null, toolAgentName = null, toolProjectDir = null, memoryContext: includeMemory = true }) {
  // Derive context key from logPrefix (e.g. '[Chat]' -> 'chat', '[LiveAssist]' -> 'live_assist')
  const contextKey = logPrefix
    .replace(/[\[\]]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/\s+/g, '_');

  // Live memory (KG + self-evolution insights), gated per-context; same path council 'full' reuses.
  // `memoryContext: false` skips it entirely (a one-shot llm turn), so no memory call is made.
  const memoryContext = includeMemory ? await buildMemoryContext(projectRoot, contextKey, { logPrefix, agent: toolAgentName }) : '';

  // Fast mode (global) at the system-prompt level for run-once surfaces
  // (tasks, subagent, live-assist, council). Interactive chat is EXCLUDED here
  // because its Pi session is long-lived: chat injects Fast per-turn instead
  // (agent-chat.prompt) so the toggle takes effect immediately and honours the
  // per-chat override. See scripts/core/fast-mode.js.
  const fastActive = contextKey !== 'chat'
    && resolveFast(readAdvancedSettings(dataRoot).fast_mode_enabled, undefined);
  const fastBlock = fastBlockOrEmpty(fastActive);
  if (fastActive) console.log(`${logPrefix} Fast mode active`);

  // Wrap the system prompt override to append memory context + prior conversation seed.
  const originalOverride = loaderOptions.appendSystemPromptOverride;
  const combinedContext = composeSessionContext({ memoryContext, agentRole, seedMessages, fastBlock });
  if (seedMessages?.length) {
    console.log(`${logPrefix} Seeding prior conversation (${seedMessages.length} msgs)`);
  }
  if (agentRole) console.log(`${logPrefix} Agent role block (~${agentRole.length} chars)`);
  if (combinedContext) {
    loaderOptions = {
      ...loaderOptions,
      appendSystemPromptOverride: originalOverride
        ? (base) => { const r = originalOverride(base); return Array.isArray(r) ? [...r, combinedContext] : [...base, combinedContext]; }
        : (base) => [...base, ...buildDefaultChatContext(projectRoot), combinedContext].filter(Boolean),
    };
  }

  const { model, settingsManager, modelRegistry, resourceLoader, authStorage, agentDir, advSettings } =
    await resolveDefaultModel(projectRoot, logPrefix, modelSpec, loaderOptions, dataRoot);

  // Apply compaction settings from CONFIG/advanced-settings.json (FIX-6: validate shape first)
  // Read `model.contextWindow` only for the reserve, so compaction_enabled:false is always honoured
  try {
    const pct = advSettings.compaction_threshold_pct;
    const keepRecent = advSettings.compaction_keep_recent_tokens;
    const enabled = advSettings.compaction_enabled;
    const reserveTokens = model.contextWindow
      ? Math.round(model.contextWindow * (1 - pct / 100))
      : undefined;
    if (typeof settingsManager.settings === 'object' && settingsManager.settings !== null) {
      if (!settingsManager.settings.compaction) settingsManager.settings.compaction = {};
      settingsManager.settings.compaction.enabled = enabled;
      if (reserveTokens !== undefined) settingsManager.settings.compaction.reserveTokens = reserveTokens;
      settingsManager.settings.compaction.keepRecentTokens = keepRecent;
      console.log(`${logPrefix} Compaction: trigger at ${pct}% (reserve=${reserveTokens ?? 'sdk-default'}), keep=${keepRecent}`);
    } else {
      console.warn(`${logPrefix} SettingsManager.settings is not a writable object -- compaction settings skipped`);
    }
  } catch (err) {
    console.warn(`${logPrefix} Failed to apply compaction settings: ${err.message}`);
  }

  const sessionManager = sessionMode === 'continueRecent'
    ? SessionManager.continueRecent(projectRoot)
    : SessionManager.create(projectRoot);

  const memoryIndex = getSharedMemoryIndex(dataRoot);
  const sharedToolsOpts = {
    sourceLabel: logPrefix,
    memoryIndex,
    // Chat surfaces only (ChatSessionManager's own opt-in) -- see shared-agent-tools.js.
    capabilityTools: capabilityTools === true,
    // A chat's id (+ its workspace for a workspace agent chat): adds chat_control
    // bound to that chat (shared-agent-tools.js).
    chatId: toolChatId,
    workspaceId: toolWorkspaceId,
    // memory_write scope 'self' / 'project': the chat's agent (a function, read per call) and its project folder.
    agentName: toolAgentName,
    projectDir: toolProjectDir,
  };
  if (subagentOptions) {
    sharedToolsOpts.env = subagentOptions.env;
    sharedToolsOpts.spawnSubagentFn = subagentOptions.spawnSubagentFn;
    sharedToolsOpts.getParentModel = subagentOptions.getParentModel || null;
    sharedToolsOpts.subagentsOverride = subagentOptions.subagentsOverride || null;
  }
  const sharedTools = createSharedAgentTools(dataRoot, sharedToolsOpts);

  // Knowledge Graph: conditionally filter graph tools based on settings
  const kgSettings = advSettings.knowledge_graph || {};
  const kgEnabled = kgSettings.enabled !== false;
  const toolsEnabledForContext = kgEnabled && kgSettings.tools_enabled?.[contextKey] !== false;

  // Self-Evolution: check if tools should be available for this context
  const seSettings = advSettings.self_evolution || {};
  const seToolsForContext = seSettings.enabled && seSettings.tools_enabled?.[contextKey] !== false;

  // Remove KG and/or SE tools if not enabled for this context
  const filteredTools = selectSharedTools(sharedTools, {
    includeSharedTools, toolsEnabledForContext, seToolsForContext,
  });

  const { session, modelFallbackMessage } = await createAgentSession({
    cwd: projectRoot,
    agentDir,
    model,
    tools: Array.isArray(tools) ? tools : createDefaultTools(projectRoot),
    customTools: [...filteredTools, ...customTools],
    sessionManager,
    settingsManager,
    authStorage,
    modelRegistry,
    resourceLoader,
  });

  if (modelFallbackMessage) {
    console.log(`${logPrefix} ${modelFallbackMessage}`);
  }

  logModelDiagnostic(session.model, `${logPrefix} Session created with`);

  return { session, modelFallbackMessage };
}

// Re-export SDK symbols so consumers don't need separate deep imports
export {
  getApiProvider,
} from '../../../core/pi-sdk-adapter.js';
