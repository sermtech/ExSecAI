/**
 * Goal Loop - Open-ended goal-seeking with fresh context per iteration.
 *
 * Sibling of evolve-loop.ts. Unlike evolve (ratchet + auto-revert), goal mode
 * drives iterations toward a user-stated goal with a chosen completion
 * predicate: external evaluator command, LLM judge, or agent self-declaration
 * via the <goal>DONE</goal> sentinel. Git-checkpoints each iteration for manual
 * rollback; no ratchet in v1.
 */

import * as fs from "fs";
import * as path from "path";
import { resolveDataRoot } from "../core/data-root.js";
import { buildCriterionJudgePrompt, parseCriterionJudgeResponse, buildVerifyPrompt } from "./llm-judge.js";
import { extractHeadingBlock, extractLatestHandoff, guardrailsBudgetNote } from "./progress-memory.js";
import { ensureDevinMemory, recordIteration, applyDevinBlock, goalHandoffLookup, gitHead, filesChangedSince } from "./devin-memory.js";

// These are injected by ralph.ts at import time via the initGoalLoop() function.
// Named initGoalLoop (not init) to avoid a clash when ralph.ts imports both loops.
let spawnAndCapture: any;
let ensureGitRepo: any;
let gitCheckpoint: any;
let initProgressFile: any;
let printBanner: any;
let assembleGuardrails: (layers: Array<[string, string]>) => string;
let buildVerifyEditsBlock: (enabled: boolean) => string;
let readTrimmed: (filePath: string) => string;
let sleep: any;
let GIT_TIMEOUT_MS: number;
let PROJECT_ROOT: string;
let DATA_ROOT: string;
// --devin only: PRD mode's lesson helpers, injected rather than imported for the
// same reason as the rest (ralph.ts imports this module). Absent = --devin refused.
type ShortenLessons = (
  agent: any, runtime: { model?: string }, cwd: string, progressPath: string,
  iteration: number, timeout: number, attempted: Set<string>,
) => Promise<boolean>;
let shortenLessons: ShortenLessons | undefined;
let renderGuardrailsForPrompt: ((content: string) => string) | undefined;
let ensureLessonsHeading: ((guardPath: string) => boolean) | undefined;

const EVAL_TIMEOUT_MS = 120_000;
const JUDGE_TIMEOUT_MS = 60_000;

export function initGoalLoop(deps: {
  spawnAndCapture: any;
  ensureGitRepo: any;
  gitCheckpoint: any;
  initProgressFile: any;
  printBanner: any;
  assembleGuardrails: (layers: Array<[string, string]>) => string;
  buildVerifyEditsBlock: (enabled: boolean) => string;
  readTrimmed: (filePath: string) => string;
  sleep: any;
  GIT_TIMEOUT_MS: number;
  PROJECT_ROOT: string;
  shortenLessons?: ShortenLessons;
  renderGuardrailsForPrompt?: (content: string) => string;
  ensureLessonsHeading?: (guardPath: string) => boolean;
}): void {
  spawnAndCapture = deps.spawnAndCapture;
  ensureGitRepo = deps.ensureGitRepo;
  gitCheckpoint = deps.gitCheckpoint;
  initProgressFile = deps.initProgressFile;
  printBanner = deps.printBanner;
  assembleGuardrails = deps.assembleGuardrails;
  buildVerifyEditsBlock = deps.buildVerifyEditsBlock;
  readTrimmed = deps.readTrimmed;
  sleep = deps.sleep;
  GIT_TIMEOUT_MS = deps.GIT_TIMEOUT_MS;
  PROJECT_ROOT = deps.PROJECT_ROOT;
  shortenLessons = deps.shortenLessons;
  renderGuardrailsForPrompt = deps.renderGuardrailsForPrompt;
  ensureLessonsHeading = deps.ensureLessonsHeading;
  DATA_ROOT = resolveDataRoot({ codeRoot: PROJECT_ROOT });
}

// ---------------------------------------------------------------------------
// Spec parser
// ---------------------------------------------------------------------------

export interface GoalSpec {
  goal: string;
  successCriteria: string;
  constraints: string;
  context: string;
  verification: string; // '' when absent
  preflight: string; // '' when absent (Issue 3b: cheap gate before judge/self-declare)
  recon: boolean; // Issue 5: opt-in read-only first pass
}

export function parseGoalSpec(filePath: string): GoalSpec {
  const raw = fs.readFileSync(filePath, "utf-8");
  function section(heading: string): string {
    const stripped = raw.replace(/```[\s\S]*?```/g, (m) => m.replace(/\n## /g, "\n#_ "));
    const re = new RegExp(`(?:^|\\n)## ${heading}\\s*\\n([\\s\\S]*?)(?=\\n## |$)`);
    const match = re.exec(stripped)?.[1]?.trim() || "";
    return match.replace(/\n#_ /g, "\n## ");
  }
  const goal = section("Goal");
  if (!goal) throw new Error("goal.md must have a ## Goal section");
  const successCriteria = section("Success Criteria");
  if (!successCriteria) throw new Error("goal.md must have a ## Success Criteria section");
  const verification = section("Verification");
  const preflight = section("Preflight");
  if (preflight && verification) {
    throw new Error(
      "goal.md cannot declare both ## Preflight and ## Verification (two mechanical gates is a confused spec)",
    );
  }
  return {
    goal,
    successCriteria,
    constraints: section("Constraints"),
    context: section("Context"),
    verification,
    preflight,
    recon: /^\s*true\b/i.test(section("Recon")),
  };
}

// ---------------------------------------------------------------------------
// Pure completion decision (unit-testable without spawning)
// ---------------------------------------------------------------------------

export interface CompletionInput {
  hasEvaluator: boolean;
  hasJudge: boolean;
  agentClaimedDone: boolean;
  evalResult: { passed: boolean; score: number; message: string } | null;
  judgeVerdict: { passed: boolean; reason: string } | null;
  /** Self-declare tier only: whether a `### Done evidence` block validated
   * (Issue 3a). Undefined stays permissive for direct callers; the loop always
   * passes an explicit boolean. `false` blocks a bare DONE from completing. */
  selfDeclareEvidenceValid?: boolean;
  /** Non-evaluator modes only (Issue 3b): a preflight command exited nonzero,
   * so completion is denied this iteration regardless of judge/self-declare. */
  preflightFailed?: boolean;
  /** Self-declare tier only: an independent read-only verifier confirmed the goal
   * against the real workspace. Undefined stays permissive for direct callers;
   * the loop always passes an explicit boolean. `false` blocks a false DONE. */
  selfDeclareVerified?: boolean;
}

/**
 * Predicate precedence (locked): evaluator wins over judge wins over
 * agent self-declaration. Agent DONE claims never complete on their own when
 * an evaluator or judge is configured.
 */
export function decideCompletion(
  input: CompletionInput,
): { done: boolean; reason: string; stallEvidence: boolean } {
  if (input.hasEvaluator) {
    if (!input.evalResult) return { done: false, reason: "evaluator did not run", stallEvidence: false };
    const { passed, score, message } = input.evalResult;
    return passed
      ? { done: true, reason: `evaluator: ${message} (score ${score})`, stallEvidence: false }
      : { done: false, reason: `evaluator: ${message} (score ${score})`, stallEvidence: true };
  }
  if (input.preflightFailed) {
    return { done: false, reason: "preflight failed", stallEvidence: true };
  }
  if (input.hasJudge) {
    if (!input.judgeVerdict) return { done: false, reason: "judge did not run", stallEvidence: false };
    return input.judgeVerdict.passed
      ? { done: true, reason: `judge: ${input.judgeVerdict.reason}`, stallEvidence: false }
      : { done: false, reason: `judge: ${input.judgeVerdict.reason}`, stallEvidence: true };
  }
  if (input.agentClaimedDone) {
    if (input.selfDeclareEvidenceValid === false) {
      return { done: false, reason: "DONE claimed without per-criterion evidence", stallEvidence: true };
    }
    if (input.selfDeclareVerified === false) {
      return { done: false, reason: "independent verifier rejected the completion", stallEvidence: true };
    }
    return { done: true, reason: "agent declared <goal>DONE</goal>, verifier confirmed", stallEvidence: false };
  }
  return { done: false, reason: "not declared done", stallEvidence: false };
}

export function agentClaimedDone(output: string): boolean {
  return /<goal>\s*DONE\s*<\/goal>/i.test(output);
}

// extractHeadingBlock + extractLatestHandoff moved to the shared leaf module
// progress-memory.ts (2026-08-06) so PRD mode's buildProgressMemory and goal
// mode share ONE copy (both imported at the top). Re-exported here so
// goal-upgrades.test.js's import from this module still resolves. The guardrails
// budget moved there too (2026-09-24) so PRD mode enforces the same definition.
export { extractLatestHandoff, guardrailsBudgetNote };

/**
 * Normalize a Success Criteria section into a list (strip leading bullets, drop
 * blanks). Minimum length 1. Shared by the judge and the self-declare evidence
 * gate so both count criteria identically.
 */
export function criteriaList(successCriteria: string): string[] {
  const list = successCriteria
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
    .filter(Boolean);
  return list.length > 0 ? list : ["(the stated goal)"];
}

/**
 * Structural (not semantic) check that a self-declared DONE came with a
 * `### Done evidence` block containing at least one VERIFIED line per criterion
 * (Issue 3a). Semantic matching is the judge's job; this is the cheap gate.
 */
export function extractDoneEvidence(
  output: string,
  criteriaCount: number,
): { valid: boolean; missing: number; block: string } {
  const found = extractHeadingBlock(output, /^###\s+Done evidence\b/i);
  if (!found) return { valid: false, missing: criteriaCount, block: "" };
  // A bullet line asserting VERIFIED. Brackets around the criterion are optional:
  // real models routinely drop them (live smoke 2026-07-11), and rejecting an
  // otherwise-valid DONE would make self-declare goals never complete.
  const verified = found.block
    .split(/\r\n|\r|\n/)
    .filter((l) => /^\s*-\s.*VERIFIED:/i.test(l)).length;
  return {
    valid: verified >= criteriaCount,
    missing: Math.max(0, criteriaCount - verified),
    block: found.block,
  };
}

/** Extract a `### Recon findings` block from read-only recon output (Issue 5).
 * Returns null when absent (loop appends the raw tail instead). */
export function extractReconFindings(output: string): string | null {
  return extractHeadingBlock(output, /^###\s+Recon findings\b/i, { last: true })?.block ?? null;
}

export interface StallSignals {
  noImprovement: number;
  noChange: number;
  repeatedReason: number;
  recoveryUsed: number;
}

export interface StallOpts {
  stuckThreshold: number;
  recoveryBudget: number;
}

/**
 * Decide whether a run is progressing, should get one adapt-not-halt recovery
 * iteration, or is stuck (Issue 4). Works on the real signals the loop can
 * observe: flat evaluator score, no-file-change iterations, and repeated
 * identical outcomes. Pure and exported for testing.
 */
export function assessStall(
  sig: StallSignals,
  opts: StallOpts,
): { phase: "none" | "recover" | "stuck"; note: string } {
  const stall = Math.max(sig.noImprovement, sig.noChange, sig.repeatedReason);
  if (stall < opts.stuckThreshold) return { phase: "none", note: "" };
  const which =
    sig.noImprovement >= opts.stuckThreshold ? "no score improvement"
    : sig.noChange >= opts.stuckThreshold ? "no file changes"
    : "a repeated identical outcome";
  if (sig.recoveryUsed < opts.recoveryBudget) {
    return { phase: "recover", note: `You appear stalled (${which} for ${stall} iterations).` };
  }
  return { phase: "stuck", note: `${which} for ${stall} iterations` };
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

export interface GoalConfig {
  agent: any;
  goalPath: string;
  promptPath: string;
  progressPath: string;
  maxIterations: number;
  timeoutMs: number;
  delayMs: number;
  stuckThreshold: number;
  judge: boolean;
  dryRun: boolean;
  verbose: boolean;
  verifyEdits: boolean;
  modelSpec?: string;
  /** Transcripts + index + runner record + {{DEVIN_BLOCK}}, and per-lesson shortening. */
  devin?: boolean;
}

interface EvalResult {
  passed: boolean;
  score: number;
  message: string;
}

interface GoalState {
  iterations: number;
  bestScore: number | null;
  noImprovement: number;
  noChange: number;
  repeatedReason: number;
  recoveryUsed: number;
  lastReason: string;
  stallNote: string;
  history: Array<{
    iteration: number;
    claimed: boolean;
    score: number | null;
    done: boolean;
    reason: string;
    changedNothing?: boolean;
    outputTail?: string;
  }>;
}

/** Last n chars of a file, '' if missing. */
function tailOf(filePath: string, n: number): string {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return raw.length > n ? raw.slice(-n) : raw;
  } catch {
    return "";
  }
}

/**
 * Run the external evaluator command and parse its JSON verdict. On unparseable
 * output, log loudly and return a non-passing result (do NOT crash the loop).
 */
async function runEvaluatorCommand(command: string, cwd: string, fallbackScore: number): Promise<EvalResult> {
  const parts = command.split(/\s+/);
  const cmd = parts[0];
  const args = parts.slice(1);
  try {
    const result = await spawnAndCapture(cmd, args, cwd, EVAL_TIMEOUT_MS);
    const lines = result.output.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith("{") && line.endsWith("}")) {
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.score === "number") {
            return {
              passed: Boolean(parsed.passed),
              score: parsed.score,
              message: parsed.message || "",
            };
          }
        } catch {
          continue;
        }
      }
    }
    console.error("[GOAL] Evaluator did not output valid JSON. Treating as non-pass.");
    console.error("[GOAL] Output:", result.output.slice(-500));
    return { passed: false, score: fallbackScore, message: "evaluator output unparseable" };
  } catch (err) {
    console.error("[GOAL] Evaluator failed:", err);
    return { passed: false, score: fallbackScore, message: `evaluator error: ${err}` };
  }
}

/**
 * Assemble structured, budgeted judge evidence (Issue 3d-lite). Fixes the
 * verified truncation defect where the agent's own output could be sliced away
 * entirely: the done-evidence block and handoff are capped, and the agent output
 * TAIL is always included. Pure and exported for testing.
 */
export function buildGoalJudgeEvidence(
  agentOutput: string,
  doneEvidenceBlock: string,
  handoffBlock: string,
): string {
  return [
    doneEvidenceBlock ? `--- Done evidence ---\n${doneEvidenceBlock.slice(0, 1500)}` : "",
    handoffBlock ? `--- Handoff ---\n${handoffBlock.slice(0, 2000)}` : "",
    `--- Agent output (tail) ---\n${(agentOutput || "").slice(-2500)}`,
  ].filter(Boolean).join("\n\n");
}

/** Minimal shape of a ralph agent adapter -- the judge and verify passes drive
 * the SAME configured agent through this, so pi runs use pi, claude uses claude. */
interface AgentLike {
  execute: (options: {
    prompt: string;
    cwd: string;
    timeout: number;
    toolMode?: "coding" | "read-only";
    modelSpec?: string;
  }) => Promise<{ output: string; exitCode: number; durationMs: number }>;
}

/**
 * Per-criterion LLM judge (Issue 3d-lite). Runs via the SAME agent adapter and
 * model the loop is configured with (agent-agnostic: pi judges a pi run, claude a
 * claude run) in the goal workspace. Fail-closed on any error.
 */
async function runGoalJudge(
  spec: GoalSpec,
  agentOutput: string,
  doneEvidenceBlock: string,
  handoffBlock: string,
  cwd: string,
  agent: AgentLike,
  modelSpec: string | undefined,
): Promise<{ passed: boolean; reason: string }> {
  const criteria = criteriaList(spec.successCriteria);
  const evidence = buildGoalJudgeEvidence(agentOutput, doneEvidenceBlock, handoffBlock);
  const prompt = buildCriterionJudgePrompt(spec.goal.slice(0, 120), criteria, evidence);
  try {
    const result = await agent.execute({
      prompt, cwd, timeout: JUDGE_TIMEOUT_MS, toolMode: "read-only", modelSpec,
    });
    const verdict = parseCriterionJudgeResponse(result.output || "");
    return { passed: verdict.pass, reason: verdict.reasoning };
  } catch (err) {
    return { passed: false, reason: `judge error: ${err}` };
  }
}

/**
 * Cheap preflight gate (Issue 3b): run a single command, exit code only.
 * Nonzero exit -> completion denied this iteration. Never throws.
 */
async function runPreflight(command: string, cwd: string): Promise<{ exitCode: number; outputTail: string }> {
  const parts = command.split(/\s+/);
  try {
    const result = await spawnAndCapture(parts[0], parts.slice(1), cwd, EVAL_TIMEOUT_MS);
    return { exitCode: result.exitCode, outputTail: (result.output || "").slice(-500) };
  } catch (err) {
    return { exitCode: 1, outputTail: `preflight error: ${err}` };
  }
}

export async function runGoalLoop(config: GoalConfig): Promise<{ status: string; iterations: number; reason: string }> {
  if (!fs.existsSync(config.goalPath)) {
    console.error(`[GOAL] Goal file not found: ${config.goalPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(config.promptPath)) {
    console.error(`[GOAL] Prompt template not found: ${config.promptPath}`);
    process.exit(1);
  }
  if (!(await config.agent.isAvailable())) {
    // Throw (not process.exit) so the loop stays testable; ralph.ts's dispatch
    // catches the rejection and exits, mirroring runEvolveLoop's process.exit.
    throw new Error(`[GOAL] Agent "${config.agent.name}" is not available.`);
  }

  const spec = parseGoalSpec(config.goalPath);
  const dir = path.dirname(path.resolve(config.goalPath));
  const statePath = path.join(dir, "goal-state.json");
  const steeringPath = path.join(dir, "steering.md");
  const stuckPath = path.join(dir, "STUCK");
  const reconPromptPath = path.join(path.dirname(config.promptPath), "GOAL-RECON-PROMPT.md");
  const hasEvaluator = !!spec.verification;

  initProgressFile(config.progressPath);
  await ensureGitRepo(dir);

  // Lesson texts already sent for shortening this run; never asked twice.
  const attemptedLessons = new Set<string>();
  if (config.devin) {
    if (!shortenLessons || !renderGuardrailsForPrompt || !ensureLessonsHeading) {
      throw new Error("[GOAL] --devin needs the lesson helpers injected through initGoalLoop().");
    }
    if (!config.dryRun) {
      ensureDevinMemory(dir);
      ensureLessonsHeading(path.join(dir, "guardrails.md"));
    }
  }

  // Clean up a stale STUCK marker from a previous run.
  const hadStuck = fs.existsSync(stuckPath);
  if (hadStuck) {
    try { fs.unlinkSync(stuckPath); } catch { /* best-effort */ }
  }

  let state: GoalState = {
    iterations: 0, bestScore: null, noImprovement: 0,
    noChange: 0, repeatedReason: 0, recoveryUsed: 0, lastReason: "", stallNote: "",
    history: [],
  };
  if (fs.existsSync(statePath)) {
    // Fail-fast: an existing but unparseable state file must NOT be silently
    // reset -- doing so would wipe iterations/noImprovement and defeat the
    // stall guard. Missing file stays fresh-state.
    const rawState = fs.readFileSync(statePath, "utf-8");
    try {
      state = { ...state, ...JSON.parse(rawState) };
    } catch (err) {
      throw new Error(
        `goal-state.json is corrupt: ${(err as Error).message}; ` +
        `delete it to restart from scratch (${statePath})`
      );
    }
  }

  // Resume-after-STUCK contract: if a STUCK marker was present, the user has
  // reviewed and is restarting to make progress. Reset ONLY the stall counters
  // (keep iterations/bestScore/history) so the resumed run gets a fresh
  // stuckThreshold+recovery budget instead of instantly re-tripping STUCK on the
  // first stale-but-at-threshold signal.
  if (hadStuck) {
    state.noImprovement = 0;
    state.noChange = 0;
    state.repeatedReason = 0;
    state.recoveryUsed = 0;
    state.lastReason = "";
    state.stallNote = "";
  }

  printBanner([
    " Goal Loop Runner",
    ` Goal: ${spec.goal.slice(0, 60)}${spec.goal.length > 60 ? "..." : ""}`,
    ` Agent: ${config.agent.name}`,
    ` Completion: ${hasEvaluator ? "evaluator" : config.judge ? "judge" : "self-declare"}`,
    ` Iterations: ${state.iterations} done, max ${config.maxIterations}`,
  ]);
  console.log("");

  while (state.iterations < config.maxIterations) {
    if (fs.existsSync(path.join(dir, "STOP"))) {
      console.log("[GOAL] STOP file detected. Halting gracefully.");
      return { status: "stopped", iterations: state.iterations, reason: "STOP file" };
    }

    // Read-only recon pass (Issue 5): opt-in, once, only on a fresh run. A
    // read-only session cannot write progress.md, so the LOOP records findings.
    if (spec.recon && state.iterations === 0) {
      state.iterations++;
      const reconTemplate = fs.readFileSync(reconPromptPath, "utf-8");
      const reconGuardrails = assembleGuardrails([
        ["System Rules", readTrimmed(path.join(DATA_ROOT, "CONFIG", "global-guardrails.md"))],
        ["Goal Rules", readTrimmed(path.join(dir, "guardrails.md"))],
      ]);
      const reconPrompt = reconTemplate
        .replace("{{GOAL}}", () => spec.goal)
        .replace("{{SUCCESS_CRITERIA}}", () => spec.successCriteria)
        .replace("{{CONSTRAINTS}}", () => spec.constraints || "(none)")
        .replace("{{CONTEXT}}", () => spec.context || "(none)")
        .replace("{{GUARDRAILS}}", () => reconGuardrails);
      console.log(`[GOAL] Recon iteration ${state.iterations} (read-only)...`);
      if (config.agent.name !== "pi") {
        console.log(`[GOAL] Recon enforcement is prompt-level only for agent "${config.agent.name}".`);
      }
      let reconRes: { output: string; exitCode: number; durationMs: number };
      try {
        reconRes = await config.agent.execute({
          prompt: reconPrompt, cwd: dir, timeout: config.timeoutMs,
          toolMode: "read-only", modelSpec: config.modelSpec,
        });
      } catch (err) {
        reconRes = { output: String(err), exitCode: 1, durationMs: 0 };
      }
      const findings = extractReconFindings(reconRes.output || "");
      if (!findings) {
        console.log("[GOAL] No '### Recon findings' block found; appending the raw output tail.");
      }
      const findingBlock = findings || `### Recon findings\n(unparsed; raw tail)\n${(reconRes.output || "").slice(-2500)}`;
      fs.appendFileSync(config.progressPath, `\n\n## Recon (iteration ${state.iterations})\n${findingBlock}\n`, "utf-8");
      // Unenforced adapters may have edited files despite the read-only prompt.
      try {
        const st = await spawnAndCapture("git", ["status", "--porcelain"], dir, GIT_TIMEOUT_MS);
        if ((st.output || "").trim() !== "") {
          console.log(`[GOAL] WARNING: recon left the workspace dirty (read-only was not enforced):\n${st.output.trim()}`);
        }
      } catch { /* best-effort */ }
      await gitCheckpoint(dir, state.iterations, reconRes.exitCode);
      state.history.push({ iteration: state.iterations, claimed: false, score: null, done: false, reason: "recon (read-only)" });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");
      await sleep(config.delayMs);
      continue;
    }

    state.iterations++;
    const steering = readTrimmed(steeringPath);
    if (steering) fs.writeFileSync(steeringPath, "", "utf-8"); // consumed
    const progressFull = fs.existsSync(config.progressPath)
      ? fs.readFileSync(config.progressPath, "utf-8")
      : "";
    // Kept at the pre-handoff size on purpose: live smoke (2026-07-11) showed real
    // models frequently omit the ### Handoff block, so the raw tail -- not the
    // handoff -- is the reliable carry-forward. The handoff is a bonus anchor when
    // present (extractLatestHandoff below), not a replacement for the tail.
    const progressTail = tailOf(config.progressPath, 3000);
    const handoff = extractLatestHandoff(progressFull);
    if (!handoff) {
      console.log("[GOAL] No handoff block found in progress.md; using raw tail only.");
    }
    // --devin: PRD mode's per-lesson shortening replaces the budget nudge, which
    // asked the AGENT to merge lines -- a whole-file rewrite, the shape that
    // collapses memory (ACE: 18,282 -> 122 tokens). Each lesson is shortened on
    // its own, checked, and its original archived.
    const lessonsEdited = config.devin && !config.dryRun
      ? await shortenLessons!(
          config.agent, { model: config.modelSpec }, dir, config.progressPath,
          state.iterations, config.timeoutMs, attemptedLessons,
        )
      : false;
    const guardrailsFile = readTrimmed(path.join(dir, "guardrails.md"));
    const guardrailsRaw = config.devin ? renderGuardrailsForPrompt!(guardrailsFile).trim() : guardrailsFile;
    const budgetNote = config.devin ? "" : guardrailsBudgetNote(guardrailsRaw, 4000, 60);
    const template = fs.readFileSync(config.promptPath, "utf-8");
    // Function replacers: raw values may contain $-sequences ($&, $`, $', $1..)
    // that string-replacement would interpret as replacement patterns and
    // corrupt the prompt. A function replacer inserts the literal value.
    const guardrails = assembleGuardrails([
      ["System Rules", readTrimmed(path.join(DATA_ROOT, "CONFIG", "global-guardrails.md"))],
      ["Goal Rules", guardrailsRaw],
      ["Guardrails Budget", budgetNote],
      ["Self-Verification", buildVerifyEditsBlock(config.verifyEdits)],
    ]);
    const prompt = applyDevinBlock(template
      .replace("{{GOAL}}", () => spec.goal)
      .replace("{{SUCCESS_CRITERIA}}", () => spec.successCriteria)
      .replace("{{CONSTRAINTS}}", () => spec.constraints || "(none)")
      .replace("{{CONTEXT}}", () => spec.context || "(none)")
      .replace("{{HANDOFF}}", () => (handoff ? handoff.block : "(no previous handoff)"))
      .replace("{{PROGRESS_TAIL}}", () => progressTail || "(first iteration)")
      .replace("{{STEERING}}", () => steering || "(none)")
      .replace("{{STALL_NOTE}}", () => state.stallNote || "(none)")
      .replace("{{GUARDRAILS}}", () => guardrails)
      .replace("{{PROGRESS_PATH}}", () => config.progressPath)
      .replace("{{HANDOFF_LOOKUP}}", () => goalHandoffLookup(!!config.devin)),
      // At {{DEVIN_BLOCK}}, or appended when a custom template has none; "" when off.
      dir, !!config.devin);
    state.stallNote = ""; // consumed into this iteration's prompt

    if (config.dryRun) { console.log(prompt); return { status: "dry_run", iterations: 0, reason: "dry run" }; }

    console.log("---------------------------------------------------------------");
    console.log(` Goal Iteration ${state.iterations} of ${config.maxIterations}`);
    console.log("---------------------------------------------------------------");

    // Files are listed against this commit, because agents commit their own work.
    const startSha = config.devin ? gitHead(dir) : null;

    let res;
    try {
      res = await config.agent.execute({
        prompt,
        cwd: dir,
        timeout: config.timeoutMs,
        onOutput: config.verbose ? (chunk: string) => process.stdout.write(chunk) : undefined,
        modelSpec: config.modelSpec,
      });
    } catch (err) {
      console.error(`[GOAL] Iteration ${state.iterations} error:`, err);
      res = { output: String(err), exitCode: 1, durationMs: 0 };
    }

    // No-change detection (Issue 4): must read status BEFORE the checkpoint's
    // `git add -A`. Non-evaluator modes only -- evaluator mode has the score as
    // its progress signal, and probing git here would pollute injected spawns.
    let changedNothing = false;
    if (!hasEvaluator) {
      try {
        const st = await spawnAndCapture("git", ["status", "--porcelain"], dir, GIT_TIMEOUT_MS);
        const listed: string[] = (st.output || "").split("\n").map((l: string) => l.slice(3).trim()).filter(Boolean);
        // The loop's own lesson shortening wrote guardrails.md, its archive and a
        // progress.md line this iteration; that is not the agent's work.
        const agentFiles = lessonsEdited
          ? listed.filter((f) => !/(^|\/)(guardrails|guardrails-archive|progress)\.md$/.test(f.replace(/\\/g, "/")))
          : listed;
        changedNothing = agentFiles.length === 0;
      } catch {
        changedNothing = false;
      }
    }

    // --devin: written BEFORE the checkpoint, so the record is committed with the
    // iteration; appended after it, progress.md would read as changed next time
    // and a stalled loop would never look stalled. The transcript folder itself
    // is excluded from git (ensureDevinMemory).
    if (config.devin) {
      const { runnerRecord } = recordIteration(dir, {
        iteration: state.iterations, label: "goal",
        exitCode: res.exitCode, durationMs: res.durationMs,
        outcome: agentClaimedDone(res.output || "") ? "agent claimed DONE (verdict in goal-state.json)"
          : changedNothing ? "no file changes" : "work done, not claimed DONE",
        changedFiles: filesChangedSince(dir, startSha), output: res.output || "",
        traceFile: config.agent.name === "pi" ? path.join(dir, "trace.jsonl") : undefined,
      });
      fs.appendFileSync(config.progressPath, `\n${runnerRecord}\n`, "utf-8");
    }

    await gitCheckpoint(dir, state.iterations, res.exitCode);

    const claimed = agentClaimedDone(res.output || "");
    const criteria = criteriaList(spec.successCriteria);
    const doneEvidence = extractDoneEvidence(res.output || "", criteria.length);
    if (!hasEvaluator && !config.judge && claimed && !doneEvidence.valid) {
      console.log("[GOAL] DONE claimed without per-criterion evidence - not accepting.");
    }
    let evalResult: EvalResult | null = null;
    if (hasEvaluator) {
      // Evaluator runs every iteration (like evolve).
      console.log("[GOAL] Running evaluator...");
      evalResult = await runEvaluatorCommand(spec.verification, dir, state.bestScore ?? 0);
    }
    // Preflight cascade gate (Issue 3b): non-evaluator modes only, and only when
    // a completion is on the table (claimed). Nonzero exit denies completion and
    // short-circuits the (expensive) judge.
    let preflightFailed = false;
    if (!hasEvaluator && spec.preflight && claimed) {
      const pf = await runPreflight(spec.preflight, dir);
      if (pf.exitCode !== 0) {
        preflightFailed = true;
        console.log(`[GOAL] Preflight failed (exit ${pf.exitCode}); completion denied this iteration.`);
      }
    }
    let judgeVerdict: { passed: boolean; reason: string } | null = null;
    if (!hasEvaluator && config.judge && claimed && !preflightFailed) {
      console.log("[GOAL] Agent claimed done -- running LLM judge...");
      const judgeHandoff = extractLatestHandoff(res.output || "");
      judgeVerdict = await runGoalJudge(
        spec, res.output || "", doneEvidence.block,
        judgeHandoff ? judgeHandoff.block : "", dir,
        config.agent, config.modelSpec,
      );
    }

    // Self-declare semantic verify (false-DONE hole): a structurally-valid DONE
    // claim is NOT trusted -- an independent read-only verifier inspects the real
    // workspace via the SAME agent adapter (agent-agnostic; a text judge would be
    // fooled by the same fabricated evidence). Only runs in pure self-declare mode
    // (evaluator/judge already provide semantic gates).
    let selfDeclareVerified: boolean | undefined;
    if (!hasEvaluator && !config.judge && claimed && doneEvidence.valid && !preflightFailed) {
      console.log("[GOAL] DONE claimed -- running an independent read-only verifier...");
      const verifyPrompt = buildVerifyPrompt(spec.goal.slice(0, 200), criteria);
      let vres: { output: string; exitCode: number; durationMs: number };
      try {
        vres = await config.agent.execute({
          prompt: verifyPrompt, cwd: dir, timeout: config.timeoutMs,
          toolMode: "read-only", modelSpec: config.modelSpec,
        });
      } catch (err) {
        vres = { output: String(err), exitCode: 1, durationMs: 0 };
      }
      const verdict = parseCriterionJudgeResponse(vres.output || "");
      selfDeclareVerified = verdict.pass;
      if (!verdict.pass) {
        console.log(`[GOAL] Verifier rejected the completion: ${verdict.reasoning.slice(0, 140)}`);
      }
    }

    const decision = decideCompletion({
      hasEvaluator, hasJudge: config.judge, agentClaimedDone: claimed, evalResult, judgeVerdict,
      selfDeclareEvidenceValid: doneEvidence.valid,
      preflightFailed,
      selfDeclareVerified,
    });

    // Stall bookkeeping. Evaluator mode: flat score. All modes: no file change
    // and repeated identical outcome (the substitute progress signals for
    // judge/self-declare, which have no score).
    if (hasEvaluator && evalResult) {
      if (state.bestScore == null || evalResult.score > state.bestScore) {
        state.bestScore = evalResult.score;
        state.noImprovement = 0;
      } else {
        state.noImprovement++;
      }
    }
    state.noChange = changedNothing ? state.noChange + 1 : 0;
    // Only a repeated VERIFICATION FAILURE is evidence of a stall. The generic
    // "not declared done" / "judge did not run" reasons are CONSTANTS returned by
    // every productive iteration in judge/self-declare mode, so counting them made
    // any such goal hit STUCK at iteration 5 while files changed every time.
    state.repeatedReason =
      decision.stallEvidence && decision.reason === state.lastReason
        ? state.repeatedReason + 1
        : 0;
    state.lastReason = decision.reason;
    if (Math.max(state.noImprovement, state.noChange, state.repeatedReason) === 0) {
      state.recoveryUsed = 0; // real progress resets the recovery budget
    }

    state.history.push({
      iteration: state.iterations,
      claimed,
      score: evalResult?.score ?? null,
      done: decision.done,
      reason: decision.reason,
      changedNothing,
      outputTail: res.exitCode !== 0 ? (res.output || "").slice(-800) : undefined,
    });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");

    console.log(`[GOAL] Iteration ${state.iterations}: ${decision.reason}`);

    if (decision.done) {
      printBanner([
        " Goal Loop COMPLETE",
        ` Iterations: ${state.iterations}`,
        ` ${decision.reason}`,
      ]);
      return { status: "done", iterations: state.iterations, reason: decision.reason };
    }

    // Stall handling (Issue 4): adapt with one recovery iteration before halting,
    // in ALL modes (judge/self-declare previously had no stall guard).
    const stall = assessStall(
      {
        noImprovement: state.noImprovement,
        noChange: state.noChange,
        repeatedReason: state.repeatedReason,
        recoveryUsed: state.recoveryUsed,
      },
      { stuckThreshold: config.stuckThreshold, recoveryBudget: 1 },
    );
    if (stall.phase === "recover") {
      state.recoveryUsed++;
      const lastEval = evalResult ? `Last evaluator message: ${evalResult.message} (score ${evalResult.score})` : "";
      const lastFail = res.exitCode !== 0 ? `Recent failing output tail:\n${(res.output || "").slice(-800)}` : "";
      state.stallNote = [
        stall.note,
        "Do NOT retry the same approach. This iteration: (1) state in one paragraph WHY the previous approach is not moving toward the success criteria; (2) EITHER decompose the goal into a smaller verifiable sub-step and do only that, OR repair the specific failure quoted below. Record your choice in the handoff.",
        lastEval,
        lastFail,
      ].filter(Boolean).join("\n\n");
      console.log(`[GOAL] Stall detected -- injecting a recovery directive next iteration (${stall.note}).`);
    } else if (stall.phase === "stuck") {
      fs.writeFileSync(
        stuckPath,
        `Stalled: ${stall.note}. Best score: ${state.bestScore}.\n` +
        `Review the workspace, adjust goal.md, then delete this file to resume.\n`,
        "utf-8",
      );
      console.error(`[GOAL] STUCK: ${stall.note}. STUCK file written. Halting.`);
      return { status: "stuck", iterations: state.iterations, reason: stall.note };
    }

    await sleep(config.delayMs);
  }

  console.log("");
  printBanner([`Goal Loop reached max iterations (${config.maxIterations})`]);
  return { status: "max_iterations", iterations: state.iterations, reason: "iteration cap reached" };
}
