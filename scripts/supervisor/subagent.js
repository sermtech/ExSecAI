import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../core/file-ops.js';
import { Type } from '@sinclair/typebox';
import { createAgentSession, createCodingTools, SessionManager, DefaultResourceLoader, disposeAgentSession } from '../core/pi-sdk-adapter.js';
import { AGENT_SPECIALIZATION } from './multi-agent.js';
import { PLANNING_LEVELS } from './task-planning.js';
import { loadBootstrapContext } from './bootstrap-context.js';
import { fastBlockOrEmpty } from '../core/fast-mode.js';
import { estimateCost, auditLog, statsLog, updateDailyCost } from '../core/cost-tracking.js';
import { classifyError, shouldRetry, getBackoffMs } from '../core/error-classification.js';

/** @typedef {import('../core/model-catalog.js').ModelTier} ModelTier */

/**
 * A factory role's model (`factory_<role>_model`) as a cascade tier, or null
 * when per-role models are off or the role names none. The tier names the
 * setting, so a role model that is SET but missing from the registry fails the
 * resolve naming it -- it used to be skipped silently.
 * @param {'worker'|'orchestrator'|'validator'} role
 * @param {{ getAdvancedSetting: Function }} deps
 * @returns {ModelTier|null}
 */
export function factoryRoleModel(role, { getAdvancedSetting }) {
  if (!getAdvancedSetting('factory_enable_model_per_role', false)) return null;
  const key = `factory_${role}_model`;
  const spec = getAdvancedSetting(key, null);
  if (!spec) return null;
  return { spec, source: `Settings ${key}` };
}

/**
 * THE ONE RULE for a subagent's model override, used by every spawner (the
 * supervisor's task tools and the chat's): the model the agent named, else the
 * parent's model while `subagents_use_parent_model` is on, else the factory
 * worker model. The answer is a TIER -- `spawnSubagent` hands it to its
 * resolver as the top of the one cascade (core/model-catalog.js
 * #resolveConfiguredModel), so a named model missing from the registry fails
 * there naming its source and the closest ids, and a stale Settings default
 * is never consulted when an override decides. Null means none applies.
 * @param {{ explicitSpec?: string|null, parentModel?: {provider: string, id: string}|null, getAdvancedSetting: Function }} args
 * @returns {ModelTier|null}
 */
export function resolveSubagentModel({ explicitSpec = null, parentModel = null, getAdvancedSetting }) {
  if (explicitSpec) return { spec: explicitSpec, source: 'the spawn_subagent model argument' };
  if (parentModel && getAdvancedSetting('subagents_use_parent_model', true)) {
    return { spec: `${parentModel.provider}/${parentModel.id}`, source: "the parent's model (subagents_use_parent_model)" };
  }
  return factoryRoleModel('worker', { getAdvancedSetting });
}

export const DIALOGUE_MODES = {
    SYNCHRONOUS: 'sync',
    ASYNC_GATHERED: 'async_gathered',
    STREAMING: 'streaming',
};

// --- SubagentRegistry (v3 Step 3 + v4 Tier 1 enhancements) ---

/**
 * Is this pid still running? EPERM means it exists but belongs to another user,
 * which is still alive. Used to decide whether a stored `running` entry belongs
 * to a live process or to one that died holding it.
 *
 * A pid can be REUSED, so a false "alive" is possible and would leave a stale
 * entry unreconciled until the next load. That is the safe direction of error:
 * the opposite -- declaring a live process dead -- would mislabel a subagent
 * that is still working.
 */
function isProcessAlive(pid) {
    if (!pid || typeof pid !== 'number') return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
}

export class SubagentRegistry {
    constructor(storePath) {
        this.runs = new Map();
        this.storePath = storePath;
        this.version = 1;
        // runIds this instance may overwrite on disk: the ones it registered
        // itself, plus the ones it reconciled on load. Every other loaded entry
        // belongs to another process and is left as that process last wrote it
        // -- otherwise saving our stale copy would push a finished run back to
        // "running". See save().
        this.authoritative = new Set();
    }

    register(runId, record) {
        this.runs.set(runId, {
            runId,
            childSessionKey: record.childSessionKey,
            parentTaskName: record.parentTaskName,
            goal: record.goal,
            role: record.role || AGENT_SPECIALIZATION.EXECUTOR,
            planningLevel: record.planningLevel || PLANNING_LEVELS.OPERATIONAL,
            dialogueMode: record.dialogueMode || DIALOGUE_MODES.SYNCHRONOUS,
            status: 'pending',
            // Which process is running it. The only evidence a later load has
            // for telling a live subagent from one abandoned by a crash.
            pid: process.pid,
            createdAt: Date.now(),
            startedAt: null,
            endedAt: null,
            outcome: null,
            error: null,
        });
        this.authoritative.add(runId);
    }

    start(runId) {
        if (this.runs.has(runId)) {
            this.runs.get(runId).startedAt = Date.now();
            this.runs.get(runId).status = 'running';
        }
    }

    complete(runId, outcome, error = null) {
        if (this.runs.has(runId)) {
            const run = this.runs.get(runId);
            // Idempotency guard: prevent double-completion from timeout + error race
            if (run.status === 'completed' || run.status === 'failed') return;
            run.status = outcome === 'failed' ? 'failed' : 'completed';
            run.endedAt = Date.now();
            run.outcome = outcome;
            if (error) run.error = error;
        }
    }

    get(runId) {
        return this.runs.get(runId);
    }

    /**
     * MERGES rather than overwrites. The dashboard (chat subagents) and the
     * supervisor (task subagents) are separate processes writing the same file,
     * so serialising only this instance's Map erased whatever the other one had
     * written since our load.
     *
     * Read-modify-write, so it is not atomic ACROSS processes: two saves in the
     * same instant can still lose one. Acceptable for an audit ledger, and the
     * reason nothing may key a decision on this file.
     */
    async save() {
        const merged = new Map();
        // Base: whatever is on disk right now, including another process's work.
        if (fs.existsSync(this.storePath)) {
            try {
                const onDisk = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
                if (Array.isArray(onDisk.entries)) {
                    for (const entry of onDisk.entries) {
                        if (entry?.runId) merged.set(entry.runId, entry);
                    }
                }
            } catch (err) {
                // A corrupt file must not cost us this run's records.
                console.log(`[Warning] Subagent registry unreadable during save (${err.message}). Rewriting.`);
            }
        }
        // Ours wins only where we are authoritative -- see the constructor.
        for (const entry of this.runs.values()) {
            if (this.authoritative.has(entry.runId)) merged.set(entry.runId, entry);
        }

        const data = { version: this.version, entries: Array.from(merged.values()) };
        try {
            atomicWrite(this.storePath, JSON.stringify(data, null, 2));
        } catch (err) {
            console.log(`[Warning] Failed to persist subagent registry: ${err.message}`);
        }
    }

    /**
     * Loads the ledger AND reconciles it. An entry still marked running/pending
     * whose process is gone was abandoned by a crash: it is closed out as
     * `interrupted` rather than left claiming to be running forever, which is
     * what "load for crash recovery" was always supposed to mean.
     *
     * Liveness is decided per entry by pid, NOT by the fact that we are booting
     * -- the other writer may be mid-run, and declaring its subagent dead would
     * be a worse lie than the one being fixed.
     */
    async load() {
        if (!fs.existsSync(this.storePath)) return;
        try {
            const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));

            if (!Array.isArray(data.entries)) {
                console.log(`[Warning] Subagent registry is corrupted (invalid entries array). Starting fresh.`);
                return;
            }

            if (data.version === 1) {
                let interrupted = 0;
                for (const entry of data.entries || []) {
                    const open = entry.status === 'running' || entry.status === 'pending';
                    if (open && !isProcessAlive(entry.pid)) {
                        this.runs.set(entry.runId, {
                            ...entry,
                            status: 'interrupted',
                            endedAt: entry.endedAt || Date.now(),
                            error: entry.error || 'Process exited before this subagent finished',
                        });
                        // We changed it, so we own writing it back.
                        this.authoritative.add(entry.runId);
                        interrupted++;
                    } else {
                        this.runs.set(entry.runId, entry);
                    }
                }
                console.log(`[Registry] Loaded ${this.runs.size} subagent records from persistent storage`
                    + (interrupted > 0 ? ` (${interrupted} left running by a dead process, marked interrupted)` : ''));
            }
        } catch (err) {
            console.log(`[Warning] Failed to load subagent registry: ${err.message}. Starting fresh.`);
        }
    }
}

/**
 * The session.subscribe handler for one subagent run: kill-signal check, step
 * counting and max-steps abort on turn_end, summary capture on agent_end, and
 * the audit row + trace event on every tool call. Extracted so it can be driven
 * without a live Pi session.
 *
 * A throw inside the handler is NOT a tool failure: the SDK's event dispatch
 * would swallow or misreport it. The first one is kept as `state.listenerError`
 * and the session is aborted, so spawnSubagent can rethrow it after the prompt
 * settles instead of letting the run continue with a broken ledger.
 * @param {{ session: {abort: Function}, memoryDir: string, parentTaskName: string, runId: string,
 *   maxSteps: number, traceLogger?: object|null }} opts
 * @returns {{ onEvent: (event: any) => void, state: { stepCount: number, summary: string, listenerError: Error|null } }}
 */
export function createSubagentListener({ session, memoryDir, parentTaskName, runId, maxSteps, traceLogger = null }) {
    const state = { stepCount: 0, summary: '', listenerError: null };

    const handle = (event) => {
        if (event.type === "turn_end") {
            state.stepCount++;
            // Check for kill signal from dashboard
            const killSignalPath = path.join(memoryDir, 'locks', `${runId}.kill`);
            if (fs.existsSync(killSignalPath)) {
                console.log(`[Subagent] Kill signal received for ${runId}. Aborting...`);
                try { fs.unlinkSync(killSignalPath); } catch { /* ignore */ }
                traceLogger?.logEvent('subtask_error', { subagentId: runId, error: 'Killed by user' });
                session.abort();
                return;
            }
            traceLogger?.logEvent('subtask_activity', { subagentId: runId, step: state.stepCount, event: 'turn_end' });
            if (state.stepCount >= maxSteps) {
                console.log(`[Subagent] Reached max steps (${maxSteps}). Aborting...`);
                session.abort();
            }
        }
        if (event.type === "agent_end") {
            const lastMessage = event.messages[event.messages.length - 1];
            if (lastMessage && lastMessage.role === 'assistant') {
                state.summary = lastMessage.content.map(c => c.type === 'text' ? c.text : '').join('');
            }
        }
        // F11: Audit logging for subagent tool calls
        if (event.type === "tool_execution_start") {
            auditLog(event.toolName, event.args, parentTaskName, true, memoryDir);
            traceLogger?.logEvent('subtask_activity', { subagentId: runId, event: 'tool_call', tool: event.toolName });
        }
    };

    const onEvent = (event) => {
        try {
            handle(event);
        } catch (err) {
            if (!state.listenerError) state.listenerError = err;
            console.error(`[Subagent] Listener failed for ${runId}: ${err.message}`);
            try { session.abort(); } catch { /* already aborting */ }
        }
    };

    return { onEvent, state };
}

/**
 * Spawn a sub-agent to execute a goal.
 * @param {string} goal
 * @param {string} context
 * @param {string} outputDir
 * @param {string} parentTaskName
 * @param {number} maxSteps
 * @param {(overrides: ModelTier[]) => Promise<{model: object, agentDir: string, settingsManager: object, authStorage: object, modelRegistry: object}>} resolveDefaultModel
 *   the caller's model cascade plus the SDK infra; `overrides` go in as its top tiers
 * @param {string} memoryDir
 * @param {object} [subagentRegistry]
 * @param {function} [getAdvancedSetting]
 * @param {object} [traceLogger] - Trace logger with logEvent method
 * @param {ModelTier|null} [modelOverride] - the subagent's own tier (resolveSubagentModel / factoryRoleModel)
 * @param {number} [depth]
 * @param {{ workDir: string, dataRoot: string }} [roots] - REQUIRED. `workDir` is where
 *   the subagent's tools and session work (the parent's own working folder);
 *   `dataRoot` is where its bootstrap context is read. Never process.cwd(): inside
 *   the dashboard that is the repo.
 */
export async function spawnSubagent(
    goal, context, outputDir, parentTaskName, maxSteps,
    resolveDefaultModel, memoryDir,
    subagentRegistry = null, getAdvancedSetting = null, traceLogger = null,
    modelOverride = null, depth = 0, roots = null
) {
    if (!roots?.workDir || !roots?.dataRoot) {
        throw new Error('spawnSubagent needs roots: { workDir, dataRoot } (the process working folder is the repo inside the dashboard)');
    }
    const runId = `subagent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    console.log(`[Subagent] Spawning subagent (${runId}) depth=${depth} for goal: ${goal} (Max steps: ${maxSteps})`);

    // The model BEFORE the registry record: a model that does not resolve used
    // to leave the run `running` forever in subagent-registry.json. The
    // override is the cascade's top tier, so a stale Settings default cannot
    // break a subagent that has a valid model of its own.
    const resolved = await resolveDefaultModel(modelOverride ? [modelOverride] : []);

    // v3 Step 3: Register subagent spawn
    if (subagentRegistry) {
        subagentRegistry.register(runId, {
            childSessionKey: runId,
            parentTaskName,
            goal,
            depth,
            role: AGENT_SPECIALIZATION.EXECUTOR,
            planningLevel: PLANNING_LEVELS.OPERATIONAL,
            dialogueMode: DIALOGUE_MODES.SYNCHRONOUS,
        });
        subagentRegistry.start(runId);
    }

    traceLogger?.logEvent('subtask_spawn', {
        subagentId: runId,
        goal: goal.slice(0, 200),
        maxSteps,
        depth,
    });

    let lastError = null;
    let attemptCount = 0;
    let childSpawnCount = 0;

    while (true) {
        const sessionManager = SessionManager.create(roots.workDir, outputDir);

        // Inject bootstrap context into system prompt via appendSystemPromptOverride
        // Settings through the caller's getter (it reads the DATA root), context
        // from the data root, everything else in the parent's working folder.
        const subagentProfile = getAdvancedSetting?.('context_defaults', {})?.subagent || 'light';
        const bootstrapContext = loadBootstrapContext(subagentProfile, roots.dataRoot);
        const contextResourceLoader = new DefaultResourceLoader({
            cwd: roots.workDir,
            agentDir: resolved.agentDir,
            settingsManager: resolved.settingsManager,
            appendSystemPromptOverride: (base) => {
                const extra = [];
                if (bootstrapContext) extra.push(bootstrapContext);
                const fastBlock = fastBlockOrEmpty(!!getAdvancedSetting?.('fast_mode_enabled', false));
                if (fastBlock) extra.push(fastBlock);
                return extra.length > 0 ? [...base, extra.join('\n')] : base;
            },
        });
        await contextResourceLoader.reload();

        const maxDepth = getAdvancedSetting?.('subagent_max_depth', 2) ?? 2;
        const nextDepth = depth + 1;
        const tools = createCodingTools(roots.workDir);

        if (nextDepth < maxDepth) {
            const childMaxSubagents = getAdvancedSetting?.('subagents_max', 3) ?? 3;
            const childMaxSteps = getAdvancedSetting?.('subagents_max_steps', 15) ?? 15;

            tools.push({
                name: 'spawn_subagent',
                label: 'Spawn Sub-agent',
                description: `Spawn a child sub-agent (depth ${nextDepth}/${maxDepth}). Returns the result directly.`,
                parameters: Type.Object({
                    goal: Type.String({ description: 'The specific goal for the sub-agent.' }),
                    context: Type.String({ description: 'Relevant context or information for the sub-agent.' }),
                }),
                execute: async (toolCallId, params) => {
                    if (childSpawnCount >= childMaxSubagents) {
                        return {
                            content: [{ type: 'text', text: `Error: Maximum sub-agents (${childMaxSubagents}) reached at depth ${nextDepth}.` }],
                            details: {},
                        };
                    }
                    childSpawnCount++;
                    const result = await spawnSubagent(
                        params.goal, params.context, outputDir, parentTaskName,
                        childMaxSteps, resolveDefaultModel,
                        memoryDir, subagentRegistry, getAdvancedSetting, traceLogger,
                        modelOverride, nextDepth, roots
                    );
                    return {
                        content: [{ type: 'text', text: result }],
                        details: {},
                    };
                },
            });
        }

        const { session } = await createAgentSession({
            cwd: roots.workDir,
            agentDir: resolved.agentDir,
            model: resolved.model,
            tools,
            sessionManager,
            settingsManager: resolved.settingsManager,
            authStorage: resolved.authStorage,
            modelRegistry: resolved.modelRegistry,
            resourceLoader: contextResourceLoader,
        });

        const prompt = `You are a sub-agent. Your goal is: ${goal}.
    Context: ${context}
    Deliverables and temporary files MUST be saved in: ${outputDir}
    Perform the task and return a summary of your actions and results.`;

        const { onEvent, state } = createSubagentListener({
            session, memoryDir, parentTaskName, runId, maxSteps, traceLogger,
        });
        session.subscribe(onEvent);

        try {
            // Subagent timeout: configurable, default 15 minutes
            const subagentTimeoutMin = getAdvancedSetting
                ? getAdvancedSetting('subagents_timeout_minutes', 15)
                : 15;
            const subagentTimeoutMs = subagentTimeoutMin * 60 * 1000;

            let subagentTimeoutId;
            await Promise.race([
                session.prompt(prompt).finally(() => clearTimeout(subagentTimeoutId)),
                new Promise((_, reject) => {
                    subagentTimeoutId = setTimeout(() => {
                        console.log(`[Subagent] Timeout reached (${subagentTimeoutMin} min). Aborting...`);
                        try { session.abort(); } catch { /* ignore */ }
                        reject(new Error(`Subagent timed out after ${subagentTimeoutMin} minutes`));
                    }, subagentTimeoutMs);
                }),
            ]);
            // A listener failure aborted the session; surface it as the run's error
            // (not a tool failure) so the classify/retry path below handles it.
            if (state.listenerError) throw state.listenerError;

            // F15: Log subagent session stats
            let stats = null;
            try {
                stats = session.getSessionStats();
                const subModelId = resolved.model?.id || resolved.settingsManager?.getDefaultModel() || '';
                // @ts-ignore - model property may not be in SDK SessionStats type
                if (subModelId) stats.model = subModelId;
                if (!stats.cost && stats.tokens) {
                    stats.cost = estimateCost(stats.tokens, subModelId);
                }
                statsLog(stats, parentTaskName + ' (subagent)', memoryDir);
                await updateDailyCost(stats.cost || 0, memoryDir);
            } catch (err) {
                // Non-fatal, but never silent: this is the daily budget ledger.
                console.error('[Subagent] stats logging failed:', err.message);
            }

            // v3 Step 3: Complete subagent (its outcome reaches the owner in the parent run's report)
            if (subagentRegistry) {
                subagentRegistry.complete(runId, 'completed');
            }
            traceLogger?.logEvent('subtask_complete', {
                subagentId: runId,
                outcome: 'completed',
                cost: stats?.cost,
                tokens: stats?.tokens,
            });
            await disposeAgentSession(session); // P3: dispose subagent session
            return state.summary;

        } catch (error) {
            lastError = error;
            const errorType = classifyError(error);
            console.log(`[Subagent] Error (attempt ${attemptCount + 1}): ${errorType} - ${error.message}`);

            await disposeAgentSession(session);

            if (!shouldRetry(errorType, attemptCount)) {
                console.log(`[Subagent] Error is not retryable (${errorType}). Giving up.`);
                if (subagentRegistry) {
                    subagentRegistry.complete(runId, 'failed', error.message);
                }
                traceLogger?.logEvent('subtask_error', {
                    subagentId: runId,
                    error: error.message.slice(0, 300),
                });
                throw error;
            }

            attemptCount++;
            const backoffMs = getBackoffMs(attemptCount - 1);
            console.log(`[Subagent] Retrying after ${backoffMs}ms (attempt ${attemptCount + 1})`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
    }
}
