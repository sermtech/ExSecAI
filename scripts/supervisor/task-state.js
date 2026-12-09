/**
 * SPIKE (2026-08-31): cross-run persistent state for scheduled tasks.
 *
 * A scheduled task runs in a fresh session every time and gets a NEW
 * date-stamped output dir, so nothing it learned on Monday reaches Tuesday.
 * This module adds two files at the TOP level of the task's `_output` folder,
 * beside (not inside) the date dirs:
 *
 *   STATE.md     the agent REWRITES it each run -- goal, done, next, lessons.
 *   runs.jsonl   the SUPERVISOR appends one line per run. Never agent-written.
 *
 * Two writers, not one, and that split is the whole point. Ralph measured on
 * 2026-07-11 that "real models FREQUENTLY OMIT the handoff", so a design that
 * depends on the agent doing housekeeping rots silently. runs.jsonl is the
 * floor that survives a lazy model; STATE.md is the richer channel on top.
 *
 * Neither file matches /^\d{4}-\d{2}-\d{2}$/, so the prompt Runs drawer
 * (core/prompt-catalog.js listPromptRuns) and every dated-subdir reader ignore
 * them. No migration, no layout change.
 */

import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../core/file-ops.js';

/** Injected STATE.md is capped. Over this we do NOT silently middle-drop the
 *  way bootstrap-context does -- a state doc loses its meaning when gutted, so
 *  we inject the head and say loudly that it was cut. */
export const STATE_INJECT_CAP = 6000;
/** How many past runs to show. One line each, so this is cheap. */
export const RUNS_TAIL = 10;

export const STATE_FILE = 'STATE.md';
export const RUNS_FILE = 'runs.jsonl';

/**
 * Append one run record. Called by the supervisor on BOTH the success and the
 * failure path -- a run that failed is exactly the thing the next run needs to
 * know about. Never throws: losing a history line must not fail a task.
 */
export function appendRunRecord(flatOutputDir, record) {
  try {
    fs.mkdirSync(flatOutputDir, { recursive: true });
    const line = JSON.stringify({
      at: record.at || new Date().toISOString(),
      status: record.status || 'Unknown',
      durationMs: record.durationMs ?? null,
      costUsd: record.costUsd ?? null,
      summary: (record.summary || '').slice(0, 300),
    });
    fs.appendFileSync(path.join(flatOutputDir, RUNS_FILE), line + '\n');
    return true;
  } catch {
    return false;
  }
}

/** Last N run records, oldest-first, as compact display lines. */
export function readRecentRuns(flatOutputDir, limit = RUNS_TAIL) {
  const p = path.join(flatOutputDir, RUNS_FILE);
  if (!fs.existsSync(p)) return [];
  let lines;
  try {
    lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
  return lines.slice(-limit).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

/**
 * Promote a STATE.md the agent wrote in THIS run's dated dir up to the stable
 * flat dir, so the next run reads it.
 *
 * Measured 2026-08-31 with Ornith-1.5-9B: told to write STATE.md to the flat
 * dir, the model wrote a perfectly-formed one into the RUN dir instead, because
 * the base prompt (supervisor.js processTask) already says "All files generated
 * ... MUST be placed in the output directory: <dated dir>". Two directories in
 * one prompt is a conflict the model resolves against us, so we stopped asking:
 * the agent writes STATE.md wherever it was already told to put files, and the
 * supervisor moves it. No prompt fighting, nothing for the model to get wrong.
 *
 * @param {string} runOutputDir   this run's dated dir
 * @param {string} flatOutputDir  the stable cross-run dir
 * @returns {boolean} true when a state file was promoted
 */
export function promoteRunState(runOutputDir, flatOutputDir) {
  if (!runOutputDir || runOutputDir === flatOutputDir) return false;
  const src = path.join(runOutputDir, STATE_FILE);
  try {
    if (!fs.existsSync(src)) return false;
    const body = fs.readFileSync(src, 'utf8');
    if (!body.trim()) return false;
    fs.mkdirSync(flatOutputDir, { recursive: true });
    atomicWrite(path.join(flatOutputDir, STATE_FILE), body);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the prompt block for a scheduled task's persistent state.
 * Always returns a non-empty block for a scheduled task: on the FIRST run there
 * is no state yet, and the instruction to create it is the whole point.
 *
 * @param {string} flatOutputDir  stable cross-run dir (source of prior state)
 * @param {{cap?: number, runOutputDir?: string}} [options]
 *        runOutputDir is where the agent is told to WRITE -- it must match the
 *        directory the base prompt names, or the two instructions conflict.
 */
export function loadTaskState(flatOutputDir, options = {}) {
  const cap = options.cap || STATE_INJECT_CAP;
  const writeDir = options.runOutputDir || flatOutputDir;
  const statePath = path.join(flatOutputDir, STATE_FILE);

  let stateSection;
  if (!fs.existsSync(statePath)) {
    stateSection = '(no STATE.md yet -- this is the first run of this task)';
  } else {
    let raw = '';
    try {
      raw = fs.readFileSync(statePath, 'utf8');
    } catch {
      raw = '';
    }
    if (!raw.trim()) {
      stateSection = '(STATE.md exists but is empty)';
    } else if (raw.length <= cap) {
      stateSection = raw;
    } else {
      stateSection = raw.slice(0, cap)
        + `\n\n[STATE.md TRUNCATED: ${raw.length} chars exceeds the ${cap} char budget.`
        + ' Rewrite it shorter this run -- keep decisions and next steps, drop narration.]';
    }
  }

  const runs = readRecentRuns(flatOutputDir);
  const runsSection = runs.length === 0
    ? '(no recorded runs yet)'
    : runs.map(r => {
        const when = String(r.at).slice(0, 16).replace('T', ' ');
        const cost = r.costUsd != null ? ` $${Number(r.costUsd).toFixed(4)}` : '';
        const summary = r.summary ? ` -- ${r.summary}` : '';
        return `- ${when} ${r.status}${cost}${summary}`;
      }).join('\n');

  return `## Persistent Task State

This task runs on a schedule, over and over. Everything below is what YOUR
previous runs left behind for you. Read it before doing anything else.

### STATE.md
${stateSection}

### Recent runs (recorded by the system, not by you)
${runsSection}

### Required housekeeping
BEFORE you finish, write a file named STATE.md in your output directory
(${writeDir}). The system carries it forward to your next run automatically.
Write the WHOLE file fresh each run -- it replaces the version above, so carry
forward anything still true. Keep it under 150 lines, with these sections:
## Goal
## Done so far
## Next step
## Lessons

`;
}
