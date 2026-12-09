/**
 * Gate evaluator -- pure spawn-based gate evaluation for the workflow engine.
 *
 * Extracted from workflow-orchestrator.js. All orchestrator-local state
 * dependencies are imported from their canonical modules.
 */

import fs from 'fs';
import path from 'path';
import { transition, BRANCH_TRANSITIONS } from './workflow-fsm.js';
import { now, appendLog, saveState, recordEvent, BRANCH_MODES } from './workflow-utils.js';
import { safeSpawn } from '../core/spawn-utils.js';
import { readAdvancedSettings } from '../core/file-ops.js';

/**
 * Which model JUDGES the work -- the workflow's own, else the data root's
 * `default_model`.
 *
 * ONE DEFINITION SITE, and it lives here rather than in either engine because
 * both need it and `gate-evaluator.js` survives the stage 6 delete. It was
 * inline in `workflow-orchestrator.js#executePhase` and the graph runner simply
 * did not have it, passing `workflow.model || undefined`; `buildPiArgs` then
 * omitted `--model` and the judge ran on whatever pi defaults to. Measured over
 * the owner's live corpus: SIX of seven workflows set no top-level model and
 * carry nineteen gates between them, so every one of those verdicts would have
 * come from a different model after the delete, silently.
 *
 * This is the GATE's model only. A BRANCH's model is a different resolution
 * (`opts.model || branch.model`, with no settings fallback) and folding the two
 * would give a branch a judge's default.
 *
 * @param {{model?: string}|null|undefined} workflow
 * @param {string|null|undefined} projectRoot - the DATA root; no settings without it
 * @returns {string|null}
 */
export function resolveGateModel(workflow, projectRoot) {
  const declared = workflow?.model || null;
  if (declared) return declared;
  if (!projectRoot) return null;
  return readAdvancedSettings(projectRoot).default_model || null;
}

// ---------------------------------------------------------------------------
// JSON extraction
// ---------------------------------------------------------------------------

/**
 * Extract the first complete JSON object from a string using brace-balanced parsing.
 * More robust than a greedy regex when the LLM emits extra text around the JSON.
 * @param {string} output
 * @returns {object|null}
 */
export function extractJson(output) {
  const start = output.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < output.length; i++) {
    if (output[i] === '{') depth++;
    else if (output[i] === '}') {
      depth--;
      if (depth === 0) {
        try {
          let raw = output.slice(start, i + 1);
          // Sanitize: escape literal newlines/tabs inside JSON string values
          // (LLMs sometimes emit these within quoted strings)
          raw = raw.replace(/"([^"\\]|\\.)*"/g, m =>
            m.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
          );
          return JSON.parse(raw);
        }
        catch { return null; }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pi args builder
// ---------------------------------------------------------------------------

/**
 * Build pi CLI args for a prompt-file invocation.
 *
 * `sessionDir` is how the gate learns what its judge COST. The pi CLI persists a
 * session JSONL and `--session-dir` chooses where
 * (`node_modules/@mariozechner/pi-coding-agent/dist/cli/args.js:62` ->
 * `main.js:362` -> `SessionManager.create`); pointing it at a directory the gate
 * owns and then deletes means the sum is this call's spend and nothing else's.
 * Without it the file lands in the shared `~/.pi/agent/sessions/<cwd>/` pool,
 * where a concurrent session would be indistinguishable from this one.
 *
 * @param {string} promptFile - path to the prompt file
 * @param {string|undefined} model - optional model override
 * @param {string|undefined} sessionDir - where the CLI must persist its session
 * @returns {string[]}
 */
export function buildPiArgs(promptFile, model, sessionDir) {
  const args = ['-p', `@${promptFile}`];
  if (model) args.push('--model', model);
  if (sessionDir) args.push('--session-dir', sessionDir);
  return args;
}

// ---------------------------------------------------------------------------
// What the judge cost
// ---------------------------------------------------------------------------

/**
 * Sum the PROVIDER'S OWN cost for every assistant turn in a pi session dir.
 *
 * Every assistant message the CLI persists carries
 * `message.usage.cost.{input,output,cacheRead,cacheWrite,total}` -- the number
 * the provider reported, not an estimate from a price table this repo would have
 * to keep current. `core/cost-tracking.js#estimateCost` exists for callers that
 * have only token counts; a gate has better evidence than that and should use it.
 *
 * A ZERO AND AN UNKNOWN ARE DIFFERENT FACTS, and this is the only place that can
 * still tell them apart. A free provider legitimately reports `total: 0` (the
 * real session file this was measured against does exactly that), while a
 * missing or unparseable session means nobody knows what was spent. Both bank
 * $0, because inventing a number is worse -- but `error` says which one it was,
 * and `evaluateGate` puts that in the log so the distinction survives.
 *
 * NEVER THROWS. A cost read that fails must not turn a passing gate into a
 * failing one: the judge did its job and only the accounting missed.
 *
 * @param {string} sessionDir
 * @returns {{cost: number, messages: number, error: string|null}}
 */
export function readSessionCost(sessionDir) {
  let files;
  try {
    files = fs.readdirSync(sessionDir).filter((f) => f.endsWith('.jsonl'));
  } catch (err) {
    return { cost: 0, messages: 0, error: `session directory unreadable: ${err.message}` };
  }
  if (files.length === 0) {
    return { cost: 0, messages: 0, error: 'no session file was written' };
  }

  let cost = 0;
  let messages = 0;
  const problems = [];

  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(sessionDir, file), 'utf8');
    } catch (err) {
      problems.push(`${file}: ${err.message}`);
      continue;
    }
    let bad = 0;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        bad++;
        continue;
      }
      const message = entry?.message;
      if (entry?.type !== 'message' || message?.role !== 'assistant') continue;
      const total = message?.usage?.cost?.total;
      if (typeof total === 'number' && Number.isFinite(total)) {
        cost += total;
        messages++;
      } else {
        problems.push(`${file}: an assistant turn reported no cost`);
      }
    }
    if (bad > 0) problems.push(`${file}: ${bad} unparseable line(s)`);
  }

  if (messages === 0 && problems.length === 0) {
    problems.push('the session file holds no assistant turn');
  }
  return { cost, messages, error: problems.length > 0 ? problems.slice(0, 3).join('; ') : null };
}

// ---------------------------------------------------------------------------
// Mechanical verifier (exit code)
// ---------------------------------------------------------------------------

const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Run a gate's verification command and report its exit code.
 *
 * This is the strongest termination signal available (layer (a) in
 * .references/workflows/04-loops-and-termination.md): a real exit code rather
 * than a judgement laundered through a language model. The LLM gate can only
 * see a 30-line progress.md tail and a filename listing -- it never opens the
 * deliverable -- so anything mechanically checkable belongs here instead.
 *
 * The command is split on WHITESPACE and run with no shell, matching
 * goal-loop.ts's `runPreflight` and ralph's GenericAdapter. There is therefore
 * no quoting: use a script file, not inline `node -e "..."`. A second parsing
 * convention would be exactly the two-copies drift this repo keeps paying for.
 *
 * A command that cannot be spawned reports a nonzero code -- an unrunnable
 * verifier must never read as success.
 *
 * @param {string} command
 * @param {string} cwd - the workflow dir (a phase may span several branches)
 * @param {string} logPath
 * @param {object} opts - { projectRoot }
 * @returns {Promise<{exitCode: number, outputTail: string}>}
 */
export function runVerifyCommand(command, cwd, logPath, opts = {}) {
  const parts = String(command).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return Promise.resolve({ exitCode: 1, outputTail: 'empty verification command' });
  }

  appendLog(logPath, `Running gate verification: ${command}`);

  return new Promise((resolve) => {
    let child;
    try {
      child = safeSpawn(parts[0], parts.slice(1), {
        cwd,
        projectRoot: opts.projectRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ exitCode: 1, outputTail: `could not spawn verifier: ${err.message}` });
      return;
    }

    let output = '';
    child.stdout?.on('data', (c) => { output += c.toString(); });
    child.stderr?.on('data', (c) => { output += c.toString(); });

    // A failed spawn emits BOTH 'error' and 'close', so without this guard the
    // second handler logs and resolves after the first already settled -- which
    // writes to the log after the caller has moved on.
    let settled = false;
    const settle = (result, logLine) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      appendLog(logPath, logLine);
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      appendLog(logPath, `Gate verification timed out after ${VERIFY_TIMEOUT_MS / 60000} minutes -- killing`);
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 10000);
    }, VERIFY_TIMEOUT_MS);

    child.on('close', (code) => {
      const exitCode = code === null ? 1 : code;
      settle(
        { exitCode, outputTail: output.trim().slice(-1500) },
        `Gate verification exited ${exitCode}`,
      );
    });

    child.on('error', (err) => {
      settle(
        { exitCode: 1, outputTail: `could not spawn verifier: ${err.message}` },
        `Gate verification could not run: ${err.message}`,
      );
    });
  });
}

// ---------------------------------------------------------------------------
// Gate evaluation
// ---------------------------------------------------------------------------

const GATE_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Evaluate a gate by spawning a Claude CLI agent with the evaluator persona.
 * @param {string} dir - workflow directory
 * @param {object} phase - phase definition
 * @param {object} phaseState - mutable phase state
 * @param {object} opts - { model, projectRoot, entry, _spawn }
 * @returns {Promise<{verdict: string, error?: 'parse'|'timeout'|'spawn', reasoning: string, criteriaResults: Array, feedback: string, cost: number}>}
 *   `error` is set ONLY when the evaluator could not be run or read. It means
 *   "no verdict was obtained", which is different from verdict:'fail' ("the work
 *   did not meet the criteria"). `verdict` stays 'fail' for back-compat, so any
 *   caller that ignores `error` behaves exactly as before.
 *
 *   `cost` is USD, ALWAYS PRESENT and always a number, on every path including a
 *   spawn failure. An absent-sometimes field would leave the caller's type check
 *   as the only thing between a crashed evaluator and NaN in the ledger.
 */
export async function evaluateGate(dir, phase, phaseState, opts = {}) {
  const logPath = path.join(dir, 'workflow.log');
  const gate = phase.gate;
  if (!gate) return { verdict: 'pass', reasoning: 'No gate defined', criteriaResults: [], feedback: '', cost: 0 };

  phaseState.gate.status = 'evaluating';
  appendLog(logPath, `Evaluating gate ${gate.id} for phase ${phase.id}`);

  // Build evaluation prompt
  const criteriaList = (gate.criteria || []).map((c, i) => `${i + 1}. ${c}`).join('\n');

  let branchSummaries = '';
  for (const branch of phase.branches) {
    const bs = phaseState.branches[branch.id];
    const branchDir = path.resolve(dir, 'branches', branch.id);
    const progressPath = path.join(branchDir, 'progress.md');
    const progressTail = fs.existsSync(progressPath)
      ? fs.readFileSync(progressPath, 'utf8').split('\n').slice(-30).join('\n')
      : '(no progress file)';

    let outputFiles = '(none)';
    const outputDir = branchDir;
    if (fs.existsSync(outputDir)) {
      const files = fs.readdirSync(outputDir).filter(f => !f.startsWith('.'));
      outputFiles = files.join(', ') || '(empty)';
    }

    branchSummaries += '\n### Branch: ' + branch.name + ' (' + branch.id + ')\n';
    branchSummaries += 'Status: ' + bs.status + '\n';
    branchSummaries += 'Files: ' + outputFiles + '\n';
    branchSummaries += 'Progress (last 30 lines):\n```\n' + progressTail + '\n```\n';
  }

  // Load evaluator persona
  let evaluatorPersona = 'You are a strict quality gate evaluator.';
  if (gate.evaluator) {
    const personaPath = path.resolve(dir, gate.evaluator);
    if (fs.existsSync(personaPath)) {
      evaluatorPersona = fs.readFileSync(personaPath, 'utf8');
    }
  }

  const prompt = evaluatorPersona
    + '\n\n## Gate Evaluation for Phase: ' + phase.name
    + '\n\n### Criteria\n' + criteriaList
    + '\n\n### Branch Results\n' + branchSummaries
    + '\n\n### Instructions\n'
    + 'Evaluate whether ALL criteria are met based on the branch results above.\n'
    + 'Output EXACTLY this JSON (no markdown fences, no extra text):\n'
    + '{\n'
    + '  "verdict": "pass" or "fail",\n'
    + '  "reasoning": "Brief explanation",\n'
    + '  "criteriaResults": [\n'
    + '    { "criterion": "...", "met": true or false, "evidence": "..." }\n'
    + '  ],\n'
    + '  "feedback": "Actionable feedback for failed criteria (empty string if all pass)"\n'
    + '}';

  // Write prompt to temp file -- avoids Windows command-line length limits
  const promptFile = path.join(dir, `.gate-prompt-${gate.id}.tmp`);
  fs.writeFileSync(promptFile, prompt, 'utf8');

  // A PRIVATE SESSION DIR PER CALL, and a fresh one every attempt. A gate that
  // retries runs the judge again, and a reused directory would make attempt 2
  // re-count attempt 1's turns; `mkdtemp` is what guarantees the dir is empty
  // and unshared without a naming scheme that has to be right. It sits beside
  // the `.gate-prompt-*.tmp` file, in the workflow dir, and is cleaned up with it.
  const sessionDir = fs.mkdtempSync(path.join(dir, `.gate-session-${gate.id}-`));

  // Spawn Pi agent in non-interactive mode with @file prompt
  return new Promise((resolve) => {
    /**
     * Read the spend, clear the scratch, answer.
     *
     * The order matters: the cost lives INSIDE `sessionDir`, so it must be read
     * before the directory goes. Every exit path goes through here, which is
     * why `cost` is never undefined.
     */
    let settled = false;
    const settle = (result) => {
      // A failed spawn emits BOTH 'error' and 'close', and the second arrival
      // would otherwise read the (now deleted) session dir again and log a
      // second, contradictory cost line for one judge call.
      if (settled) return;
      settled = true;
      let cost = 0;
      try {
        const read = readSessionCost(sessionDir);
        cost = read.cost;
        if (read.error) {
          // THE DELIBERATE FALLBACK, AND THE ONLY ONE HERE. Banking $0 is the
          // safe direction, but a silent $0 would be indistinguishable from a
          // free local model -- so the log says which this was.
          appendLog(logPath, `Gate ${gate.id} cost could not be read (banking $0): ${read.error}`);
        } else {
          appendLog(logPath, `Gate ${gate.id} cost: $${cost.toFixed(6)} over ${read.messages} assistant turn(s)`);
        }
      } catch (err) {
        appendLog(logPath, `Gate ${gate.id} cost could not be read (banking $0): ${err.message}`);
      }
      try { fs.unlinkSync(promptFile); } catch { /* ignore */ }
      try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve({ ...result, cost });
    };

    const child = safeSpawn('pi', buildPiArgs(promptFile, opts.model, sessionDir), {
      cwd: dir,
      projectRoot: opts.projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      // The unit-test seam `safeSpawn` already carries. Production callers do
      // not set it; it is what keeps a real model call out of the suite.
      ...(opts._spawn ? { _spawn: opts._spawn } : {}),
    });

    // Store child ref so stop command can kill it
    if (opts.entry) opts.entry.gateChild = child;

    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });

    // M1: gate evaluator timeout
    const timeoutId = setTimeout(() => {
      appendLog(logPath, `Gate ${gate.id} evaluator timed out after ${GATE_TIMEOUT_MS / 60000} minutes -- killing`);
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 10000);
    }, GATE_TIMEOUT_MS);

    child.on('close', () => {
      clearTimeout(timeoutId);
      if (opts.entry) opts.entry.gateChild = null;

      // Log raw output for diagnostics (first 500 chars)
      appendLog(logPath, `Gate ${gate.id} raw output (${output.length} chars): ${output.slice(0, 500)}`);

      // No output means the evaluator never ran to completion. That is an
      // INFRASTRUCTURE failure, not a content verdict -- `error` marks it so
      // executePhase retries the evaluator instead of spending a gate retry
      // and a full (vacuous) branch re-run on it.
      if (!output.trim()) {
        appendLog(logPath, `Gate ${gate.id} evaluator produced no output (timed out or crashed)`);
        settle({ verdict: 'fail', error: 'timeout', reasoning: 'Evaluator timed out or produced no output', criteriaResults: [], feedback: '' });
        return;
      }

      // Strip known pi CLI noise lines (e.g. NanoGPT extension banner) before parsing
      const cleaned = output.split('\n')
        .filter(line => !line.startsWith('[nanogpt-fixed]'))
        .join('\n');

      // Try to parse JSON from the output using brace-balanced extraction
      const result = extractJson(cleaned.trim() || output);
      if (result && result.verdict) {
        appendLog(logPath, `Gate ${gate.id} verdict: ${result.verdict}`);
        settle(result);
      } else {
        // Unparseable output is an infrastructure failure too -- this exact case
        // (a pi extension banner ahead of the JSON) burned all four gate
        // attempts of the only workflow on disk that ever failed a gate, and
        // was recorded as gate_exhausted, a content verdict never obtained.
        appendLog(logPath, `Gate ${gate.id} failed to parse evaluator output`);
        settle({
          verdict: 'fail',
          error: 'parse',
          reasoning: `Failed to parse evaluator output: ${output.slice(0, 200)}`,
          criteriaResults: [],
          feedback: output,
        });
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeoutId);
      if (opts.entry) opts.entry.gateChild = null;
      appendLog(logPath, `Gate ${gate.id} spawn error: ${err.message}`);
      settle({ verdict: 'fail', error: 'spawn', reasoning: `Evaluator spawn error: ${err.message}`, criteriaResults: [], feedback: '' });
    });
  });
}

// ---------------------------------------------------------------------------
// Gate failure handling
// ---------------------------------------------------------------------------

/** Collapse text to a single safe line for use inside a markdown checkbox. */
function oneLine(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[-*]\s*\[[ xX]\]\s*/, '')  // criterion already written as a checkbox
    .trim();
}

/**
 * Blockquote a free-text block so a heading inside model output cannot forge a
 * story boundary in the PRD (both PRD parsers split on a line starting '### ').
 */
function quoteBlock(text) {
  const body = String(text ?? '').trim();
  if (!body) return [];
  return body.split(/\r?\n/).map(l => `> ${l}`);
}

/**
 * Append an unchecked remediation story to a branch's PRD.
 *
 * This is the whole point of the gate-retry repair. Resetting a branch to
 * pending restarts ralph, but ralph exits immediately ("All stories already
 * complete! Nothing to do.", ralph.ts) when every checkbox is ticked -- so
 * before this existed a gate retry re-scored identical bytes and burned every
 * attempt. An unchecked story is the only channel that makes the retry do work:
 * ralph's own parser picks it up and findNextStory schedules it.
 *
 * Deliberately NOT resetLoop(): that unticks every box, blanks progress.md and
 * git-hard-resets the branch dir, destroying the deliverable the gate judges.
 *
 * @returns {string|null} the story id written, or null if there was no PRD
 */
export function appendGateStory(branchDir, prdFileName, gate, gateResult, attemptNum, logPath) {
  const prdPath = path.join(branchDir, prdFileName);
  if (!fs.existsSync(prdPath)) {
    appendLog(logPath, `[WARN] Cannot schedule gate remediation: ${prdPath} does not exist`);
    return null;
  }

  const existing = fs.readFileSync(prdPath, 'utf8');
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const storyId = `US-GATE-${attemptNum}`;

  const failed = (gateResult.criteriaResults || [])
    .filter(c => !c.met)
    .map(c => oneLine(c.criterion))
    .filter(Boolean);

  // ralph.ts refuses a PRD whose story has no checkboxes ("can never be
  // detected as complete"), so an empty/absent criteriaResults MUST still
  // produce one actionable box.
  const boxes = failed.length > 0 ? failed : ['Address the gate feedback below'];

  const block = [
    '',
    `### ${storyId}: Address gate feedback (attempt ${attemptNum}) [Priority: 1]`,
    ...boxes.map(c => `- [ ] ${c}`),
    '',
    `Gate \`${gate.id}\` returned verdict \`${gateResult.verdict}\` on attempt ${attemptNum}.`,
    '',
    'Gate reasoning:',
    ...quoteBlock(gateResult.reasoning),
    '',
    'Feedback:',
    ...quoteBlock(gateResult.feedback || '(none supplied)'),
    '',
  ].join(eol);

  const prefix = existing.endsWith('\n') ? '' : eol;
  fs.appendFileSync(prdPath, prefix + block, 'utf8');
  appendLog(logPath, `Scheduled gate remediation story ${storyId} in ${prdFileName}`);
  return storyId;
}

/**
 * Which file a gate's remediation must land in for the branch RESTART to do work.
 *
 * A restart is only worth anything if the agent sees something new, and each
 * engine reads a different file. Verified against the engines, not assumed:
 *
 *  - prd, gan -> the branch PRD. ralph.ts exits "All stories already complete!
 *    Nothing to do." when every checkbox is ticked, so an unchecked `US-GATE-<n>`
 *    story is the ONLY channel that makes the retry do work (see appendGateStory).
 *
 *  - goal -> `steering.md` beside goal.md. goal-loop.ts reads it and then BLANKS
 *    it ("consumed") on every iteration, and GOAL-PROMPT.md interpolates
 *    {{STEERING}} -- so it is a one-shot channel, which is exactly what "attempt
 *    N was rejected, here is why" wants to be.
 *
 *  - evolve -> `guardrails.md` beside evolve.md. evolve-loop.ts has NO steering
 *    read at all (zero occurrences of "steering" in evolve-loop.ts, no
 *    {{STEERING}} in EVOLVE-PROMPT.md), so writing steering there would be a dead
 *    channel -- the "fully-built capability behind a missing control" defect this
 *    repo keeps paying for, in reverse. buildEvolvePrompt re-reads guardrails.md
 *    on EVERY iteration, so that is the live channel. Accepted cost: guardrails
 *    accumulate rather than being consumed, so attempt 1's note is still visible
 *    during attempt 2. `workflow-gate-remediation-modes.test.js` fails if evolve
 *    ever gains a steering read, so this choice gets revisited rather than rotting.
 *
 * @param {string|undefined} mode - branch.mode; absent means 'prd'
 * @returns {{kind: 'story'} | {kind: 'append', file: string}}
 */
export function gateRemediationChannel(mode) {
  const m = mode || 'prd';
  if (m === 'prd' || m === 'gan') return { kind: 'story' };
  if (m === 'goal') return { kind: 'append', file: 'steering.md' };
  if (m === 'evolve') return { kind: 'append', file: 'guardrails.md' };
  throw new Error(
    `Cannot schedule gate remediation for unsupported branch mode "${m}" ` +
    `(expected one of: ${BRANCH_MODES.join(', ')})`,
  );
}

/**
 * Append a gate-remediation block to a file the branch's loop re-reads.
 *
 * The non-PRD analogue of appendGateStory. Same two invariants:
 *  - the model's reasoning/feedback is blockquoted, so a `### US-...` line in it
 *    cannot forge a heading (or a story) in the file it lands in;
 *  - nothing is overwritten -- a human-seeded steering note or guardrail survives.
 *
 * The block is deliberately imperative: goal-loop and evolve-loop both hand this
 * text to the agent as running instructions, not as a report.
 *
 * @returns {string} the filename written
 */
export function appendGateRemediation(branchDir, fileName, gate, gateResult, attemptNum, logPath) {
  const target = path.join(branchDir, fileName);
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';

  const failed = (gateResult.criteriaResults || [])
    .filter(c => !c.met)
    .map(c => oneLine(c.criterion))
    .filter(Boolean);

  const block = [
    '',
    `## Gate feedback (attempt ${attemptNum})`,
    '',
    `Gate \`${gate.id}\` reviewed the work and returned verdict \`${gateResult.verdict}\`.`,
    'The work is not accepted yet. Address the following before anything else,',
    'then continue.',
    '',
    ...(failed.length > 0
      ? ['Criteria that were not met:', ...failed.map(c => `- ${c}`)]
      : ['No individual criterion was reported; treat the feedback below as the requirement.']),
    '',
    'Gate reasoning:',
    ...quoteBlock(gateResult.reasoning),
    '',
    'Feedback:',
    ...quoteBlock(gateResult.feedback || '(none supplied)'),
    '',
  ].join(eol);

  const prefix = (!existing || existing.endsWith('\n')) ? '' : eol;
  fs.appendFileSync(target, prefix + block, 'utf8');
  appendLog(logPath, `Scheduled gate remediation for attempt ${attemptNum} in ${fileName}`);
  return fileName;
}

/**
 * Handle gate failure: write feedback, retry or halt.
 * @param {string} dir - workflow directory
 * @param {object} phase - phase definition
 * @param {object} state - mutable workflow state
 * @param {object} gateResult - { verdict, reasoning, criteriaResults, feedback }
 * @param {object} loopService - RalphLoopService (unused here, kept for API compat)
 * @returns {'halted'|'retry'}
 */
export function handleGateFailure(dir, phase, state, gateResult, loopService) {
  const logPath = path.join(dir, 'workflow.log');
  const phaseState = state.phases[phase.id];
  const gate = phase.gate;
  const retryCount = phaseState.gate.retries;
  const maxRetries = gate.maxRetries || 0;

  // Record attempt
  phaseState.gate.attempts.push({
    attemptedAt: now(),
    verdict: 'fail',
    reasoning: gateResult.reasoning,
    failedCriteria: (gateResult.criteriaResults || []).filter(c => !c.met).map(c => c.criterion),
    feedbackFile: null,
  });

  if (gate.actionOnFail === 'halt' || retryCount >= maxRetries) {
    phaseState.gate.status = 'failed';
    // The gate DID assess the work and reject it -- distinct from
    // 'gate_evaluator_failed', where no verdict was ever obtained.
    phaseState.stoppedBy = 'gate_exhausted';
    state.status = 'halted';
    state.haltReason = 'gate_exhausted';
    state.haltDetails = { phaseId: phase.id, gateId: gate.id, retries: retryCount };
    recordEvent(state, 'halted', { reason: 'gate_exhausted', phaseId: phase.id, gateId: gate.id, retries: retryCount });
    appendLog(logPath, `Gate ${gate.id} HALTED workflow (retries exhausted or actionOnFail=halt)`);
    saveState(dir, state);
    return 'halted';
  }

  // Write gate feedback to non-skipped, non-complete branches (M3c)
  let branchesToRetry = phase.branches.filter(b => {
    const bs = phaseState.branches[b.id];
    return bs.status !== 'complete' && bs.status !== 'skipped';
  });

  // If all non-skipped branches completed but gate failed, retry the completed ones
  if (branchesToRetry.length === 0) {
    branchesToRetry = phase.branches.filter(b => phaseState.branches[b.id].status === 'complete');
  }

  for (const branch of branchesToRetry) {
    const branchDir = path.resolve(dir, 'branches', branch.id);
    const feedbackNum = retryCount + 1;
    const feedbackFile = `gate-feedback-${feedbackNum}.md`;
    const feedbackPath = path.join(branchDir, feedbackFile);

    const feedbackContent = `# Gate Feedback (Attempt ${feedbackNum})\n\n` +
      `**Verdict**: ${gateResult.verdict}\n` +
      `**Reasoning**: ${gateResult.reasoning}\n\n` +
      `## Failed Criteria\n${(gateResult.criteriaResults || []).filter(c => !c.met).map(c => `- ${c.criterion}: ${c.evidence || 'No evidence'}`).join('\n')}\n\n` +
      `## Feedback\n${gateResult.feedback}\n`;

    fs.writeFileSync(feedbackPath, feedbackContent, 'utf8');

    // The feedback file is the durable artifact, but NO agent prompt reads it by
    // that name. Schedule the work in the channel THIS BRANCH'S engine reads --
    // an unchecked PRD story for prd/gan, a steering note for goal, a guardrail
    // for evolve. A single channel would be dead for three of the four modes.
    const channel = gateRemediationChannel(branch.mode);
    if (channel.kind === 'story') {
      appendGateStory(
        branchDir,
        path.basename(branch.prdFile || 'prd.md'),
        gate,
        gateResult,
        feedbackNum,
        logPath,
      );
    } else {
      appendGateRemediation(branchDir, channel.file, gate, gateResult, feedbackNum, logPath);
    }

    // Update attempt record
    const lastAttempt = phaseState.gate.attempts[phaseState.gate.attempts.length - 1];
    lastAttempt.feedbackFile = `branches/${branch.id}/${feedbackFile}`;

    // Reset branch state and restart -- also reset restart budget (M2)
    const bs = phaseState.branches[branch.id];
    bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'pending', 'branch');
    bs.completedAt = null;
    bs.restarts = 0;        // M2: reset restart budget for gate retry cycle
    bs.restartAfter = null; // M2: clear any backoff timer

    appendLog(logPath, `Retrying branch ${branch.id} (feedback written to ${feedbackFile})`);
  }

  phaseState.gate.retries += 1;
  phaseState.gate.status = 'pending';
  phaseState.status = 'running';
  recordEvent(state, 'gate_failed', { phaseId: phase.id, gateId: gate.id, attempt: retryCount + 1, reasoning: gateResult.reasoning });
  saveState(dir, state);

  return 'retry';
}
