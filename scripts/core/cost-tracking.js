import fs from 'fs';
import path from 'path';
import { atomicWrite, readAdvancedSettings } from './file-ops.js';
import { appendJsonl } from './jsonl.js';

// Per-million-token pricing for common Claude models
const MODEL_PRICING = {
    'claude-sonnet-4-20250514':    { input: 3.0,  output: 15.0 },
    'claude-haiku-4-20250414':     { input: 0.80, output: 4.0  },
    'claude-opus-4-20250514':      { input: 15.0, output: 75.0 },
    // Shorthand aliases
    'sonnet':                      { input: 3.0,  output: 15.0 },
    'haiku':                       { input: 0.80, output: 4.0  },
    'opus':                        { input: 15.0, output: 75.0 },
    // Non-Claude models (approximate with Sonnet pricing)
    'zai-org/glm-4.7-original:thinking': { input: 3.0, output: 15.0 },
    'openai/gpt-oss-120b':               { input: 3.0, output: 15.0 },
};
const DEFAULT_PRICING = { input: 3.0, output: 15.0 };

/**
 * Estimate cost from token counts and model ID.
 * Falls back to Sonnet pricing if model is unknown.
 * @param {{ input?: number, output?: number }} tokens
 * @param {string} [modelId]
 * @returns {number} estimated cost in USD
 */
export function estimateCost(tokens, modelId) {
    if (!tokens) return 0;
    const pricing = (modelId && MODEL_PRICING[modelId]) || DEFAULT_PRICING;
    const inputCost  = ((tokens.input || 0) / 1_000_000) * pricing.input;
    const outputCost = ((tokens.output || 0) / 1_000_000) * pricing.output;
    return inputCost + outputCost;
}

/**
 * Fail fast on a missing memoryDir. Every ledger path derives from it, and an
 * unbound caller used to surface as a bare `path.join(undefined)` TypeError far
 * from the cause.
 * @param {string} memoryDir
 */
function requireMemoryDir(memoryDir) {
    if (typeof memoryDir !== 'string' || memoryDir.length === 0) {
        throw new Error('cost-tracking: memoryDir is required');
    }
    return memoryDir;
}

/**
 * Read daily cost tracker (auto-resets on date change).
 * @param {string} memoryDir
 */
export function getDailyCost(memoryDir) {
    const costPath = dailyCostPath(memoryDir);
    const today = new Date().toISOString().slice(0, 10);
    try {
        const data = JSON.parse(fs.readFileSync(costPath, 'utf8'));
        if (data.date !== today) return { date: today, total_usd: 0, session_count: 0 };
        return data;
    } catch (e) {
        console.log(`[Warning] Failed to load daily_cost.json: ${e.message}. Resetting.`);
        return { date: today, total_usd: 0, session_count: 0 };
    }
}

function dailyCostPath(memoryDir) {
    return path.join(requireMemoryDir(memoryDir), 'daily_cost.json');
}

// Cost tracking file-level locking (multi-process safety)
let costFileLock = Promise.resolve();

/**
 * Atomically update daily cost tracker.
 * @param {number} costUsd
 * @param {string} memoryDir
 */
export async function updateDailyCost(costUsd, memoryDir) {
    requireMemoryDir(memoryDir);
    return new Promise((resolve, reject) => {
        costFileLock = costFileLock
            .then(() => {
                try {
                    const data = getDailyCost(memoryDir);
                    data.total_usd += costUsd;
                    data.session_count++;
                    atomicWrite(dailyCostPath(memoryDir), JSON.stringify(data));
                    resolve();
                } catch (err) {
                    reject(err);
                }
            })
            .catch(reject);
    });
}

/**
 * Append a JSON event entry to events.jsonl.
 * Single I/O point for all event logging (statsLog + auditLog).
 * Synchronous -- safe against interleaving because Node.js is single-threaded
 * and each appendFileSync call writes a complete JSON line atomically.
 * @param {string} memoryDir
 * @param {object} entry
 */
function appendEvent(memoryDir, entry) {
    appendJsonl(ledgerPath(memoryDir), entry);
}

/**
 * The event ledger's path: the ONE definition, shared by this writer and the
 * dashboard's reader (`ledger-projection.js`).
 * @param {string} memoryDir
 */
export function ledgerPath(memoryDir) {
    return path.join(requireMemoryDir(memoryDir), 'events.jsonl');
}

export function statsLog(stats, taskName, memoryDir, status) {
    const entry = { type: 'stats', task: taskName, completed: new Date().toISOString(), ...stats };
    if (status) entry.status = status;
    appendEvent(memoryDir, entry);
}

/**
 * Load advanced settings config (merged guardrails + advanced settings).
 * @param {string} configDir
 */
export function loadGuardrails(configDir) {
    return readAdvancedSettings(path.resolve(configDir, '..'));
}

/**
 * Append audit entry to events.jsonl.
 * @param {string} toolName
 * @param {*} args
 * @param {string} taskName
 * @param {boolean} isSubagent
 * @param {string} memoryDir
 */
export function auditLog(toolName, args, taskName, isSubagent, memoryDir) {
    const entry = { type: 'audit', action: toolName, input: args, task: taskName, ts: new Date().toISOString() };
    if (isSubagent) entry.subagent = true;
    appendEvent(memoryDir, entry);
}

/**
 * Bank one CHAT TURN's spend: a `stats` row in events.jsonl labelled
 * `chat:<workspaceId>/<chatId>` (carrying workspaceId, chatId and harness as
 * fields), plus the daily total the budget gate reads. The one banking site for
 * both chat surfaces -- workspace agent chats (workspace-agent-manager.js) and
 * the main chat's lanes (agent-chat.js, workspaceId 'general'). Async so a
 * synchronous ledger failure arrives as a rejection the caller reports.
 * @param {{memoryDir:string, workspaceId:string, chatId:string|null, harness:string, cost:number}} turn
 */
export async function bankChatTurnCost({ memoryDir, workspaceId, chatId, harness, cost }) {
    if (typeof cost !== 'number' || !(cost > 0)) throw new Error(`bankChatTurnCost needs a positive cost, got: ${cost}`);
    fs.mkdirSync(memoryDir, { recursive: true });
    statsLog({ cost, workspaceId, chatId, harness }, `chat:${workspaceId}/${chatId}`, memoryDir);
    await updateDailyCost(cost, memoryDir);
}

/**
 * Per-chat totals of every `bankChatTurnCost` row among `events`, keyed the
 * same way the ledger is (`chat:<workspaceId>/<chatId>`) -- so a caller looks a
 * chat up with the identical key it already builds for the activity topic.
 * OMITS a chat with no banked rows (never 0 -- a known zero cost is a real
 * banked row, an absent one is unknown). Pure: the dashboard reads the ledger
 * once through `ledger-projection.js#chatCostTotals`, which folds this over its
 * stats rows. (Until 2026-10-07 this function re-read the whole 49 MB ledger
 * itself on every banked turn -- one main-thread stall of 15.6 s.)
 * @param {Iterable<any>} events
 * @returns {Map<string, number>}
 */
export function chatCostTotalsFrom(events) {
    const totals = new Map();
    for (const entry of events) {
        if (entry.type !== 'stats' || typeof entry.task !== 'string' || !entry.task.startsWith('chat:')) continue;
        if (typeof entry.cost !== 'number') continue;
        totals.set(entry.task, (totals.get(entry.task) || 0) + entry.cost);
    }
    return totals;
}

/**
 * Per-turn spend from a Pi SDK session, whose `getSessionStats().cost` is
 * CUMULATIVE over the session. `attach(session)` takes the baseline -- a
 * resumed session already carries the cost of turns banked before -- and
 * `delta()` returns what accrued since the last call (never negative). A
 * provider whose adapter reports no cost yields 0: nothing is estimated,
 * because an invented figure in the owner's ledger is worse than a visible gap.
 * (supervisor/automation-llm.js#turnCost keeps its own copy of this delta.)
 */
export function createSessionCostWatermark() {
    let tracked = null;
    let banked = 0;
    const costOf = (session) => {
        const cost = session.getSessionStats().cost;
        if (typeof cost !== 'number') throw new Error(`Pi session stats carry no numeric cost: ${cost}`);
        return cost;
    };
    return {
        attach(session) {
            if (session === tracked) return;
            tracked = session;
            banked = costOf(session);
        },
        delta() {
            if (!tracked) return 0;
            const total = costOf(tracked);
            const d = total - banked;
            banked = total;
            return d > 0 ? d : 0;
        },
    };
}
