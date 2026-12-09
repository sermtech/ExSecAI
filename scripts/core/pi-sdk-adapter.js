/**
 * Pi SDK Adapter -- single point of contact between our code and the Pi SDK.
 *
 * Consolidates the 7-line SDK initialization boilerplate (AuthStorage, ModelRegistry,
 * SettingsManager, DefaultResourceLoader, extension registration) into one function.
 * All consumers import SDK symbols from here instead of '@mariozechner/pi-coding-agent'.
 *
 * Future SDK upgrades only require changes to this file (+ patch-deps.js + ralph.ts template).
 */

import {
  createAgentSession as piCreateAgentSession,
  createBashToolDefinition,
  createCodingTools,
  createReadOnlyTools,
  createGrepTool,
  createFindTool,
  createLsTool,
  SessionManager,
  SettingsManager,
  getAgentDir,
  AuthStorage,
  ModelRegistry,
  DefaultResourceLoader,
} from '@mariozechner/pi-coding-agent';
import { getApiProvider } from '@mariozechner/pi-ai';
import { join } from 'path';
import { registerExtensionProviders } from './extension-providers.js';

/**
 * Initialize Pi SDK infrastructure. Single place where AuthStorage, ModelRegistry,
 * SettingsManager, and ResourceLoader are created.
 *
 * @param {string} projectRoot
 * @param {object} [options]
 * @param {function} [options.appendSystemPromptOverride] - Passed to DefaultResourceLoader
 * @param {boolean} [options.noSkills] - If true, suppresses skill loading (for council agents)
 * @param {string} [options.logPrefix] - Log prefix for extension provider registration
 * @returns {Promise<{ agentDir: string, settingsManager: object, authStorage: object, modelRegistry: object, resourceLoader: object }>}
 */
export async function initSDKInfra(projectRoot, options = {}) {
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(projectRoot, agentDir);
  const authStorage = AuthStorage.create(join(agentDir, 'auth.json'));
  // @ts-ignore - ModelRegistry constructor is marked private but we need direct instantiation
  const modelRegistry = new ModelRegistry(authStorage, join(agentDir, 'models.json'));

  const loaderOpts = { cwd: projectRoot, agentDir, settingsManager };
  if (options.appendSystemPromptOverride) loaderOpts.appendSystemPromptOverride = options.appendSystemPromptOverride;
  if (options.noSkills) loaderOpts.noSkills = true;

  const resourceLoader = new DefaultResourceLoader(loaderOpts);
  await resourceLoader.reload();
  registerExtensionProviders(resourceLoader, modelRegistry, options.logPrefix || '[SDK]');

  return { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader };
}

// --- Cached SDK infrastructure (perf) ----------------------------------------
// resourceLoader.reload() scans + loads every skill/extension/prompt/theme from
// disk -- override-independent work that historically ran on EVERY in-process
// session create (chat/thread/council/live-assist), synchronously blocking the
// dashboard event loop ~1s and stalling unrelated HTTP navigation. We load this
// once per (projectRoot, noSkills) and apply the per-session system-prompt
// override via a thin delegate loader (makePerSessionResourceLoader) instead.
const _sdkInfraCache = new Map(); // key -> Promise<{agentDir, settingsManager, authStorage, modelRegistry, resourceLoader}>

/**
 * Get (and cache) the override-independent Pi SDK infrastructure for a project.
 * The heavy resourceLoader.reload() runs ONCE; later calls reuse it. A fresh
 * SettingsManager is returned per call because the compaction-config write in
 * bootstrapAgentSession mutates settingsManager.settings and must not be shared
 * across concurrent sessions.
 * @param {string} projectRoot
 * @param {object} [options] { noSkills, logPrefix }
 * @returns {Promise<{ agentDir: string, settingsManager: object, authStorage: object, modelRegistry: object, resourceLoader: object }>}
 */
export async function getSharedSDKInfra(projectRoot, options = {}) {
  const { noSkills = false, logPrefix = '[SDK]' } = options;
  const key = `${projectRoot}::${noSkills ? 'noskills' : 'skills'}`;
  let cached = _sdkInfraCache.get(key);
  if (!cached) {
    // Cache the promise (not the result) so concurrent first-callers share one build.
    cached = initSDKInfra(projectRoot, { noSkills, logPrefix });
    _sdkInfraCache.set(key, cached);
  }
  const base = await cached;
  const settingsManager = SettingsManager.create(projectRoot, base.agentDir);
  return { ...base, settingsManager };
}

/** Clear the cached SDK infra (e.g. after skills/models change on disk). */
export function clearSDKInfraCache() {
  _sdkInfraCache.clear();
}

/**
 * Wrap a cached resourceLoader so getAppendSystemPrompt() applies a per-session
 * override to the cached base append, WITHOUT re-running the expensive reload().
 * Implements the ResourceLoader interface by delegating every other method to the
 * base loader. The override is invoked once here, mirroring reload()'s
 * `this.appendSystemPrompt = override(baseAppend)`.
 * @param {object} baseLoader - a fully-loaded DefaultResourceLoader (from the cache)
 * @param {Function} [appendOverride] - (base: string[]) => string[]
 * @returns {object} a ResourceLoader-compatible delegate (or baseLoader if no override)
 */
export function makePerSessionResourceLoader(baseLoader, appendOverride) {
  if (!appendOverride) return baseLoader;
  const appended = appendOverride(baseLoader.getAppendSystemPrompt());
  return {
    getExtensions: () => baseLoader.getExtensions(),
    getSkills: () => baseLoader.getSkills(),
    getPrompts: () => baseLoader.getPrompts(),
    getThemes: () => baseLoader.getThemes(),
    getAgentsFiles: () => baseLoader.getAgentsFiles(),
    getSystemPrompt: () => baseLoader.getSystemPrompt(),
    getAppendSystemPrompt: () => appended,
    extendResources: (paths) => baseLoader.extendResources(paths),
    reload: () => baseLoader.reload(),
  };
}

/**
 * Dispose an agent session the way the SDK intends: tell the extensions first,
 * then tear down.
 *
 * `session.dispose()` only disconnects listeners -- it does NOT emit
 * `session_shutdown`, so any extension that started a timer on `session_start`
 * keeps it running and its ref'd handle pins the Node event loop open forever.
 * Measured 2026-08-31: a supervisor child finished its task in 30s and was still
 * alive 151s later, held by two `setInterval`s from the global `manager-inbox`
 * extension; `beforeExit` never fired. That extension is not at fault -- it
 * clears both timers in its `session_shutdown` handler, and nobody was sending
 * the event. This mirrors the SDK's own `AgentSessionRuntime.dispose()`.
 *
 * That matters beyond a stray process: the dashboard scheduler keeps
 * `job.isRunning` set until the child exits and `canFireScheduled` refuses to
 * fire while it is, so a lingering child silently swallows later runs.
 *
 * @param {object|null|undefined} session - an AgentSession, or nothing
 * @returns {Promise<void>}
 */
export async function disposeAgentSession(session) {
  if (!session) return;
  try {
    await session.extensionRunner?.emit({ type: 'session_shutdown' });
  } catch {
    // An extension that throws on shutdown must never block disposal.
  }
  session.dispose();
}

/**
 * pi's bash tool has NO default timeout, and models rarely pass one, so one
 * unbounded command blocks the whole turn: on 2026-10-02 a `grep -r` over the
 * data root (which holds the ~78 GB `.index/` store) ran 18+ minutes. Every
 * session that HAS bash gets this default; a command that needs longer asks
 * for it with an explicit `timeout`, which is kept.
 */
export const DEFAULT_BASH_TIMEOUT_SECONDS = 300;

/**
 * Wrap a bash ToolDefinition so an omitted `timeout` becomes `seconds`.
 * @param {object} definition
 * @param {number} [seconds]
 */
export function withDefaultBashTimeout(definition, seconds = DEFAULT_BASH_TIMEOUT_SECONDS) {
  return {
    ...definition,
    description: `${definition.description} If you omit a timeout, the default timeout ${seconds} s applies; pass a larger one for long builds or test runs.`,
    execute: (toolCallId, params, ...rest) =>
      definition.execute(toolCallId, { ...params, timeout: params?.timeout ?? seconds }, ...rest),
  };
}

/**
 * Add the timeout-defaulted bash as a CUSTOM tool, which pi lets replace the
 * built-in of the same name (`agent-session.js#_refreshToolRegistry`). Only for
 * sessions that already have bash -- `options.tools` absent means pi's default
 * set, which includes it. A read-only session must never gain a shell, and a
 * caller's own `bash` wins.
 * @param {object} options - createAgentSession options
 * @param {number} [seconds]
 */
export function addBashTimeoutOverride(options, seconds = DEFAULT_BASH_TIMEOUT_SECONDS) {
  const hasBash = !options.tools || options.tools.some((t) => t.name === 'bash');
  const callerBash = (options.customTools || []).some((t) => t.name === 'bash');
  if (!hasBash || callerBash) return options;
  const bash = withDefaultBashTimeout(createBashToolDefinition(options.cwd ?? process.cwd(), {
    commandPrefix: options.settingsManager?.getShellCommandPrefix?.(),
  }), seconds);
  return { ...options, customTools: [...(options.customTools || []), bash] };
}

// A MODEL IS REQUIRED. Given none, the pi SDK picks one itself (its
// findInitialModel walks provider defaults) and says nothing -- on 2026-10-17
// that was openai-codex with a dead login, and every turn came back empty.
// Resolve first (agent-bootstrap.js#resolveDefaultModel throws a named error).
/** pi's createAgentSession with the bash timeout default applied. */
export async function createAgentSession(options = {}) {
  if (!options.model) {
    throw new Error('createAgentSession needs a resolved model; refusing to let the pi SDK pick a provider on its own.');
  }
  return piCreateAgentSession(addBashTimeoutOverride(options));
}

// Re-exports: consumers import from here, never from '@mariozechner/pi-coding-agent' directly
export {
  createCodingTools,
  createReadOnlyTools,
  createGrepTool,
  createFindTool,
  createLsTool,
  SessionManager,
  SettingsManager,
  getAgentDir,
  AuthStorage,
  ModelRegistry,
  DefaultResourceLoader,
  getApiProvider,
};
