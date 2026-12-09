import { resolveSupervisorRoots, supervisorArgv } from './supervisor/roots.js';
import { loadEnv } from './core/env-loader.js';
import { ensureWorkspace } from './core/ensure-workspace.js';
// CODE_ROOT (repo: scripts/, .pi/, TASKS-EXAMPLES) vs DATA_ROOT (user data).
const { codeRoot: CODE_ROOT, dataRoot: DATA_ROOT } = resolveSupervisorRoots();
loadEnv(DATA_ROOT);
ensureWorkspace(DATA_ROOT);

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync, spawn } from 'child_process';
import { createAgentSession, createCodingTools, createReadOnlyTools, SessionManager, DefaultResourceLoader, getApiProvider, initSDKInfra, disposeAgentSession } from './core/pi-sdk-adapter.js';
import { resolveTaskRoots } from './supervisor/task-roots.js';
import { prepareWorkspaceOutput } from './core/workspace-output.js';
import { Type } from '@sinclair/typebox';
import { scanEnabledTasks, resolveTaskPath, getTaskOutputDir } from './core/task-scanner.js';
import { loadTriggerPayload, triggerInputPath } from './core/trigger-parser.js';
import { parseTaskField, parseTaskOption, updateFieldInContent } from './core/parse-task.js';
import { shouldRunRecurring, isBatchEligiblePending, rearmRecurringContent, recoveredStuckContent } from './core/task-eligibility.js';
import { fastBlockOrEmpty } from './core/fast-mode.js';
// Extracted modules
import { cleanupAndExit, cleanupStaleLocks as _cleanupStaleLocks, acquireTaskLock as _acquireTaskLock, isProcessAlive } from './core/locks.js';
import { getDailyCost as _getDailyCost, updateDailyCost as _updateDailyCost, statsLog as _statsLog, loadGuardrails as _loadGuardrails, auditLog as _auditLog, estimateCost } from './core/cost-tracking.js';
import { AGENT_SPECIALIZATION, orchestrateMultiAgentWorkflow as _orchestrateMultiAgentWorkflow } from './supervisor/multi-agent.js';
import { shouldEvaluateTask as _shouldEvaluateTask, evaluateTaskResult as _evaluateTaskResult } from './supervisor/task-evaluation.js';
import { PLANNING_LEVELS, planTaskHierarchically as _planTaskHierarchically, materializePlan } from './supervisor/task-planning.js';
import { SubagentRegistry, spawnSubagent as _spawnSubagent, resolveSubagentModel, factoryRoleModel } from './supervisor/subagent.js';
import { loadBootstrapContext } from './supervisor/bootstrap-context.js';
import { registerHook, triggerHook } from './supervisor/hooks.js';
import { cleanupBrowserDaemon } from './core/browser-cleanup.js';
import { createRoutedReader, syncIfNoLiveWriter } from './core/memory-index-access.js';
import { terminateMemoryIndexWorker } from './core/embed-worker-client.js';
import { createSharedAgentTools } from './supervisor/shared-agent-tools.js';
import { atomicWrite, readAdvancedSettings } from './core/file-ops.js';
import { resolveConfiguredModel } from './core/model-catalog.js';
import { createTraceLogger } from './supervisor/execution-trace.js';
import { PriorityTaskQueue } from './supervisor/task-queue.js';
import { parseChain, materializeChain, loadDependencyOutput } from './supervisor/task-chain.js';
import { saveCheckpoint, loadCheckpoint } from './supervisor/checkpoint.js';
import { runTaskFactorySteps } from './supervisor/task-factory-steps.js';
import { buildTaskPrompt } from './supervisor/task-prompt.js';
import { classifyError, shouldRetry, getBackoffMs } from './core/error-classification.js';
import { generateReflectionPrompt, runReflection, pruneInsights } from './supervisor/self-evolution.js';
import { appendJsonl } from './core/jsonl.js';
import { fireTriggerTask, buildFailurePayload } from './core/task-fire.js';
import { parseDelayMs, computeBackoffMs } from './core/retry-policy.js';
import { taskUsesSkill, getTaskTimeout as _getTaskTimeout, getSkillDocs as _getSkillDocs, getDomainPlaybookSection, appendContextBlocks } from './supervisor/task-config.js';
import { loadAgentRole, renderAgentRoleBlock, DEFAULT_AGENT_ROLE_MAX_CHARS } from './core/agent-role.js';
import { loadProjectMemoryBlock } from './core/agent-memory.js';
import { runRecord, readFreshResult, reportRun } from './supervisor/report-run.js';
import { runOutboxDir } from './core/run-outbox.js';
import { wakeBudget, recordWakeSkipped, recordWakeRun, ownedProjectsFor, agentDisplayName, wakeConflict } from './supervisor/agent-wake-run.js';
import { wakeKind, finalAnswer, askOf, ownedProjectsBlock, isRunNowTask, cancelRunNowContent, RUN_NOW_STATUS } from './core/agent-wake.js';
import { claimProblem } from './core/task-claim.js';
import { checkDeliverables, writeTaskResult, createFailureNotification as _createFailureNotification, extractTaskSummary as _extractTaskSummary } from './supervisor/task-output.js';
import { loadTaskState, appendRunRecord, promoteRunState } from './supervisor/task-state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TASKS_DIR = path.join(DATA_ROOT, 'TASKS');
const MEMORY_DIR = path.join(DATA_ROOT, 'MEMORY');
const AGENTS_DIR = path.join(DATA_ROOT, 'AGENTS');
const CONFIG_DIR = path.join(DATA_ROOT, 'CONFIG');

// Memory index singleton (initialized in main)
let memoryIndex = null;

// --- Model Resolution ---

/**
 * The one cascade (core/model-catalog.js#resolveConfiguredModel): the caller's
 * tiers, most specific first (a task run: its Model: field, then the agent's
 * model: frontmatter -- see the run; a subagent: its own tier, see
 * subagent.js#spawnSubagent), then the Settings default, then pi's. A set tier
 * that is missing THROWS, so the run fails naming it instead of running on a
 * model nobody chose.
 * @param {import('./core/model-catalog.js').ModelTier[]} overrides
 */
async function resolveDefaultModel(overrides = []) {
    const { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader } =
        await initSDKInfra(CODE_ROOT, { logPrefix: '[Supervisor]' });

    const { model, source } = resolveConfiguredModel({
        overrides, advSettings: readAdvancedSettings(DATA_ROOT), settingsManager, modelRegistry,
    });
    console.log(`[Supervisor] Model ${model.provider}/${model.id} (from ${source})`);

    return { model, agentDir, settingsManager, authStorage, modelRegistry, resourceLoader };
}

// --- Signal Handlers ---
process.on('SIGTERM', () => cleanupAndExit('SIGTERM', MEMORY_DIR));
process.on('SIGINT', () => cleanupAndExit('SIGINT', MEMORY_DIR));

// --- Helpers ---

/**
 * Run session.prompt with a timeout. Aborts session on timeout.
 * Returns the prompt response (or throws on timeout).
 */
async function promptWithTimeout(session, prompt, timeoutMs) {
    let tid;
    const result = await Promise.race([
        session.prompt(prompt).finally(() => clearTimeout(tid)),
        new Promise((_, reject) => {
            tid = setTimeout(() => {
                try { session.abort(); } catch { /* ignore */ }
                reject(new Error(`Prompt timed out after ${Math.round(timeoutMs / 1000)}s`));
            }, timeoutMs);
        }),
    ]);
    return result;
}

// --- Core Functions ---

function getPendingTasks() {
    if (!fs.existsSync(TASKS_DIR)) return [];

    const allTasks = scanEnabledTasks(TASKS_DIR, CONFIG_DIR);

    // Step 1: re-arm recurring tasks whose interval has elapsed. Flipping them
    // back to Pending (and stamping Last Run so the same sweep cannot take them
    // twice) is all there is to it -- they then fall through into the ordinary
    // selection below and run like any other task.
    //
    // These used to be delegated to a longrun instead, which owned STATE.md,
    // the judge round and Always-Open interception. Journal mode is gone; a
    // recurring task is now just a task that re-arms itself on a schedule.
    const now = new Date();
    const nowIso = now.toISOString();
    for (const task of allTasks) {
        const { eligible, reason } = shouldRunRecurring(task.content, now);
        if (!eligible) {
            if (reason.startsWith('unrecognized schedule')) {
                console.log(`[Warning] ${reason} in ${task.name}`);
            }
            continue;
        }
        const content = rearmRecurringContent(task.content, nowIso);
        atomicWrite(task.path, content);
        task.content = content;
        console.log(`[Recurring] Re-armed ${task.name}`);
    }

    // Step 2: everything Pending (including anything just re-armed above).
    const combined = allTasks.filter(task => isBatchEligiblePending(task.content));

    // F16: Priority sorting (High=0, Medium=1, Low=2)
    const priorityOrder = { 'High': 0, 'Medium': 1, 'Low': 2 };
    combined.sort((a, b) => {
        const pa = priorityOrder[parseTaskField(a.content, 'Priority')] ?? 1;
        const pb = priorityOrder[parseTaskField(b.content, 'Priority')] ?? 1;
        return pa - pb;
    });

    return combined;
}

// F19: Atomic task file writes (write-to-temp-then-rename)
// Uses updateFieldInContent from parse-task.js to correctly handle the Status field
// oldStatus parameter kept for backward compatibility with existing call sites
function updateTaskStatus(taskPath, oldStatus, newStatus) {
    let content = fs.readFileSync(taskPath, 'utf8');
    content = updateFieldInContent(content, 'Status', newStatus);
    atomicWrite(taskPath, content);
}

/**
 * Stamp a finished task's Status and Last Run in ONE read-modify-write.
 *
 * The ordinary path does these separately, hundreds of lines apart -- the status
 * near the top of the epilogue and `Last Run` at the very bottom. An automation
 * task returns early and never reaches the second, so without this a recurring
 * automation would never re-arm: `shouldRunRecurring` reads `Last Run`, and a
 * task that never stamps it is due forever.
 *
 * `Last Run` is written only when the field is already present or the task is
 * scheduled, matching the ordinary path's own condition at the end of
 * `processTask` -- a one-shot task gains no field it did not have.
 */
function stampTaskFinished(taskPath, status) {
    let content = fs.readFileSync(taskPath, 'utf8');
    content = updateFieldInContent(content, 'Status', status);
    const scheduled = /^Schedule:\s*\S/mi.test(content);
    if (scheduled || content.includes('Last Run:')) {
        const stamp = new Date().toISOString();
        content = content.includes('Last Run:')
            ? content.replace(/Last Run:\s*.+/i, `Last Run: ${stamp}`)
            : content.replace(/^(Status:\s*.+)$/mi, `$1
Last Run: ${stamp}`);
    }
    atomicWrite(taskPath, content);
}

/**
 * Recover tasks stuck with Status: In Progress but no active lock/process.
 * This handles the case where a previous supervisor run set status to In Progress
 * but crashed or was killed before completing, leaving the task permanently invisible.
 */
function recoverStuckTasks() {
    const allTasks = scanEnabledTasks(TASKS_DIR, CONFIG_DIR);
    const locksDir = path.join(MEMORY_DIR, 'locks');
    let recovered = 0;

    for (const task of allTasks) {
        const status = parseTaskField(task.content, 'Status');
        if (status !== 'In Progress') continue;

        const lockFileName = path.basename(task.path) + '.lock';
        const lockPath = path.join(locksDir, lockFileName);

        let isOrphaned = true;

        if (fs.existsSync(lockPath)) {
            try {
                const content = fs.readFileSync(lockPath, 'utf8').trim();
                const [pidStr] = content.split(':');
                const pid = parseInt(pidStr);
                if (isProcessAlive(pid)) {
                    // Lock exists and process is alive -- task is genuinely running
                    isOrphaned = false;
                } else {
                    // Lock exists but process is dead -- clean up the stale lock
                    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
                }
            } catch {
                // Can't read lock file -- treat as orphaned
                try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
            }
        }

        if (isOrphaned) {
            // ONE rule (core/task-eligibility.js#recoveredStuckContent): an ordinary task is
            // re-pended; an agent wake-up never is (a Run now is Cancelled, any other ends Failed
            // with the reason), or this very sweep would run the agent again, unasked.
            const content = recoveredStuckContent(fs.readFileSync(task.path, 'utf8'), new Date().toISOString());
            atomicWrite(task.path, content);
            console.log(`[Recovery] Stuck task ${task.name} (no active lock) -> ${parseTaskField(content, 'Status')}`);
            recovered++;
        }
    }

    if (recovered > 0) {
        console.log(`[Recovery] Recovered ${recovered} stuck task(s)`);
    }
}

// --- Bound lib functions (delegate to extracted modules with supervisor directories) ---
const loadGuardrails = () => _loadGuardrails(CONFIG_DIR);
const auditLog = (toolName, args, taskName, isSubagent = false) => _auditLog(toolName, args, taskName, isSubagent, MEMORY_DIR);
const getDailyCost = () => _getDailyCost(MEMORY_DIR);
const statsLog = (stats, taskName, status) => _statsLog(stats, taskName, MEMORY_DIR, status);

// checkDeliverables / writeTaskResult imported directly from ./supervisor/task-output.js.
// createFailureNotification / extractTaskSummary need supervisor dirs/rules -> bound below.
const createFailureNotification = (taskName, errorMsg) => _createFailureNotification(taskName, errorMsg, TASKS_DIR);
const extractTaskSummary = (outputDir, metadata = {}) => _extractTaskSummary(outputDir, metadata, loadSummarizationRules());

/**
 * Final-failure hook: record a dead-letter line and fire the task's
 * `On Error:` branch task (if declared). Runs once per task per run,
 * after retries are exhausted (or after a no-retry failure).
 */
function handleFinalFailure(task, attempts, errMessage) {
    const nowIso = new Date().toISOString();
    // Compute once; used in both the dead-letter entry and the error payload.
    const safeError = String(errMessage).slice(0, 500);
    appendJsonl(path.join(MEMORY_DIR, 'dead-letter.jsonl'),
        { task: task.name, attempts, error: safeError, at: nowIso });
    const onError = parseTaskField(task.content, 'On Error');
    if (!onError) return;
    if (onError === task.name) {
        console.error(`[OnError] ${task.name}: On Error points at itself -- skipping branch`);
        return;
    }
    // Depth-1 recursion guard: if this run was itself fired by an On Error
    // event (type 'error'), do not chain another error branch -- a mutual
    // A->B->A reference would otherwise spawn supervisors forever.
    const ownEventPath = triggerInputPath(getTaskOutputDir(TASKS_DIR, task.name));
    if (fs.existsSync(ownEventPath)) {
        try {
            if (JSON.parse(fs.readFileSync(ownEventPath, 'utf8')).type === 'error') {
                console.log(`[OnError] ${task.name}: this run was itself an error branch -- not chaining further`);
                return;
            }
        } catch { /* unreadable event file: treat as non-error fire */ }
    }
    let target;
    try {
        target = resolveTaskPath(TASKS_DIR, onError);
    } catch (err) {
        console.error(`[OnError] ${task.name}: cannot resolve target task "${onError}": ${err.message} -- skipping branch`);
        return;
    }
    if (!fs.existsSync(target)) {
        console.error(`[OnError] ${task.name}: target task "${onError}" not found -- skipping branch`);
        return;
    }
    fireTriggerTask({
        taskName: onError, taskPath: target, tasksDir: TASKS_DIR,
        payload: buildFailurePayload({ sourceTask: task.name, error: safeError, attempts, firedAt: nowIso }),
        spawnFn: (name) => {
            // The source supervisor process is exiting; the child is deliberately
            // fire-and-forget and untracked by the process registry.
            //
            // `supervisorArgv` RATHER THAN A HAND-BUILT ARGV. This was the fifth
            // hand-written copy and the only one still missing the tsx loader, so
            // an `On Error:` branch pointing at a `Type: automation` task died on
            // ERR_UNKNOWN_FILE_EXTENSION ".ts" -- detached, stdio ignored, with
            // nothing to read afterwards. Five copies of an argv is precisely what
            // `roots.js` was written to end.
            const child = spawn('node', supervisorArgv([`--task=${name}`]),
                { cwd: DATA_ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, EXSECAI_DATA_DIR: DATA_ROOT } });
            child.unref();
            return child;
        },
        now: nowIso,
    });
    console.log(`[OnError] ${task.name} -> fired ${onError}`);
}

// --- Advanced Settings (Feature Flags & Configuration) ---

function getAdvancedSetting(key, defaultValue) {
    const settings = readAdvancedSettings(DATA_ROOT);
    return settings[key] !== undefined ? settings[key] : defaultValue;
}

const cleanupStaleLocks = () => _cleanupStaleLocks(MEMORY_DIR, getAdvancedSetting);
const acquireTaskLock = (taskPath) => _acquireTaskLock(taskPath, MEMORY_DIR, getAdvancedSetting);
const updateDailyCost = (costUsd) => _updateDailyCost(costUsd, MEMORY_DIR);

// --- Task Timeout & Browser Cleanup Helpers ---
// getTaskTimeout / getAgentRole / getSkillDocs are imported from
// ./supervisor/task-config.js and wrapped below to inject supervisor-scoped
// directory constants (AGENTS_DIR, cwd). taskUsesSkill is used directly
// (it takes a task object, no injected dirs needed).
// cleanupBrowserDaemon imported from ./core/browser-cleanup.js

const getTaskTimeout = (task) => _getTaskTimeout(task, getAdvancedSetting);
const getAgentRole = (agentName) => loadAgentRole(AGENTS_DIR, agentName, {
    maxChars: getAdvancedSetting('agent_role_max_chars', DEFAULT_AGENT_ROLE_MAX_CHARS),
});
const getSkillDocs = (skillsStr) => _getSkillDocs(skillsStr, CODE_ROOT);

// SubagentRegistry imported from ./lib/subagent.js

// --- Result Summarization (v4 Tier 1) ---

function loadSummarizationRules() {
    const rulesPath = path.join(CONFIG_DIR, 'summarization-rules.json');
    if (!fs.existsSync(rulesPath)) {
        return {
            enabled: true,
            default: { maxBullets: 5, includeMetrics: true, extractPatterns: [] }
        };
    }
    try {
        return JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    } catch (e) {
        console.log(`[Warning] Failed to load summarization rules: ${e.message}`);
        return { enabled: true, default: { maxBullets: 5, includeMetrics: true, extractPatterns: [] } };
    }
}


// TaskQueue replaced by PriorityTaskQueue (imported from ./lib/task-queue.js)

// --- Parallel Task Layers (v3 Step 6: Topological DAG) ---

function buildExecutionLayers(tasks) {
    const taskMap = new Map(tasks.map(t => [t.name, t]));
    const dependsOn = new Map();
    const dependents = new Map();

    for (const task of tasks) {
        const deps = parseTaskField(task.content, 'Depends On');
        const depList = deps ? deps.split(',').map(d => d.trim()).filter(Boolean) : [];
        dependsOn.set(task.name, depList);
        for (const dep of depList) {
            if (!dependents.has(dep)) dependents.set(dep, []);
            dependents.get(dep).push(task.name);
        }
    }

    const layers = [];
    const processed = new Set();

    while (processed.size < tasks.length) {
        const layer = tasks.filter(
            task => !processed.has(task.name) &&
                (dependsOn.get(task.name) || []).every(dep => processed.has(dep))
        );

        if (layer.length === 0) break;
        layers.push(layer);
        layer.forEach(t => processed.add(t.name));
    }

    return layers;
}

/**
 * Wrap processTask with retry logic based on task frontmatter fields:
 *   Retry: N           (max attempts, default 0 = no retry)
 *   Retry Backoff: exponential|linear|fixed  (default exponential)
 *   Retry Delay: 30s   (base delay, default 30s)
 *
 * On each retry, updates Retry Attempt field in the task file.
 * After all retries exhausted, the task stays Failed.
 */
async function processTaskWithRetry(task, subagentRegistry) {
    // Fire the final-failure hook at most ONCE per invocation, and never let a
    // hook error mask the original failure (fail-fast on the real path).
    let finalFailureFired = false;
    const fireFinalFailure = (attempts, errMessage) => {
        if (finalFailureFired) return;
        finalFailureFired = true;
        try {
            handleFinalFailure(task, attempts, errMessage);
        } catch (hookErr) {
            console.error(`[OnError] hook failed: ${hookErr.message}`);
        }
    };

    const maxRetries = parseInt(parseTaskField(task.content, 'Retry') || '0', 10);
    if (maxRetries <= 0) {
        try {
            await processTask(task, subagentRegistry);
        } catch (err) {
            fireFinalFailure(0, err.message);
            throw err;
        }
        const status = parseTaskField(fs.readFileSync(task.path, 'utf8'), 'Status');
        if (status === 'Failed') fireFinalFailure(0, 'task ended Failed');
        return;
    }

    const backoffType = (parseTaskField(task.content, 'Retry Backoff') || 'exponential').toLowerCase();
    const baseDelayMs = parseDelayMs(parseTaskField(task.content, 'Retry Delay'));
    const currentAttempt = parseInt(parseTaskField(task.content, 'Retry Attempt') || '0', 10);

    for (let attempt = currentAttempt; attempt <= maxRetries; attempt++) {
        try {
            // Update Retry Attempt field in the task file
            if (attempt > 0) {
                let content = fs.readFileSync(task.path, 'utf8');
                if (content.includes('Retry Attempt:')) {
                    content = content.replace(/Retry Attempt:\s*\d+/i, `Retry Attempt: ${attempt}`);
                } else {
                    content = content.replace(/^(Retry:\s*.+)$/mi, `$1\nRetry Attempt: ${attempt}`);
                }
                // Reset status back to In Progress for retry
                content = content.replace(/Status:\s*Failed/i, 'Status: In Progress');
                atomicWrite(task.path, content);
                task.content = content;

                // Calculate delay with jitter (+/- 20%)
                const delayMs = computeBackoffMs(backoffType, baseDelayMs, attempt);

                console.log(`[Retry] ${task.name} attempt ${attempt}/${maxRetries} after ${(delayMs / 1000).toFixed(1)}s delay`);
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }

            await processTask(task, subagentRegistry);

            // If processTask completes, check if the task actually succeeded
            // (processTask handles its own status transitions internally)
            const updatedContent = fs.readFileSync(task.path, 'utf8');
            const status = parseTaskField(updatedContent, 'Status');
            if (status === 'Failed' && attempt < maxRetries) {
                console.log(`[Retry] ${task.name} failed on attempt ${attempt + 1}, will retry...`);
                continue;
            }
            // Final attempt ended Failed -> fire the final-failure hook before returning.
            if (status === 'Failed') fireFinalFailure(attempt, 'task ended Failed after retries');
            return; // Success or final attempt
        } catch (err) {
            if (attempt >= maxRetries) {
                console.log(`[Retry] ${task.name} exhausted all ${maxRetries} retries. Final failure.`);
                fireFinalFailure(attempt, err.message);
                throw err;
            }
            console.log(`[Retry] ${task.name} attempt ${attempt + 1} threw: ${err.message}`);
        }
    }
}

async function processTasksLayerAsync(layer, taskQueue, guardrails, subagentRegistry) {
    const promises = [];

    for (const task of layer) {
        const priority = parseTaskField(task.content, 'Priority') || 'Medium';
        promises.push(
            taskQueue.enqueueTask(task.name, priority, async () => {
                if (guardrails.daily_cost_budget_enabled !== false) {
                    const currentCost = getDailyCost();
                    if (currentCost.total_usd >= guardrails.daily_cost_budget_usd) {
                        console.log(`[Budget] Limit reached. Skipping task: ${task.name}`);
                        return;
                    }
                }

                // Per-task lock acquisition
                const releaseLock = await acquireTaskLock(task.path);
                try {
                    // THE CLAIM (core/task-claim.js): re-read the task now that its lock is held.
                    // It runs only if it is still what was picked; an agent wake never runs
                    // without its lock. Two supervisors for one task used to both run it.
                    let fresh = null;
                    try {
                        fresh = fs.readFileSync(task.path, 'utf8');
                    } catch (e) {
                        if (e.code !== 'ENOENT') throw e;
                    }
                    const problem = claimProblem({ pickedContent: task.content, freshContent: fresh, lockAcquired: releaseLock.acquired !== false });
                    if (problem) {
                        console.error(`[Claim] Not running ${task.name}: ${problem.reason}.`);
                        if (problem.cancelRunNow) atomicWrite(task.path, cancelRunNowContent(fresh, problem.reason));
                        return;
                    }
                    await processTaskWithRetry(task, subagentRegistry);
                } catch (err) {
                    console.log(`[Error] Task ${task.name} failed: ${err.message}`);
                } finally {
                    releaseLock();
                }
            })
        );
    }

    await Promise.all(promises);
}

const shouldEvaluateTask = (task, taskResult, guardrails) => _shouldEvaluateTask(task, taskResult, guardrails, CONFIG_DIR);
const evaluateTaskResult = (task, taskResult, outputDir, subagentRegistry = null) => _evaluateTaskResult(task, taskResult, outputDir, spawnSubagent, subagentRegistry);
const orchestrateMultiAgentWorkflow = (task, goal, context, subagentRegistry = null) => _orchestrateMultiAgentWorkflow(task, goal, context, TASKS_DIR, spawnSubagent, subagentRegistry);
const planTaskHierarchically = (task, options = {}, subagentRegistry = null) => _planTaskHierarchically(task, options, TASKS_DIR, spawnSubagent, loadGuardrails, getDailyCost, subagentRegistry);
// A task's subagents work and read context in the data root, like the task itself.
const SUPERVISOR_SUBAGENT_ROOTS = Object.freeze({ workDir: DATA_ROOT, dataRoot: DATA_ROOT });

const spawnSubagent = (goal, context, outputDir, parentTaskName, maxSteps = 30, subagentRegistry = null, traceLogger = null, modelOverride = null) => _spawnSubagent(
    goal, context, outputDir, parentTaskName, maxSteps,
    resolveDefaultModel, MEMORY_DIR,
    subagentRegistry, getAdvancedSetting, traceLogger, modelOverride,
    0, SUPERVISOR_SUBAGENT_ROOTS
);

/**
 * Create custom tools available to the agent during task execution.
 * spawn_subagent is now in shared-agent-tools.js, gated by settings + task frontmatter.
 */
function createTaskTools(task, outputDir, log, subagentRegistry, trace = null, taskStartTime = Date.now(), getParentModel = null, roots = { ...SUPERVISOR_SUBAGENT_ROOTS, access: 'full' }) {
    const maxStepsPerSubagent = parseTaskOption(task.content, 'Max Steps Per Subagent', 15);
    const taskMaxSubagents = parseTaskOption(task.content, 'Max Subagents', 5);

    // Bound spawner for this task context
    const boundSpawnFn = async (goal, context, maxSteps, explicitModel, parentModel) => {
        const modelOverride = resolveSubagentModel({ explicitSpec: explicitModel, parentModel, getAdvancedSetting });
        const steps = maxSteps || maxStepsPerSubagent;
        return _spawnSubagent(
            goal, context, outputDir, task.name, steps,
            resolveDefaultModel, MEMORY_DIR,
            subagentRegistry, getAdvancedSetting, trace, modelOverride,
            0, { workDir: roots.workDir, dataRoot: roots.dataRoot }
        );
    };

    const sharedTools = createSharedAgentTools(DATA_ROOT, {
        sourceLabel: `[${task.name}]`,
        taskName: task.name,
        memoryIndex,
        logFn: log,
        env: 'tasks',
        spawnSubagentFn: boundSpawnFn,
        getParentModel,
        // A subagent always gets full coding tools, so a read-only task has none.
        subagentsOverride: roots.access === 'read-only' ? 'false' : (parseTaskField(task.content, 'Subagents') || null),
        taskMaxSubagents,
        // memory_write scope self / project: the task's Agent: pack and its Workspace: folder.
        agentName: parseTaskField(task.content, 'Agent') || null,
        projectDir: roots.workspace ? roots.workDir : null,
    });

    const tools = [...sharedTools];
    if (getAdvancedSetting('factory_enable_checkpoints', true)) {
        tools.push({
            name: "check_progress",
            label: "Save Checkpoint",
            description: "Save a progress checkpoint so the task can resume if interrupted.",
            parameters: Type.Object({
                step: Type.Number({ description: "Current step number." }),
                summary: Type.String({ description: "Brief summary of progress so far." }),
            }),
            execute: async (toolCallId, params) => {
                const checkpoint = saveCheckpoint(outputDir, {
                    step: params.step,
                    summary: params.summary,
                    elapsedMs: Date.now() - taskStartTime,
                });
                log(`[${task.name}] Checkpoint saved at step ${params.step}`);
                return {
                    content: [{ type: "text", text: `Checkpoint saved at step ${params.step}.` }],
                    details: {},
                };
            },
        });
    }

    return tools;
}

function isHeartbeatChecklistEmpty(filePath) {
    if (!fs.existsSync(filePath)) return false;
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        for (const line of content.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            if (/^#+(\s|$)/.test(trimmed)) continue;
            if (/^[-*+]\s*(\[[\sXx]?\]\s*)?$/.test(trimmed)) continue;
            return false;
        }
        return true;
    } catch (e) {
        console.log(`[Warning] Failed to read heartbeat checklist: ${e.message}`);
        return false;
    }
}

/**
 * Run one task, then report it: THE ONE EXIT every run kind passes through (prose
 * task, prompt, automation, the empty-heartbeat skip, a decomposed parent, a crash).
 * `runTask` has several early returns, but every one of them writes this run's
 * `result.json` first, so reading it back HERE is what fires `post-task` -- a run
 * kind added tomorrow is reported without anyone remembering a hook call. Until
 * 2026-10-25 the hook fired inline at the end of the prose path only, so
 * automations and heartbeats never reached it.
 */
async function processTask(task, subagentRegistry = null) {
    const startedAt = Date.now();
    // Output directory -- date-stamped for recurring tasks (F1).
    // The flat dir is the task's STABLE cross-run workspace (STATE.md, runs.jsonl);
    // the dated dir under it is this one run's scratch. A scheduled task uses both,
    // an unscheduled one has only the flat dir and needs no state layer.
    const taskBaseName = task.name.replace('.md', '');
    const hasSchedule = !!parseTaskField(task.content, 'Schedule');
    const dateStamp = new Date().toISOString().slice(0, 10);
    const flatOutputDir = path.join(TASKS_DIR, `${taskBaseName}_output`);
    const outputDir = hasSchedule ? path.join(flatOutputDir, dateStamp) : flatOutputDir;

    // A generated agent wake-up (core/agent-wake.js). Order: VALIDATE -> NO OTHER RUN -> BUDGET -> RUN.
    const wakeSlug = parseTaskField(task.content, 'Agent Wake');
    if (wakeSlug) {
        // 1. The pack must load. A broken pack keeps its wake tasks (core/agent-wake-sync.js
        //    never deletes them), so the stop is HERE: before the budget is read from it and
        //    before runTask, whose factory pre-steps can call models ahead of the role load.
        //    It ends Failed like any other early exit, with a result that reaches chat.
        let refusal = null;
        try { getAgentRole(wakeSlug); } catch (err) { refusal = err.message; }
        if (refusal) {
            console.error(`[${task.name}] Agent "${wakeSlug}" cannot wake: ${refusal}`);
            fs.mkdirSync(outputDir, { recursive: true });
            writeTaskResult(outputDir, {
                task: task.name, status: 'Failed', completedAt: new Date().toISOString(),
                durationMs: Date.now() - startedAt, metadata: { agentWakeRefused: wakeSlug },
                summary: [], metrics: {}, deliverables: [], cost: { usd: 0, tokens: 0 },
                failureReason: refusal,
            }, console.log);
            const content = fs.readFileSync(task.path, 'utf8').replace(/\n?Failure Reason:.*$/gm, '');
            atomicWrite(task.path, `${content.trimEnd()}\nFailure Reason: ${refusal}\n`);
            stampTaskFinished(task.path, 'Failed');
            // No run record and no INDEX line: the agent did not run, so its budget is untouched.
            const refused = readFreshResult(outputDir, startedAt);
            if (refused) await triggerHook('post-task', { task, taskResult: refused, outputDir });
            return;
        }
        // 2. A Run now and a scheduled wake-up of one agent never run together (asked under this
        //    task's lock; supervisor/agent-wake-run.js#wakeConflict). The one that stands down says so
        //    in INDEX.md; it is not a run, so the budget is untouched.
        const conflict = wakeConflict({ tasksDir: TASKS_DIR, memoryDir: MEMORY_DIR, slug: wakeSlug, taskContent: task.content, now: new Date() });
        if (conflict) {
            console.log(`[${task.name}] Not running: ${conflict.reason}.`);
            recordWakeSkipped({ agentsDir: AGENTS_DIR, slug: wakeSlug, kind: wakeKind(task.content), now: new Date(), status: conflict.status, answer: conflict.reason });
            if (isRunNowTask(task.content)) atomicWrite(task.path, cancelRunNowContent(fs.readFileSync(task.path, 'utf8'), conflict.reason));
            else stampTaskFinished(task.path, 'Completed');
            return;
        }
        // 3. Over its weekly budget it does not run the model.
        const budget = wakeBudget({ agentsDir: AGENTS_DIR, slug: wakeSlug, now: new Date() });
        if (budget.over) {
            console.log(`[${task.name}] Wake budget used (${budget.used}/${budget.budget} runs this week); not running the model.`);
            recordWakeSkipped({ agentsDir: AGENTS_DIR, slug: wakeSlug, kind: wakeKind(task.content), now: new Date() });
            stampTaskFinished(task.path, 'Completed');
            return;
        }
    }
    fs.mkdirSync(outputDir, { recursive: true });

    await runTask(task, subagentRegistry, { hasSchedule, flatOutputDir, outputDir });

    const taskResult = readFreshResult(outputDir, startedAt);
    if (wakeSlug && taskResult) {
        recordWakeRun({
            agentsDir: AGENTS_DIR, slug: wakeSlug, kind: wakeKind(task.content), status: taskResult.status,
            costUsd: taskResult.cost?.usd ?? 0, answer: taskResult.summary?.[0] ?? '', taskName: task.name,
            outputDir, deliverablesDir: taskResult.metadata?.deliverablesDir ?? outputDir, now: new Date(),
        });
    }
    if (taskResult) await triggerHook('post-task', { task, taskResult, outputDir });
    else console.error(`[${task.name}] Wrote no result.json this run; not reported to chat.`);
}

async function runTask(task, subagentRegistry, { hasSchedule, flatOutputDir, outputDir }) {
    console.log(`\n--- Processing task: ${task.name} ---`);
    const taskStartTime = Date.now();
    const wakeSlug = parseTaskField(task.content, 'Agent Wake'); // a generated agent wake-up (core/agent-wake.js)

    // Set up task-specific logger
    const logFile = path.join(outputDir, 'task.log');
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    const log = (msg) => {
        const timestamp = new Date().toISOString();
        const formattedMsg = `[${timestamp}] ${msg}\n`;
        process.stdout.write(msg + '\n');
        logStream.write(formattedMsg);
    };

    log(`[${task.name}] Output directory: ${outputDir}`);

    // Initialize execution trace logger
    const trace = createTraceLogger(task.name, outputDir);

    // Empty checklist optimization for heartbeat tasks
    if (parseTaskField(task.content, 'Agent') === 'SELF' && task.name.includes('heartbeat')) {
        const checklistPath = path.join(DATA_ROOT, 'HEARTBEAT.md');
        if (isHeartbeatChecklistEmpty(checklistPath)) {
            log(`[${task.name}] Heartbeat checklist empty, skipping API call.`);
            // Single read-modify-write: update both Status and Last Run
            const now = new Date().toISOString();
            let content = fs.readFileSync(task.path, 'utf8');
            content = content.replace('Status: Pending', 'Status: Completed');
            content = content.replace(/Last Run:\s*.+/i, `Last Run: ${now}`);
            atomicWrite(task.path, content);
            writeTaskResult(outputDir, { task: task.name, status: 'Completed', completedAt: now,
                durationMs: 0, metadata: { heartbeatOk: true, skippedReason: 'empty-checklist' },
                summary: [], metrics: {}, deliverables: [], cost: { usd: 0, tokens: 0 } }, log);
            logStream.end();
            return;
        }
    }

    // -----------------------------------------------------------------------
    // Type: automation -- a Task whose body is a GRAPH instead of a prose prompt.
    //
    // AN EARLY RETURN, deliberately, exactly like the heartbeat short-circuit
    // above. Everything after `promptWithTimeout` reaches back into `session` --
    // cost via getSessionStats, self-evolution's runReflection, the evaluation
    // subagent, disposeAgentSession -- each inside a log-only try/catch. A graph
    // threaded through that tail would look GREEN while five consumers failed
    // silently, and the one that matters is cost, which would never reach the
    // budget gate. A graph run is not an agent session; it does not borrow the
    // agent session's epilogue.
    //
    // Imported LAZILY because it reaches the automation engine, which is
    // TypeScript: a plain `node scripts/supervisor.js` sweep of prose tasks must
    // still boot. The spawn sites pass `--import tsx/esm` so a real automation
    // task can load it.
    // READ FROM CONTENT, not from `task.type`. Single-task mode -- which IS the
    // fire path -- builds a bare `{name, path, content, project}` with no parsed
    // frontmatter (`supervisor.js`, the `targetTask` branch), so `task.type` is
    // undefined there and an automation would fall straight through to the agent
    // session. Measured the expensive way: a fire-path test spent $1.67 running a
    // coding agent against a graph task. The heartbeat block above reads its own
    // field off `task.content` for exactly this reason.
    if (parseTaskField(task.content, 'Type') === 'automation') {
        const automationName = parseTaskField(task.content, 'Automation') || task.automation;
        try {
            updateTaskStatus(task.path, 'Pending', 'In Progress');
            const { runAutomationTask } = await import('./supervisor/automation-task.js');
            const outcome = await runAutomationTask({
                task: { ...task, automation: automationName },
                outputDir,
                // THE FIRED EVENT LIVES IN THE STABLE DIR, not this run's dated
                // one: `task-fire.js:29-30` writes it to `getTaskOutputDir(...)`.
                // A module automation reads it there for its trigger identity, and
                // writes its at-most-once records beside it so they outlive a day.
                eventDir: getTaskOutputDir(TASKS_DIR, task.name),
                dataRoot: DATA_ROOT, projectRoot: CODE_ROOT, log, trace,
            });
            stampTaskFinished(task.path, outcome.status);
            log(`[${task.name}] Automation task ${outcome.status}`);
        } catch (err) {
            log(`[${task.name}] Automation task FAILED: ${err.message}`);
            trace.logEvent('automation_error', { error: err.message });
            writeTaskResult(outputDir, {
                task: task.name, status: 'Failed', completedAt: new Date().toISOString(),
                durationMs: Date.now() - taskStartTime, metadata: { automation: automationName ?? null },
                summary: [], metrics: {}, deliverables: [], cost: { usd: 0, tokens: 0 },
                failureReason: err.message,
            }, log);
            stampTaskFinished(task.path, 'Failed');
        }
        logStream.end();
        return;
    }

    // The task's own session model, read when the agent calls spawn_subagent (the
    // session is created further down, after these tools).
    const getParentModel = () => (session?.model ? { provider: session.model.provider, id: session.model.id } : null);
    // Where the agent works: the data root, or the `Workspace:` folder. A bad or
    // unregistered workspace fails the run here, before any session is built.
    let roots;
    // Where the agent's own files go: `_output` normally; for a workspace task, a
    // hidden folder in the project (bookkeeping -- log, trace, result -- stays in `_output`).
    let deliverablesDir = outputDir;
    try {
        roots = await resolveTaskRoots(task.content, { dataRoot: DATA_ROOT, configDir: CONFIG_DIR });
        if (roots.workspace) {
            const now = new Date();
            const two = (n) => String(n).padStart(2, '0');
            // Local time, with seconds: a retry in the same minute must not reuse the folder.
            const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
            deliverablesDir = await prepareWorkspaceOutput(roots.workDir, task.name.replace('.md', ''), stamp);
            log(`[${task.name}] Workspace "${roots.workspace}" (${roots.access}): ${roots.workDir}; files go to ${deliverablesDir}`);
        }
    } catch (err) {
        log(`[${task.name}] Workspace refused: ${err.message}`);
        trace.logEvent('error', { errorType: 'workspace', message: err.message });
        writeTaskResult(outputDir, {
            task: task.name, status: 'Failed', completedAt: new Date().toISOString(),
            durationMs: Date.now() - taskStartTime, metadata: { workspace: parseTaskField(task.content, 'Workspace') },
            summary: [], metrics: {}, deliverables: [], cost: { usd: 0, tokens: 0 },
            failureReason: err.message,
        }, log);
        stampTaskFinished(task.path, 'Failed');
        logStream.end();
        return;
    }
    const customTools = createTaskTools(task, outputDir, log, subagentRegistry, trace, taskStartTime, getParentModel, roots);

    // Mark as In Progress before multi-agent so the UI reflects reality during sub-agent runs.
    // The session catch block below transitions In Progress -> Failed on error, which works
    // correctly because the status is already In Progress when the session starts.
    // recoverStuckTasks() will also detect In Progress with no lock and reset on next run.
    updateTaskStatus(task.path, 'Pending', 'In Progress');

    // Factory pre-steps: multi-agent pre-analysis, pre-execution planning, auto-decompose.
    const { multiAgentResult, preExecutionPlan, shouldPlanHierarchically, decomposedInto } = await runTaskFactorySteps(task, {
        getAdvancedSetting,
        orchestrateMultiAgentWorkflow,
        planTaskHierarchically: (t, options, spawn, registry) =>
            _planTaskHierarchically(t, options, TASKS_DIR, spawn, loadGuardrails, getDailyCost, registry),
        materializePlan: (t, plan, project, logFn) => materializePlan(t, plan, project, TASKS_DIR, logFn),
        onDecomposed: (childTasks) => {
            updateTaskStatus(task.path, 'In Progress', 'Completed');
            writeTaskResult(outputDir, {
                task: task.name,
                status: 'Completed',
                completedAt: new Date().toISOString(),
                durationMs: Date.now() - taskStartTime,
                metadata: { decomposed: true, childTasks },
                summary: [`Decomposed into ${childTasks} child tasks`],
                metrics: {},
                deliverables: [],
                cost: { usd: 0, tokens: 0 },
            }, log);
            logStream.end();
        },
        spawnSubagent,
        factoryRoleModel,
        subagentRegistry,
        trace,
        log,
    });
    if (decomposedInto !== null) return;

    // Browser session isolation: set unique session name for browser tasks
    let browserSessionName = null;
    const savedBrowserSession = process.env.AGENT_BROWSER_SESSION;
    if (taskUsesSkill(task, 'agent-browser') || taskUsesSkill(task, 'smart-crawler')) {
        browserSessionName = 'task-' + task.name.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 50);
        process.env.AGENT_BROWSER_SESSION = browserSessionName;
    }

    let session = null;
    try {

        const sessionManager = SessionManager.create(roots.workDir, outputDir);

        // The supervisor runs Pi; harness and model belong to a chat, not an agent
        // (agent files carry neither), so the task's Model: field is the one tier
        // above Pi's saved default.
        const agentNameForScope = parseTaskField(task.content, 'Agent');
        const { body: agentRole, memory: agentMemory, skills: agentSkills } = getAgentRole(agentNameForScope);
        const resolved = await resolveDefaultModel([
            { spec: parseTaskField(task.content, 'Model'), source: 'the task Model: field' },
        ]);
        const resolvedModelId = resolved.model?.id || resolved.settingsManager?.getDefaultModel() || '';

        // Build system prompt context blocks (injected via appendSystemPromptOverride)
        const contextOverride = parseTaskField(task.content, 'Context');
        const defaultProfile = agentNameForScope === 'SELF'
          ? getAdvancedSetting('context_defaults', {}).task_self || 'light'
          : getAdvancedSetting('context_defaults', {}).task || 'full';
        const contextProfile = contextOverride || defaultProfile;
        const bootstrapContext = loadBootstrapContext(contextProfile, DATA_ROOT);
        // `.body` only: frontmatter is configuration (model/harness/skills), never
        // prompt text -- injecting it would read to the model as instructions.
        // `.body` only: frontmatter is configuration (model/harness), never prompt
        // text -- injecting it would read to the model as instructions.
        const agentSection = agentRole
            ? `\nAgent Role:\n${renderAgentRoleBlock(agentNameForScope, agentRole, agentMemory, agentSkills)}`
            : '';
        const skillsStr = parseTaskField(task.content, 'Skills');
        const skillDocs = getSkillDocs(skillsStr);
        const skillsSection = skillDocs ? `\nSkills Reference:\n${skillDocs}` : '';
        // The task's `Domain:` playbook (agents carry no domain since packs).
        const playbookSection = getDomainPlaybookSection(task.content, MEMORY_DIR);

        // Create resource loader that injects bootstrap/role/skills into system prompt
        // (extension providers already registered by resolveDefaultModel above)
        const contextResourceLoader = new DefaultResourceLoader({
            cwd: roots.workDir,
            agentDir: resolved.agentDir,
            settingsManager: resolved.settingsManager,
            appendSystemPromptOverride: (base) => appendContextBlocks(base, [
                bootstrapContext,
                agentSection,
                skillsSection,
                playbookSection,
                fastBlockOrEmpty(!!getAdvancedSetting('fast_mode_enabled', false)),
            ]),
        });
        await contextResourceLoader.reload();

        ({ session } = await createAgentSession({
            cwd: roots.workDir,
            agentDir: resolved.agentDir,
            model: resolved.model,
            tools: roots.access === 'read-only' ? createReadOnlyTools(roots.workDir) : createCodingTools(roots.workDir),
            customTools,
            sessionManager,
            settingsManager: resolved.settingsManager,
            authStorage: resolved.authStorage,
            modelRegistry: resolved.modelRegistry,
            resourceLoader: contextResourceLoader,
        }));

        // Validate provider is in global API registry (fail fast on misconfiguration)
        const modelApi = session.model?.api || resolved.model?.api || 'unknown';
        const providerOk = !!getApiProvider(modelApi);
        if (!providerOk) {
            throw new Error(`Provider "${modelApi}" not found in global API registry. Check extension registration.`);
        }
        log(`[${task.name}] Provider "${modelApi}" verified in registry`);

        let agentResponseText = '';
        let turnCount = 0;
        let pendingSteering = null;
        // The run names its own session file: Pi writes nothing to it until the
        // first reply, so without this a reader can only guess among earlier
        // runs' files (core/jsonl.js#findRunSessionFile).
        trace.logEvent('session_start', {
            model: resolvedModelId || 'unknown',
            sessionFile: path.basename(sessionManager.getSessionFile()),
        });
        session.subscribe(event => {
            if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta) {
                process.stdout.write(event.assistantMessageEvent.delta);
                logStream.write(event.assistantMessageEvent.delta);
                agentResponseText += event.assistantMessageEvent.delta;
            }
            if (event.type === "turn_end") {
                process.stdout.write('\n');
                logStream.write('\n');
                turnCount++;
                log(`[${task.name}] Step completed.`);
                trace.logEvent('turn_end', { turn: turnCount });

                // Factory: Mid-execution steering (Step 6)
                // Accumulate steering content to inject into the main prompt flow
                if (getAdvancedSetting('factory_enable_steering', true)) {
                    const steeringPath = path.join(outputDir, 'steering.md');
                    try {
                        if (fs.existsSync(steeringPath)) {
                            const steeringContent = fs.readFileSync(steeringPath, 'utf8').trim();
                            if (steeringContent) {
                                fs.writeFileSync(steeringPath, '');
                                log(`[${task.name}] Steering guidance received, will inject on next prompt.`);
                                trace.logEvent('steering_received', { length: steeringContent.length });
                                pendingSteering = steeringContent;
                            }
                        }
                    } catch { /* non-critical */ }
                }
            }
            if (event.type === "tool_execution_start") {
                log(`\n[${task.name}] Executing tool: ${event.toolName}`);
                if (event.args) {
                    log(`Input: ${JSON.stringify(event.args, null, 2)}`);
                }
                // F11: Audit logging for main task tool calls
                auditLog(event.toolName, event.args, task.name);
                trace.logEvent('tool_call', {
                    tool: event.toolName,
                    args: event.args ? JSON.stringify(event.args).slice(0, 500) : undefined,
                });
            }
            if (event.type === "tool_execution_end") {
                log(`[${task.name}] Tool ${event.toolName} finished.`);
                trace.logEvent('tool_result', { tool: event.toolName });
            }
        });

        // Load dependency output for chained tasks (Uses Output: true)
        const depOutput = loadDependencyOutput(task.content, TASKS_DIR);

        // Cross-run persistent state. Scheduled tasks only: an unscheduled task
        // runs once, so there is no previous run to carry anything forward from.
        const stateContext = hasSchedule
            ? loadTaskState(flatOutputDir, { runOutputDir: outputDir })
            : '';

        // Load trigger event payload for event-triggered tasks (Trigger: ...).
        // The trigger-daemon wrote it to the same canonical output dir.
        const triggerPayload = loadTriggerPayload(getTaskOutputDir(TASKS_DIR, task.name));

        // Factory: Load checkpoint for crash recovery
        const checkpoint = getAdvancedSetting('factory_enable_checkpoints', true) ? loadCheckpoint(outputDir) : null;
        if (checkpoint) log(`[${task.name}] Loaded checkpoint from step ${checkpoint.step}`);
        const multiAgentContext = getAdvancedSetting('factory_enable_multiagent_injection', true)
            ? multiAgentResult?.context || null
            : null;

        // Factory: Log context injection for pipeline observability
        if (multiAgentContext || preExecutionPlan || checkpoint) {
            trace.logEvent('factory_context_injected', {
                hasMultiAgent: !!multiAgentContext,
                hasPlan: !!preExecutionPlan,
                hasCheckpoint: !!checkpoint,
            });
        }

        // Bootstrap context, agent role, and skills are in the system prompt
        // (appendSystemPromptOverride above); the user prompt is the task instruction.
        const prompt = buildTaskPrompt({
            depOutput, triggerPayload, stateContext, checkpoint, multiAgentContext,
            plan: preExecutionPlan, taskName: task.name, outputDir, content: task.content,
            workspace: roots.workspace ? { workDir: roots.workDir, deliverablesDir, access: roots.access } : null,
            // Read per task start, never cached; null when the project has no MEMORY.md.
            projectMemory: roots.workspace ? await loadProjectMemoryBlock(roots.workDir) : null,
        }) + (wakeSlug ? ownedProjectsBlock(ownedProjectsFor(CONFIG_DIR, wakeSlug)) : '');

        // Task-level timeout: abort session if it exceeds the configured limit
        const taskTimeoutMinutes = getTaskTimeout(task);
        const taskTimeoutMs = taskTimeoutMinutes * 60 * 1000;
        log(`[${task.name}] Timeout: ${taskTimeoutMinutes} minutes`);

        await promptWithTimeout(session, prompt, taskTimeoutMs);
        // Factory: Process any accumulated steering guidance after main prompt
        while (pendingSteering) {
            const steeringMsg = /** @type {string} */ (pendingSteering);
            pendingSteering = null;
            trace.logEvent('factory_steering_injected', { length: steeringMsg.length });
            log(`[${task.name}] Injecting steering guidance...`);
            await promptWithTimeout(session, `[STEERING GUIDANCE FROM HUMAN OPERATOR]\n${steeringMsg}\n\nAcknowledge this guidance and adjust your approach accordingly.`, 5 * 60 * 1000);
        }

        // A read-only agent cannot write files, so what it said is its result.
        if (roots.workspace) atomicWrite(path.join(deliverablesDir, 'response.md'), agentResponseText);

        log(`\n[${task.name}] Agent finished work.`);
        trace.logEvent('session_end', { turns: turnCount, status: 'completed' });

        // F15: Log session stats and update daily cost
        let sessionStats = null;
        try {
            sessionStats = session.getSessionStats();
            // @ts-ignore - model property may not be in SDK SessionStats type
            if (resolvedModelId) sessionStats.model = resolvedModelId;
            if (!sessionStats.cost && sessionStats.tokens) {
                sessionStats.cost = estimateCost(sessionStats.tokens, resolvedModelId);
            }
            await updateDailyCost(sessionStats.cost || 0);
            log(`[${task.name}] Session cost: $${(sessionStats.cost || 0).toFixed(4)}, tokens: ${sessionStats.tokens?.total || 0}`);
        } catch { /* stats logging is non-critical */ }

        // F8: Deterministic deliverable check
        const deliverableResult = checkDeliverables(task.content, deliverablesDir);
        let taskResult = {
            task: task.name,
            status: 'Completed',
            completedAt: new Date().toISOString(),
            durationMs: Date.now() - taskStartTime,
            metadata: {
                role: AGENT_SPECIALIZATION.EXECUTOR,
                planningLevel: PLANNING_LEVELS.OPERATIONAL,
                taskType: 'general',
                ...(roots.workspace ? { workspace: roots.workspace, access: roots.access, deliverablesDir } : {}),
                ...(wakeSlug ? { agentWake: { slug: wakeSlug, name: agentDisplayName(AGENTS_DIR, wakeSlug) } } : {}),
            },
            summary: [],
            metrics: {},
            deliverables: [],
            cost: {
                usd: sessionStats?.cost || 0,
                tokens: sessionStats?.tokens?.total || 0,
                model: resolvedModelId || undefined,
            },
            multiAgent: null  // Will be populated if multi-agent workflow ran
        };

        // Capture HEARTBEAT_OK for SELF agent tasks
        if (parseTaskField(task.content, 'Agent') === 'SELF') {
            taskResult.metadata.heartbeatOk = agentResponseText.includes('HEARTBEAT_OK');
        }

        // Add multi-agent results if available
        if (multiAgentResult) {
            taskResult.multiAgent = {
                pattern: multiAgentResult.pattern,
                agents: multiAgentResult.agents,
                durationMs: multiAgentResult.durationMs,
                contextSummary: typeof multiAgentResult.context === 'string'
                    ? multiAgentResult.context.slice(0, 500)
                    : JSON.stringify(multiAgentResult.context).slice(0, 500),
            };
        }

        if (!deliverableResult.valid) {
            log(`[${task.name}] Missing deliverables: ${deliverableResult.missing.join(', ')}`);
            updateTaskStatus(task.path, 'In Progress', 'Failed');
            taskResult.status = 'Failed';
            taskResult.failureReason = `Missing deliverables: ${deliverableResult.missing.join(', ')}`;
            // Write failure detail to task file (remove any previous Failure Reason lines first)
            let content = fs.readFileSync(task.path, 'utf8');
            content = content.replace(/\n?Failure Reason:.*$/gm, '');
            content = content.trimEnd() + `\nFailure Reason: ${taskResult.failureReason}\n`;
            atomicWrite(task.path, content);
        } else {
            // P6: Supervisor always manages status transitions
            updateTaskStatus(task.path, 'In Progress', 'Completed');

            // Extract summary and collect deliverables
            try {
                const extractedSummary = await extractTaskSummary(deliverablesDir, taskResult.metadata);
                taskResult.summary = extractedSummary.findings;
                taskResult.metrics = extractedSummary.metrics;
            } catch (e) {
                log(`[Warning] Failed to extract summary: ${e.message}`);
            }
            // A wake-up ends with SILENT or one suggestion: that final paragraph IS its summary.
            if (wakeSlug) {
                taskResult.summary = [finalAnswer(agentResponseText)].filter(Boolean);
                // An `ASK:` line is a question for the owner: report-run.js carries it to the dashboard,
                // which puts it in the agent's own chat (chat-kinds.js agent kind `ask`).
                const ask = askOf(agentResponseText);
                if (ask) taskResult.metadata.agentWake.ask = ask;
            }

            // Collect deliverable files
            try {
                const delMatch = task.content.match(/## Deliverables\s*\n([\s\S]*?)(?=\n##|\n---|\s*$)/);
                if (delMatch) {
                    const lines = delMatch[1].split('\n').map(l => l.trim()).filter(Boolean);
                    for (const line of lines) {
                        const fileMatch = line.match(/^-\s+(?:`([^`]+)`|(\S+\.\w+))/);
                        if (fileMatch) {
                            const fileName = fileMatch[1] || fileMatch[2];
                            taskResult.deliverables.push(fileName);
                        }
                    }
                }
            } catch (e) {
                // Non-critical
            }

            // Self-evolution: run reflection BEFORE evaluation so selfEvalScore is available
            const seSettings = getAdvancedSetting('self_evolution', {});
            const seEnabled = seSettings.enabled !== false;
            if (seEnabled && seSettings.reflect_contexts?.task !== false && taskResult.status === 'Completed') {
                try {
                    const priority = parseTaskField(task.content, 'Priority') || 'Medium';
                    const minPriority = seSettings.reflect_min_priority || 'Medium';
                    const priorityRank = { Low: 0, Medium: 1, High: 2 };
                    if ((priorityRank[priority] ?? 1) >= (priorityRank[minPriority] ?? 1)) {
                        const durationSec = ((Date.now() - taskStartTime) / 1000).toFixed(1);
                        const costStr = taskResult.cost?.usd ? `$${taskResult.cost.usd.toFixed(4)}` : 'N/A';
                        const includeUserLearning = seSettings.user_learning_enabled !== false;
                        // agentNameForScope is the task's `Agent:` field, resolved
                        // above for the harness/model lookup. Null for a task that
                        // names no agent, which leaves the insight unattributed.
                        const reflectionPrompt = generateReflectionPrompt(task.name, taskResult.status, durationSec, costStr, { includeUserLearning, agentName: agentNameForScope });
                        const timeout = seSettings.reflection_timeout_ms || 180000;
                        const result = await runReflection(session, reflectionPrompt, timeout);
                        if (result?.selfScore != null) {
                            taskResult.selfEvalScore = result.selfScore;
                            log(`[${task.name}] Self-evolution reflection completed (self-score: ${result.selfScore}).`);
                        } else {
                            log(`[${task.name}] Self-evolution reflection completed (no self-score parsed).`);
                        }
                        trace.logEvent('self_evolution_reflect', { selfScore: result?.selfScore ?? null });
                    }
                } catch (e) {
                    log(`[Warning] Self-evolution reflection failed: ${e.message}`);
                }
            }

            // Self-evolution: prune the insight store. Off unless prune_enabled is
            // exactly true, so an absent or non-boolean value leaves it disabled.
            if (seEnabled && seSettings.prune_enabled === true) {
                try {
                    const pruned = pruneInsights(MEMORY_DIR, {
                        maxInsights: seSettings.max_insights,
                        maxAgeDays: seSettings.max_insight_age_days,
                    });
                    if (pruned.removed > 0) {
                        log(`[${task.name}] Self-evolution prune removed ${pruned.removed} insight(s), ${pruned.remaining} remaining.`);
                    }
                } catch (e) {
                    // Non-critical: pruning must never fail a task.
                    log(`[Warning] Self-evolution insight prune failed: ${e.message}`);
                }
            }

            // v4 Tier 2A: Task Evaluation for HIGH priority tasks
            // Self-evolution: force evaluation if agent self-scored <= 2 (low confidence)
            const guardrails = loadGuardrails();
            const forceEvalBySelfScore = typeof taskResult.selfEvalScore === 'number' && taskResult.selfEvalScore <= 2;
            if (forceEvalBySelfScore) {
                trace.logEvent('evaluation_forced_by_self_score', { selfEvalScore: taskResult.selfEvalScore });
            }
            if (forceEvalBySelfScore || shouldEvaluateTask(task, taskResult, guardrails)) {
                trace.logEvent('evaluation_start', { priority: parseTaskField(task.content, 'Priority') });
                try {
                    // Factory: resolve validator model override for evaluation subagent
                    let evalSpawnFn = spawnSubagent;
                    const valModel = factoryRoleModel('validator', { getAdvancedSetting });
                    if (valModel) {
                        evalSpawnFn = (goal, ctx, dir, parent, steps, reg) =>
                            spawnSubagent(goal, ctx, dir, parent, steps, reg, trace, valModel);
                    }
                    const evaluation = await _evaluateTaskResult(task, taskResult, deliverablesDir, evalSpawnFn, subagentRegistry);
                    taskResult.evaluation = evaluation;
                    trace.logEvent('evaluation_end', { passed: evaluation.passed });

                    if (!evaluation.passed) {
                        taskResult.failureReason = 'Failed evaluation: ' + evaluation.reviewerFeedback.slice(0, 200);
                        updateTaskStatus(task.path, 'Completed', 'Failed');
                        taskResult.status = 'Failed';
                        log(`[Evaluation] Task did not pass review. Status: Failed.`);
                    }
                } catch (e) {
                    log(`[Warning] Evaluation failed: ${e.message}`);
                }
            }

            // v4 Tier 2B: Hierarchical Planning for complex tasks (post-execution fallback)
            // Only runs if pre-execution planning was disabled
            if (!getAdvancedSetting('factory_enable_pre_execution_planning', true) && shouldPlanHierarchically && taskResult.status === 'Completed') {
                try {
                    log(`[${task.name}] Generating hierarchical plan for reference (post-execution)...`);
                    const hierarchicalPlan = await planTaskHierarchically(task, {
                        includeStrategic: true,
                        includeTactical: true,
                    }, subagentRegistry);

                    if (hierarchicalPlan) {
                        taskResult.hierarchicalPlan = {
                            planPath: path.join(outputDir, 'hierarchical-plan.json'),
                            strategic: hierarchicalPlan.levels.strategic?.output?.slice(0, 500),
                            tactical: hierarchicalPlan.levels.tactical?.output?.slice(0, 500),
                        };
                    }
                } catch (e) {
                    log(`[Warning] Hierarchical planning failed: ${e.message}`);
                }
            }

            // Attach pre-execution plan to result if it was run earlier
            if (preExecutionPlan) {
                taskResult.hierarchicalPlan = {
                    planPath: path.join(outputDir, 'hierarchical-plan.json'),
                    strategic: preExecutionPlan.levels.strategic?.output?.slice(0, 500),
                    tactical: preExecutionPlan.levels.tactical?.output?.slice(0, 500),
                };
            }
        }

        writeTaskResult(outputDir, taskResult, log);

        // Cross-run state. Promote the STATE.md the agent wrote in this run's
        // dir up to the stable one, then record the run. The record is
        // supervisor-written, so it survives a model that skipped housekeeping.
        if (hasSchedule) {
            if (promoteRunState(outputDir, flatOutputDir)) log(`[${task.name}] Promoted STATE.md to ${flatOutputDir}`);
            appendRunRecord(flatOutputDir, {
                status: taskResult.status,
                durationMs: taskResult.durationMs,
                costUsd: taskResult.cost?.usd,
                summary: Array.isArray(taskResult.summary) ? (taskResult.summary[0] || '') : '',
            });
        }

        // Log stats event with final status (after status is determined)
        if (sessionStats) {
            try { statsLog(sessionStats, task.name, taskResult.status); } catch { /* non-critical */ }
        }

        // Post-task: Deterministic metadata append to daily log
        try {
            const today = new Date().toISOString().slice(0, 10);
            const dailyPath = path.join(MEMORY_DIR, 'daily', `${today}.md`);
            fs.mkdirSync(path.dirname(dailyPath), { recursive: true });
            const durationSec = ((Date.now() - taskStartTime) / 1000).toFixed(1);
            const costStr = taskResult.cost?.usd ? `$${taskResult.cost.usd.toFixed(4)}` : 'N/A';
            const entry = `\n- **${task.name}** | ${taskResult.status} | ${durationSec}s | ${costStr} | ${new Date().toISOString()}\n`;
            fs.appendFileSync(dailyPath, entry);
        } catch (e) {
            log(`[Warning] Failed to append task metadata to daily log: ${e.message}`);
        }

        // F1: Update Last Run for recurring tasks (also for tasks with Last Run field)
        if (hasSchedule || task.content.includes('Last Run:')) {
            const now = new Date().toISOString();
            let content = fs.readFileSync(task.path, 'utf8');
            if (content.includes('Last Run:')) {
                content = content.replace(/Last Run:\s*.+/i, `Last Run: ${now}`);
            } else {
                content = content.replace(/^(Status:\s*.+)$/mi, `$1\nLast Run: ${now}`);
            }
            atomicWrite(task.path, content);
        }

    } catch (error) {
        const errorType = classifyError(error);
        log(`\n[${task.name}] Error (${errorType}): ${error.message}`);
        trace.logEvent('error', { errorType, message: error.message });
        trace.logEvent('session_end', { status: 'failed', errorType });
        updateTaskStatus(task.path, 'In Progress', 'Failed');

        writeTaskResult(outputDir, {
            task: task.name,
            status: 'Failed',
            completedAt: new Date().toISOString(),
            durationMs: Date.now() - taskStartTime,
            error: {
                type: errorType,
                message: error.message,
                stack: error.stack,
            },
            metadata: {
                role: AGENT_SPECIALIZATION.EXECUTOR,
                planningLevel: PLANNING_LEVELS.OPERATIONAL,
                taskType: 'general',
            }
        }, log);

        if (hasSchedule) {
            // A run that died may still have written state before it died.
            promoteRunState(outputDir, flatOutputDir);
            appendRunRecord(flatOutputDir, {
                status: 'Failed',
                durationMs: Date.now() - taskStartTime,
                costUsd: null,
                summary: `${errorType}: ${error.message}`,
            });
        }

        // Log a minimal stats event for error-path failures so analytics tracks them
        try { statsLog({ cost: 0, tokens: { input: 0, output: 0 } }, task.name, 'Failed'); } catch { /* non-critical */ }

        // F19: Create failure notification for high-priority tasks
        const priority = parseTaskField(task.content, 'Priority');
        if (priority === 'High') {
            createFailureNotification(task.name, `${errorType}: ${error.message}`);
        }
    } finally {
        // P3: dispose main task session. Awaited, and via the adapter, so
        // extensions get session_shutdown and stop their timers -- otherwise the
        // process never exits (see disposeAgentSession).
        await disposeAgentSession(session);

        // Browser cleanup: close daemon session to prevent poisoned state
        if (browserSessionName) {
            cleanupBrowserDaemon(browserSessionName, log).catch((e) => {
                log(`[Browser] Cleanup error: ${e.message}`);
            });
        }

        // Restore original AGENT_BROWSER_SESSION env var
        if (browserSessionName) {
            if (savedBrowserSession !== undefined) {
                process.env.AGENT_BROWSER_SESSION = savedBrowserSession;
            } else {
                delete process.env.AGENT_BROWSER_SESSION;
            }
        }

        logStream.end();
    }
}


/**
 * Clean up completed SELF/heartbeat-* tasks older than cleanup_after_days.
 */
function cleanupOldSelfTasks() {
    const cleanupDays = 7;
    const selfDir = path.join(TASKS_DIR, 'SELF');
    if (!fs.existsSync(selfDir)) return;

    const cutoff = Date.now() - cleanupDays * 24 * 60 * 60 * 1000;
    let cleaned = 0;
    for (const f of fs.readdirSync(selfDir)) {
        const fullPath = path.join(selfDir, f);
        try {
            // Clean heartbeat_output date-stamped subdirs older than 7 days
            if (f === 'heartbeat_output' && fs.statSync(fullPath).isDirectory()) {
                for (const sub of fs.readdirSync(fullPath)) {
                    const subPath = path.join(fullPath, sub);
                    const subStat = fs.statSync(subPath);
                    if (subStat.isDirectory() && subStat.mtimeMs < cutoff) {
                        fs.rmSync(subPath, { recursive: true });
                        cleaned++;
                    }
                }
            }
            // Clean legacy heartbeat-*_output dirs from old system
            if (f.startsWith('heartbeat-') && f.endsWith('_output')) {
                if (fs.statSync(fullPath).mtimeMs < cutoff) {
                    fs.rmSync(fullPath, { recursive: true });
                    cleaned++;
                }
            }
            // Clean legacy heartbeat-*.md timestamped files from old system
            if (f.startsWith('heartbeat-') && f.endsWith('.md') && !f.startsWith('_')) {
                if (fs.statSync(fullPath).mtimeMs < cutoff) {
                    fs.unlinkSync(fullPath);
                    cleaned++;
                }
            }
        } catch { /* skip */ }
    }
    if (cleaned > 0) console.log(`[Heartbeat] Cleaned up ${cleaned} old SELF task(s).`);
}

async function main(targetTask = null) {
    // P7: Bootstrap MEMORY, AGENTS, and CONFIG directories
    fs.mkdirSync(MEMORY_DIR, { recursive: true });
    fs.mkdirSync(AGENTS_DIR, { recursive: true });
    fs.mkdirSync(CONFIG_DIR, { recursive: true });

    // Initialize memory index
    // A READER for the whole run (tools' mutations are routed to the writer). The
    // one exception is the pre-run sync below, which holds the writer lease only
    // when no live writer exists.
    memoryIndex = createRoutedReader(MEMORY_DIR, { owner: `supervisor pid ${process.pid}` });

    // Register built-in hooks
    registerHook('pre-run', 'cleanup-locks', () => cleanupStaleLocks());
    registerHook('pre-run', 'memory-index-sync', async () => {
        // Live writer (the dashboard's host): skip, it keeps the index current. None
        // (CLI run, dashboard down): take the lease, sync, release. Never two writers.
        try {
            await syncIfNoLiveWriter(MEMORY_DIR, `supervisor pid ${process.pid}`, { log: (l) => console.log(l) });
        } catch (e) { console.log(`[Warning] Memory index sync failed: ${e.message}`); }
    });
    registerHook('post-run', 'cleanup-self-tasks', () => cleanupOldSelfTasks());

    // Every finished run goes to the owner's chat, in the General Manager's batched
    // note (supervisor/report-run.js). processTask is the one place this fires. The record
    // goes by file through the run outbox (core/run-outbox.js); the POST is only a bell.
    registerHook('post-task', 'report-to-chat', ({ task, taskResult, outputDir }) =>
        reportRun(runRecord(task, taskResult, outputDir), { outboxDir: runOutboxDir(TASKS_DIR) }));

    // Trigger pre-run hooks
    await triggerHook('pre-run', { MEMORY_DIR, CONFIG_DIR, TASKS_DIR });

    // F15: Check daily cost budget before processing any tasks
    const guardrails = loadGuardrails();
    if (guardrails.daily_cost_budget_enabled !== false) {
        const dailyCost = getDailyCost();
        if (dailyCost.total_usd >= guardrails.daily_cost_budget_usd) {
            console.log(`Daily cost budget reached: $${dailyCost.total_usd.toFixed(2)} >= $${guardrails.daily_cost_budget_usd}. Skipping tasks.`);
            return;
        }
    } else {
        console.log('Daily cost budget enforcement is disabled.');
    }

    // Recover tasks stuck in "In Progress" with no active lock/process
    recoverStuckTasks();

    // Single-task mode: load the file directly. Bypasses getPendingTasks
    // entirely (which is for batch discovery, filters out prompt tasks, and
    // re-arms due recurring tasks as a side effect). The caller (scheduler or
    // CLI user) has already decided this specific task should run -- we just
    // need to validate it exists and is Pending.
    let tasks;
    if (targetTask) {
        const taskPath = resolveTaskPath(TASKS_DIR, targetTask);
        if (!fs.existsSync(taskPath)) {
            console.log(`[Single-task] "${targetTask}" not found on disk.`);
            return;
        }
        const content = fs.readFileSync(taskPath, 'utf8');
        const status = parseTaskField(content, 'Status');
        // A "Run now" task is born Queued (core/agent-wake.js#RUN_NOW_STATUS): this mode alone
        // accepts it, so no sweep ever does. Anything else must be Pending.
        const queuedRunNow = status === RUN_NOW_STATUS && isRunNowTask(content);
        if (status !== 'Pending' && !queuedRunNow) {
            console.log(`[Single-task] "${targetTask}" status is "${status || 'unset'}", not Pending.`);
            return;
        }
        const project = targetTask.includes('/') ? targetTask.split('/', 1)[0] : 'General';
        tasks = [{ name: targetTask, path: taskPath, content, project }];
        console.log(`[Single-task] Processing only: ${targetTask}`);
    } else {
        tasks = getPendingTasks();
        if (tasks.length === 0) {
            console.log('No pending tasks found.');
            return;
        }
    }

    // v3 Step 3: Load SubagentRegistry for crash recovery
    const registryPath = path.join(MEMORY_DIR, 'subagent-registry.json');
    const subagentRegistry = new SubagentRegistry(registryPath);
    await subagentRegistry.load();

    // Chain materialization is a batch-mode concern: it expands Chain field
    // tasks into individual step tasks, then re-scans pending so the new steps
    // get included. Skip entirely in single-task mode -- the scheduler fires
    // explicitly named tasks, and the re-scan would re-apply the prompt/
    // Schedule filter that excludes them. If a future single-task caller does
    // need chain support, handle it then with full intent.
    if (!targetTask) {
        const TEMPLATES_DIR = path.join(CODE_ROOT, 'TASKS-EXAMPLES');
        for (const task of tasks) {
            const chainSteps = parseChain(task.content);
            if (!chainSteps || chainSteps.length === 0) continue;
            const chainId = parseTaskField(task.content, 'Chain ID') ||
                `chain-${task.name.replace('.md', '').replace(/[^a-zA-Z0-9-]/g, '-')}-${Date.now()}`;
            const project = task.project || 'General';
            console.log(`[Chain] Materializing chain "${chainId}" with ${chainSteps.length} steps: ${chainSteps.join(' -> ')}`);
            const result = materializeChain({
                chainId,
                steps: chainSteps,
                sourceTaskPath: task.path,
                tasksDir: TASKS_DIR,
                templatesDir: TEMPLATES_DIR,
                project,
                configDir: CONFIG_DIR,
            });
            if (result.errors.length > 0) {
                console.log(`[Chain] Errors: ${result.errors.join('; ')}`);
            }
            updateTaskStatus(task.path, 'Pending', 'Completed');
        }
        tasks = getPendingTasks();
    }

    // v3 Step 6: Build execution layers from task dependencies
    const layers = buildExecutionLayers(tasks);
    const concurrencyEnabled = getAdvancedSetting('max_concurrent_tasks_enabled', true);
    const maxConcurrent = concurrencyEnabled
      ? getAdvancedSetting('max_concurrent_tasks', 1)
      : Infinity;
    const taskQueue = new PriorityTaskQueue({ maxConcurrent });

    console.log(`\n[Execution] Building task layers: ${layers.length} layers, ${tasks.length} tasks total`);
    for (let i = 0; i < layers.length; i++) {
        console.log(`  Layer ${i + 1}: ${layers[i].map(t => t.name).join(', ')}`);
    }

    // Continuous stale lock detection: run every 3 minutes during execution
    const lockWatchdog = setInterval(() => {
        try {
            cleanupStaleLocks();
        } catch (e) {
            console.log(`[Lock Watchdog] Error: ${e.message}`);
        }
    }, 3 * 60 * 1000);

    // v3 Step 6: Execute tasks in parallel layers
    for (let i = 0; i < layers.length; i++) {
        console.log(`\n--- Execution Layer ${i + 1}/${layers.length} ---\n`);

        // Re-check budget before each layer
        if (guardrails.daily_cost_budget_enabled !== false) {
            const currentCost = getDailyCost();
            if (currentCost.total_usd >= guardrails.daily_cost_budget_usd) {
                console.log(`Daily cost budget reached: $${currentCost.total_usd.toFixed(2)}. Stopping.`);
                break;
            }
        }

        await processTasksLayerAsync(layers[i], taskQueue, guardrails, subagentRegistry);
    }

    // Stop lock watchdog
    clearInterval(lockWatchdog);

    // v3 Step 3: Persist subagent registry for next run
    await subagentRegistry.save();

    // Trigger post-run hooks
    await triggerHook('post-run', { MEMORY_DIR, CONFIG_DIR, TASKS_DIR });
}

/**
 * Release the process-wide resources `main()` started, so the supervisor EXITS.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 *
 * `main()` builds a `MemoryIndex` and its `memory-index-sync` pre-run hook calls
 * `sync()`, which embeds through `embedInWorker` -- and that spawns a
 * PROCESS-WIDE worker THREAD. A worker thread is a ref'd handle, so the event
 * loop never drains and the process never exits. Nothing here terminated it:
 * `terminateMemoryIndexWorker` had exactly one caller, in the dashboard.
 *
 * Measured 2026-09-11 on a throwaway data root: a `Type: automation` task exited
 * 0 after 1.5s on a root with an empty MEMORY/, and was STILL ALIVE at 90s with a
 * single `MEMORY/notes.md` in it. Every real data root has memory content, so
 * this fired on every supervisor run that touched the index.
 *
 * It is not a cosmetic leak. `scheduler.js` and `trigger-daemon.js` both hold
 * `isRunning` until the child's `close` event, so a task whose supervisor never
 * exits can never fire again -- silently, and for as long as the daemon lives.
 *
 * ---------------------------------------------------------------------------
 * WHY AT THE ENTRY POINT RATHER THAN INSIDE `main()`
 * ---------------------------------------------------------------------------
 *
 * `main()` has four early `return`s (budget exceeded, task not found, task not
 * Pending, and a Paused single-task) plus its normal end, and it can throw. A
 * `finally` here covers every one of them without re-indenting 160 lines, and it
 * puts the release where the process's lifetime is actually decided. `main` is
 * not exported and nothing imports this module, so this IS the only path in.
 *
 * The two releases are separate because they fail independently: the index owns
 * a graph-rebuild timer (also a ref'd handle) and the worker is process-wide and
 * may have been started by any `MemoryIndex` instance in this process.
 */
async function releaseProcessResources() {
    try {
        memoryIndex?.close();
    } catch (e) {
        console.log(`[Warning] memory index close failed: ${e.message}`);
    }
    try {
        await terminateMemoryIndexWorker();
    } catch (e) {
        console.log(`[Warning] embed worker terminate failed: ${e.message}`);
    }
}

// P1: import.meta.url guard -- only auto-invoke when run directly
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const taskArg = process.argv.find(a => a.startsWith('--task='));
    const targetTask = taskArg ? taskArg.split('=')[1] : null;
    main(targetTask).catch(console.error).finally(releaseProcessResources);
}
