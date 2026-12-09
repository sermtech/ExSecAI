/**
 * report-run.js -- tell the dashboard that a background run finished (2026-10-25).
 *
 * supervisor.js#processTask calls this once per run, for EVERY run kind (prose task,
 * prompt, automation, the empty-heartbeat skip, a crash), because every path ends
 * by writing `result.json` and processTask reads it back here.
 *
 * The record goes to the dashboard BY FILE: it is written to the run outbox
 * (core/run-outbox.js, `TASKS/.run-outbox/<id>.json`) and then the dashboard's bell is rung
 * (POST /api/fleet/task-finished, no body). The dashboard delivers from the folder -- the
 * Chief note (lib/fleet-updates.js#taskFinished) and an agent's `ASK:` -- when it hears the
 * bell and when it starts. So a dashboard that is down or slow makes a report late, not
 * lost, and one loud log line says where it waits. The run goes on either way: the result
 * itself is already on disk in `outputDir`.
 */
import fs from 'fs';
import path from 'path';
import { saveRunReport } from '../core/run-outbox.js';
import { withLocalAuth } from '../core/local-token.js';

/**
 * The one record shape, from whichever result shape the run wrote: the prose path
 * fills `summary` and `cost`, automations set `failureReason`, the crash path only
 * `error.message`.
 */
export function runRecord(task, taskResult, outputDir) {
    const finishedAt = Date.parse(taskResult.completedAt);
    if (!Number.isFinite(finishedAt)) throw new Error(`[${task.name}] result has no valid completedAt (${JSON.stringify(taskResult.completedAt)}); the run cannot be named`);
    return {
        // Names this ONE run (the task and when it finished), as a plain file name: the
        // outbox file is `<id>.json`. Time first, so the outbox sorts oldest first.
        id: `${finishedAt}-${task.name.replace(/[^A-Za-z0-9._-]+/g, '_')}`,
        name: task.name,
        status: taskResult.status,
        summary: Array.isArray(taskResult.summary) ? taskResult.summary : [],
        failureReason: taskResult.failureReason ?? taskResult.error?.message ?? null,
        costUsd: taskResult.cost?.usd ?? 0,
        outputDir,
        // An agent wake-up: the name the Chief chat prints before the suggestion.
        ...(taskResult.metadata?.agentWake ? { agentName: taskResult.metadata.agentWake.name } : {}),
        // ... and the question it must put to the owner in its own chat (core/agent-wake.js#askOf).
        ...(taskResult.metadata?.agentWake?.ask ? { agentAsk: { slug: taskResult.metadata.agentWake.slug, question: taskResult.metadata.agentWake.ask } } : {}),
    };
}

/**
 * This run's `result.json`, or null when the run wrote none. A result older than
 * `startedAt` belongs to an earlier run (an unscheduled task reuses one folder), so
 * it is not this run's and is not reported again.
 */
export function readFreshResult(outputDir, startedAt) {
    const file = path.join(outputDir, 'result.json');
    if (!fs.existsSync(file)) return null;
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Date.parse(result.completedAt) >= startedAt ? result : null;
}

/** The dashboard answers the bell at once; past this it is abandoned so a hung server cannot hold the supervisor. */
const BELL_TIMEOUT_MS = 10_000;

/**
 * Write the record to the outbox, then ring the dashboard's bell (a POST with no body: the
 * record travels by file only). A failure is one loud log line, never a throw (a missing
 * `outboxDir` is a caller bug and does throw).
 */
export async function reportRun(record, {
    fetchImpl = globalThis.fetch,
    baseUrl = `http://127.0.0.1:${process.env.PORT || 3001}`,
    log = console.error,
    outboxDir,
    dataRoot,
} = {}) {
    if (typeof outboxDir !== 'string' || !outboxDir) throw new TypeError('reportRun requires { outboxDir } (core/run-outbox.js#runOutboxDir)');
    let file;
    try {
        file = await saveRunReport(outboxDir, record);
    } catch (err) {
        log(`[${record.name}] Run NOT reported to chat: its report could not be written to ${outboxDir}: ${err.message}`);
        return;
    }
    const url = `${baseUrl}/api/fleet/task-finished`;
    const late = (why) => log(`[${record.name}] dashboard not reached (${url}): ${why}; the report waits in ${file} and reaches the chat when the dashboard next starts or hears of another run`);
    let res;
    try {
        res = await withLocalAuth(fetchImpl, { dataRoot })(url, { method: 'POST', signal: AbortSignal.timeout(BELL_TIMEOUT_MS) });
    } catch (err) {
        late(err.cause ? `${err.message}: ${err.cause.message}` : err.message);
        return;
    }
    if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        late(`${res.status} ${body.error || 'unknown error'}`);
    }
}
