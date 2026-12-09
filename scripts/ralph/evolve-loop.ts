/**
 * Evolve Loop - External evaluation with auto-revert (ratchet pattern)
 *
 * Core idea from Karpathy: evaluate externally, revert on regression, score only goes up.
 * The agent iterates on a workspace. After each iteration, an external evaluator scores the result.
 * If the score doesn't improve, all changes are reverted to the last best state.
 */

import * as fs from "fs";
import * as path from "path";
import { resolveDataRoot } from "../core/data-root.js";

// These are injected by ralph.ts at import time via the init() function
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

const EVAL_TIMEOUT_MS = 120_000;

interface EvolveConfig {
  agent: any;
  evolvePath: string;
  promptPath: string;
  progressPath: string;
  maxIterations: number;
  timeoutMs: number;
  delayMs: number;
  stuckThreshold: number;
  dryRun: boolean;
  verbose: boolean;
  verifyEdits: boolean;
  modelSpec?: string;
}

interface EvolveSpec {
  goal: string;
  verification: string;
  constraints: string;
  context: string;
}

interface EvalResult {
  passed: boolean;
  score: number;
  message: string;
}

interface EvolveState {
  bestScore: number;
  iterations: number;
  maxIterations: number;
  history: Array<{
    iteration: number;
    score: number;
    kept: boolean;
    duration: number;
    message: string;
  }>;
}

export function init(deps: {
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
  DATA_ROOT = resolveDataRoot({ codeRoot: PROJECT_ROOT });
}

function parseEvolveSpec(filePath: string): EvolveSpec {
  const raw = fs.readFileSync(filePath, "utf-8");

  function section(heading: string): string {
    const stripped = raw.replace(/```[\s\S]*?```/g, (m) => m.replace(/\n## /g, "\n#_ "));
    const re = new RegExp(`(?:^|\\n)## ${heading}\\s*\\n([\\s\\S]*?)(?=\\n## |$)`);
    const match = re.exec(stripped)?.[1]?.trim() || "";
    return match.replace(/\n#_ /g, "\n## ");
  }

  const goal = section("Goal");
  if (!goal) {
    console.error("[EVOLVE] evolve.md must have a ## Goal section");
    process.exit(1);
  }

  const verification = section("Verification");
  if (!verification) {
    console.error("[EVOLVE] evolve.md must have a ## Verification section with the scoring command");
    process.exit(1);
  }

  return {
    goal,
    verification: verification.trim(),
    constraints: section("Constraints"),
    context: section("Context"),
  };
}

async function runEvaluator(command: string, cwd: string): Promise<EvalResult> {
  const parts = command.split(/\s+/);
  const cmd = parts[0];
  const args = parts.slice(1);

  try {
    const result = await spawnAndCapture(cmd, args, cwd, EVAL_TIMEOUT_MS);
    const lines = result.output.trim().split("\n");
    // Find the last line that looks like JSON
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
    console.error("[EVOLVE] Evaluator did not output valid JSON. Treating as score=0.");
    console.error("[EVOLVE] Output:", result.output.slice(-500));
    return { passed: false, score: 0, message: "No valid JSON output from evaluator" };
  } catch (err) {
    console.error("[EVOLVE] Evaluator failed:", err);
    return { passed: false, score: 0, message: `Evaluator error: ${err}` };
  }
}

async function gitTag(cwd: string, tag: string): Promise<void> {
  try {
    await spawnAndCapture("git", ["tag", "-f", tag], cwd, GIT_TIMEOUT_MS);
  } catch {
    // tag failed -- not critical
  }
}

async function gitRevertToTag(cwd: string, tag: string): Promise<void> {
  try {
    await spawnAndCapture("git", ["reset", "--hard", tag], cwd, GIT_TIMEOUT_MS);
    console.log(`[EVOLVE] Reverted to ${tag}`);
  } catch (err) {
    console.error(`[EVOLVE] Failed to revert to ${tag}:`, err);
  }
}

function buildEvolvePrompt(
  config: EvolveConfig,
  spec: EvolveSpec,
  state: EvolveState,
  iteration: number,
): string {
  const templatePath = config.promptPath;
  let template = fs.readFileSync(templatePath, "utf-8");

  const cwd = path.dirname(path.resolve(config.evolvePath));
  const guardrails = assembleGuardrails([
    ["System Rules", readTrimmed(path.join(DATA_ROOT, "CONFIG", "global-guardrails.md"))],
    ["Evolve Rules", readTrimmed(path.join(cwd, "guardrails.md"))],
  ]);
  const progress = fs.existsSync(config.progressPath)
    ? fs.readFileSync(config.progressPath, "utf-8")
    : "(no progress yet)";

  const lastEntry = state.history.length > 0
    ? state.history[state.history.length - 1]
    : null;
  const lastEvalMessage = lastEntry
    ? `Score: ${lastEntry.score} (${lastEntry.kept ? "kept" : "reverted"}). ${lastEntry.message}`
    : "(first iteration -- no prior evaluation)";

  template = template
    .replace(/\{\{ITERATION}}/g, String(iteration))
    .replace(/\{\{MAX_ITERATIONS}}/g, String(config.maxIterations))
    .replace(/\{\{GOAL}}/g, spec.goal)
    .replace(/\{\{VERIFY_COMMAND}}/g, spec.verification)
    .replace(/\{\{BEST_SCORE}}/g, String(state.bestScore))
    .replace(/\{\{LAST_EVAL_MESSAGE}}/g, lastEvalMessage)
    .replace(/\{\{CONSTRAINTS}}/g, spec.constraints ? `## Constraints\n\n${spec.constraints}` : "")
    .replace(/\{\{CONTEXT}}/g, spec.context ? `## Context\n\n${spec.context}` : "")
    .replace(/\{\{GUARDRAILS}}/g, guardrails)
    .replace(/\{\{VERIFY_EDITS}}/g, buildVerifyEditsBlock(config.verifyEdits))
    .replace(/\{\{PROGRESS}}/g, progress);

  return template;
}

export async function runEvolveLoop(config: EvolveConfig): Promise<void> {
  if (!fs.existsSync(config.evolvePath)) {
    console.error(`[EVOLVE] Evolve file not found: ${config.evolvePath}`);
    process.exit(1);
  }
  if (!fs.existsSync(config.promptPath)) {
    console.error(`[EVOLVE] Prompt template not found: ${config.promptPath}`);
    process.exit(1);
  }
  if (!(await config.agent.isAvailable())) {
    console.error(`[EVOLVE] Agent "${config.agent.name}" is not available.`);
    process.exit(1);
  }

  const spec = parseEvolveSpec(config.evolvePath);
  const cwd = path.dirname(path.resolve(config.evolvePath));
  const statePath = path.join(cwd, "evolve-state.json");

  let state: EvolveState = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, "utf-8"))
    : { bestScore: 0, iterations: 0, maxIterations: config.maxIterations, history: [] };

  initProgressFile(config.progressPath);
  await ensureGitRepo(cwd);

  // Auto-register with dashboard
  const loopConfigPath = path.join(cwd, "ralph-loop.json");
  if (!fs.existsSync(loopConfigPath)) {
    const loopsDir = path.join(DATA_ROOT, "CONFIG", "ralph-loops");
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const loopConfig = {
      id,
      name: spec.goal.slice(0, 80),
      mode: "evolve" as const,
      status: "running" as const,
      agent: config.agent.name,
      directory: cwd.replace(/\\/g, "/"),
      evolveFile: path.basename(config.evolvePath),
      progressFile: path.basename(config.progressPath),
      maxIterations: config.maxIterations,
      stuckThreshold: config.stuckThreshold,
      createdAt: new Date().toISOString(),
      lastRunAt: new Date().toISOString(),
      pid: process.pid,
    };
    fs.writeFileSync(loopConfigPath, JSON.stringify(loopConfig, null, 2), "utf-8");
    if (fs.existsSync(loopsDir)) {
      fs.writeFileSync(
        path.join(loopsDir, `${id}.json`),
        JSON.stringify({ id, directory: loopConfig.directory }, null, 2),
        "utf-8"
      );
    }
    console.log(`[EVOLVE] Auto-registered with dashboard (id: ${id})`);
  }

  // Clean up stale STUCK file
  const stuckPath = path.join(cwd, "STUCK");
  if (fs.existsSync(stuckPath)) {
    fs.unlinkSync(stuckPath);
    console.log("[EVOLVE] Removed stale STUCK file from previous run.");
  }

  // Run initial evaluation to establish baseline
  if (state.history.length === 0) {
    console.log("[EVOLVE] Running initial evaluation to establish baseline...");
    const baseline = await runEvaluator(spec.verification, cwd);
    state.bestScore = baseline.score;
    await gitTag(cwd, "evolve-best-baseline");
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");
    console.log(`[EVOLVE] Baseline score: ${baseline.score} -- ${baseline.message}`);
  }

  const startIter = state.history.length + 1;

  printBanner([
    " Evolve Loop Runner",
    ` Goal: ${spec.goal.slice(0, 60)}${spec.goal.length > 60 ? "..." : ""}`,
    ` Agent: ${config.agent.name}`,
    ` Evaluator: ${spec.verification}`,
    ` Iterations: ${startIter - 1} done, max ${config.maxIterations}`,
    ` Best Score: ${state.bestScore}`,
  ]);
  console.log("");

  for (let i = startIter; i <= config.maxIterations; i++) {
    // Check for STOP file
    if (fs.existsSync(path.join(cwd, "STOP"))) {
      console.log("[EVOLVE] STOP file detected. Halting gracefully.");
      break;
    }

    // Circuit breaker: N consecutive non-improving iterations
    let flatRun = 0;
    for (let j = state.history.length - 1; j >= 0; j--) {
      if (!state.history[j].kept) flatRun++; else break;
    }
    if (flatRun >= config.stuckThreshold) {
      fs.writeFileSync(
        stuckPath,
        `Paused at iteration ${i}: ${flatRun} consecutive iterations with no improvement.\n` +
        `Best score: ${state.bestScore}. Review workspace, adjust evolve.md, then delete this file to resume.`,
        "utf-8"
      );
      console.error(`[EVOLVE] No improvement for ${config.stuckThreshold} consecutive iterations. STUCK file written. Halting.`);
      break;
    }

    const prompt = buildEvolvePrompt(config, spec, state, i);
    if (config.dryRun) { console.log(prompt); return; }

    console.log("---------------------------------------------------------------");
    console.log(` Evolve Iteration ${i} of ${config.maxIterations}`);
    console.log(` Best Score: ${state.bestScore}`);
    console.log("---------------------------------------------------------------");

    // 1. Run the agent iteration
    const iterStart = Date.now();
    let result;
    try {
      result = await config.agent.execute({
        prompt,
        cwd,
        timeout: config.timeoutMs,
        onOutput: config.verbose ? (chunk: string) => process.stdout.write(chunk) : undefined,
        modelSpec: config.modelSpec,
      });
    } catch (err) {
      console.error(`[EVOLVE] Iteration ${i} error:`, err);
      result = { output: String(err), exitCode: 1, durationMs: Date.now() - iterStart };
    }

    // Checkpoint before evaluation (so we can revert)
    await gitCheckpoint(cwd, i, result.exitCode);

    // 2. Run external evaluator
    console.log("[EVOLVE] Running evaluator...");
    const evalResult = await runEvaluator(spec.verification, cwd);
    const durationMs = Date.now() - iterStart;

    // 3. Ratchet: keep or revert
    const prevBest = state.bestScore;
    const kept = evalResult.score > prevBest;
    if (kept) {
      state.bestScore = evalResult.score;
      await gitTag(cwd, `evolve-best-${i}`);
      console.log(
        `\n[EVOLVE] Iteration ${i}: score ${evalResult.score} > ${prevBest} ` +
        `-- KEPT (+${(evalResult.score - prevBest).toFixed(1)}) in ${Math.round(durationMs / 1000)}s`
      );
    } else {
      // Revert to last known best state
      const lastBestTag = findLastBestTag(state);
      await gitRevertToTag(cwd, lastBestTag);
      console.log(
        `\n[EVOLVE] Iteration ${i}: score ${evalResult.score} <= ${state.bestScore} ` +
        `-- REVERTED in ${Math.round(durationMs / 1000)}s`
      );
    }

    state.history.push({
      iteration: i,
      score: evalResult.score,
      kept,
      duration: Math.round(durationMs / 1000),
      message: evalResult.message,
    });
    state.iterations = state.history.length;
    state.maxIterations = config.maxIterations;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");

    // Check if evaluator says we passed
    if (evalResult.passed && kept) {
      console.log("");
      printBanner([
        " Evolve Loop COMPLETE",
        ` Score: ${state.bestScore}`,
        ` Iterations: ${i}`,
        ` Message: ${evalResult.message}`,
      ]);
      return;
    }

    if (i < config.maxIterations) {
      await sleep(config.delayMs);
    }
  }

  console.log("");
  printBanner([`Evolve Loop: max iterations reached (${config.maxIterations})`]);
  console.log(`Best score: ${state.bestScore}`);
  process.exit(1);
}

function findLastBestTag(state: EvolveState): string {
  for (let i = state.history.length - 1; i >= 0; i--) {
    if (state.history[i].kept) {
      return `evolve-best-${state.history[i].iteration}`;
    }
  }
  return "evolve-best-baseline";
}
