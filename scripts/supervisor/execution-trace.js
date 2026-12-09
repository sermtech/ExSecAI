import fs from 'fs';
import path from 'path';
import { readJsonl, appendJsonl } from '../core/jsonl.js';

/**
 * Structured execution trace logger for task runs.
 * Writes JSONL events to {outputDir}/trace.jsonl for observability.
 *
 * Event types:
 *   session_start, session_end, turn_start, turn_end,
 *   tool_call, tool_result, subtask_spawn, evaluation_start,
 *   retry, error, checkpoint, chain_step
 */

/**
 * The trace event ENVELOPE, defined once. Both sinks below emit this exact
 * shape, and the client types it as `TraceEvent` -- so a file-backed task trace
 * and a socket-backed chat trace stay renderable by the same component.
 *
 * @param {{seq: number, startTime: number}} counter - mutated: seq increments
 * @param {string} type
 * @param {string} label - task filename, or the surface name for a live trace
 * @param {object} data
 */
function buildTraceEvent(counter, type, label, data) {
    return {
        seq: counter.seq++,
        type,
        task: label,
        ts: new Date().toISOString(),
        elapsedMs: Date.now() - counter.startTime,
        ...data,
    };
}

/**
 * Create a trace logger for a task run.
 * @param {string} taskName - Task filename
 * @param {string} outputDir - Output directory path
 * @returns {{ logEvent: Function, getTracePath: Function, flush: Function }}
 */
export function createTraceLogger(taskName, outputDir) {
    const tracePath = path.join(outputDir, 'trace.jsonl');
    const counter = { seq: 0, startTime: Date.now() };

    function logEvent(type, data = {}) {
        const event = buildTraceEvent(counter, type, taskName, data);
        try {
            appendJsonl(tracePath, event);
        } catch (err) {
            // Trace logging is non-critical; do not throw
            console.error(`[Trace] Failed to write event: ${err.message}`);
        }
    }

    function getTracePath() {
        return tracePath;
    }

    function flush() {
        // No buffering -- appendFileSync is immediate. Placeholder for future optimization.
    }

    return { logEvent, getTracePath, flush };
}

/**
 * A trace logger that EMITS instead of writing a file, for surfaces that have
 * no run directory to put a trace.jsonl in -- chat being the first.
 *
 * Same envelope as `createTraceLogger`, which is the point: `spawnSubagent`
 * cannot tell the two apart, and the client renders either one with the same
 * component. Emission is best-effort like the file sink -- a throwing
 * subscriber must never fail the subagent it is only watching.
 *
 * @param {string} label - the surface, e.g. 'chat'
 * @param {(event: object) => void} emit
 * @returns {{ logEvent: Function, flush: Function }}
 */
export function createEmittingTraceLogger(label, emit) {
    const counter = { seq: 0, startTime: Date.now() };

    function logEvent(type, data = {}) {
        try {
            emit(buildTraceEvent(counter, type, label, data));
        } catch (err) {
            console.error(`[Trace] Failed to emit event: ${err.message}`);
        }
    }

    return { logEvent, flush() { /* nothing buffered */ } };
}

/**
 * Read and parse a trace.jsonl file.
 * @param {string} tracePath - Path to trace.jsonl
 * @returns {Array<object>} Parsed trace events
 */
export function readTrace(tracePath) {
    return readJsonl(tracePath);
}
