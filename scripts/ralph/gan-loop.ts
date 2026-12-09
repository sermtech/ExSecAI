/**
 * GAN Loop - Generative-Adversarial Ralph mode
 *
 * Implements Anthropic's "full-stack V1" GAN harness pattern on top of PRD mode.
 *
 * Per-story cadence:
 *   1. parsePrd -> findNextStory
 *   2. PLANNER: if story has 0 checkboxes, decompose into 2-10 concrete checkboxes
 *   3. GENERATOR: full coding session (same as PRD mode)
 *   4. CRITIC: read-only session with restricted tools, emits JSON verdict
 *      - passed: true  -> recordSuccess + git checkpoint
 *      - passed: false -> reopen checkboxes + inject findings + recordFailure (3-strike)
 *      - passed: null  -> critic-uncertain path (separate counter, STUCK-CRITIC on overflow)
 *
 * No git ratchet / auto-revert -- that is Evolve mode's property.
 */

import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

import {
  parsePrd, findNextStory, parsePrdDefaults, resolveStoryRuntime,
  classifyModelSpec, readPiModelRegistry,
  formatPrdSummary, isAllComplete, initProgressFile, printBanner, sleep,
  gitCheckpoint, ensureGitRepo, spawnAndCapture, directiveErrors, renderPrdForPrompt,
  type PrdStory, type PrdDefaults,
} from "./ralph.js";
import { isBlocked, recordFailure, recordSuccess, getBlockedStories } from "./ralph-state.js";
import {
  runCritic, reopenStoryCheckboxes, persistCritique, persistPassedVerdict, writeStuckCritic,
  getCriticUncertainCount, recordCriticUncertain, resetCriticUncertain,
  storyLineRange,
  type RunCriticOpts,
} from "./critic.js";
import { runPlanner } from "./planner.js";
import { getEffectiveOverride } from "./overrides.js";
import { getRuntime } from "./runtime.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "../..");

// ---------------------------------------------------------------------------
// Extended config type for GAN mode
// ---------------------------------------------------------------------------

export interface GanConfig {
  prdPath: string;
  promptPath: string;
  progressPath: string;
  maxIterations: number;
  timeoutMs: number;
  delayMs: number;
  dryRun: boolean;
  verbose: boolean;
  verifyEdits: boolean;
  modelSpec?: string;
  runtime: "pi" | "claude-code";
  criticEnabled: boolean;
  stuckThreshold: number;
  noGit: boolean;
}

// ---------------------------------------------------------------------------
// Per-story runtime, translated into GAN's own seam
// ---------------------------------------------------------------------------

/**
 * GAN drives its generator through `RalphRuntime` (pi | claude-code), not the
 * `AgentAdapter` the other modes use, so a story's harness has to be mapped
 * into that vocabulary. `generic` has no RalphRuntime and is refused rather
 * than silently downgraded to pi.
 */
function ganRuntimeName(harness: string, storyId: string): "pi" | "claude-code" {
  if (harness === "pi") return "pi";
  if (harness === "claude") return "claude-code";
  throw new Error(
    `${storyId}: harness "${harness}" is not available in GAN mode. Use pi or claude-code.`
  );
}

/** The generator's harness and model for one story. */
function ganStoryRuntime(
  story: PrdStory,
  prdDefaults: PrdDefaults,
  config: GanConfig,
): { runtime: "pi" | "claude-code"; model?: string } {
  const resolved = resolveStoryRuntime(story, prdDefaults, {
    model: config.modelSpec,
    harness: config.runtime,
  });
  return { runtime: ganRuntimeName(resolved.harness, story.id), model: resolved.model };
}

// ---------------------------------------------------------------------------
// PRD rubric + verification parsing (extends parsePrd)
// ---------------------------------------------------------------------------

interface PrdMeta {
  rubric: string;
  verificationCommands: string[];
  stories: PrdStory[];
}

function parsePrdMeta(prdPath: string): PrdMeta {
  const raw = fs.readFileSync(prdPath, "utf-8");
  const stories = parsePrd(raw);

  // Also extend story objects with Critic: field
  const lines = raw.replace(/\r\n|\r/g, "\n").split("\n");
  for (const story of stories) {
    const [startLine, endLine] = storyLineRange(lines, story);
    for (let i = startLine; i < endLine; i++) {
      const m = lines[i].match(/^Critic:\s+(.+)$/i);
      if (m) { (story as any).critic = m[1].trim(); break; }
    }
  }

  // ## Rubric section
  const rubricMatch = raw.match(/##\s+Rubric\s*\n([\s\S]*?)(?=\n##\s|$)/);
  const rubricRaw = rubricMatch ? rubricMatch[1].trim() : "";

  // Verification commands (under ## Rubric or standalone ## Verification)
  const verLines: string[] = [];
  const verSection = raw.match(/(?:## Rubric[\s\S]*?|## Verification\s*\n)(Verification:\s*\n([\s\S]*?)(?=\n##\s|$))/i);
  if (verSection) {
    for (const line of verSection[2].split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("-")) verLines.push(trimmed.slice(1).trim());
    }
  }

  return { rubric: rubricRaw, verificationCommands: verLines, stories };
}

// ---------------------------------------------------------------------------
// Prompt building for GAN generator (extends PRD prompt with {{LAST_CRITIQUE}})
// ---------------------------------------------------------------------------

/** Exported for testing: {{PRD}} must use the same current-story view as PRD mode. */
export function buildGanGeneratorPrompt(
  config: GanConfig,
  iteration: number,
  story: PrdStory,
): string {
  const template = fs.readFileSync(config.promptPath, "utf-8");
  const prdContent = fs.readFileSync(config.prdPath, "utf-8");
  const ganDir = path.dirname(path.resolve(config.prdPath));

  const progressContent = fs.existsSync(config.progressPath)
    ? fs.readFileSync(config.progressPath, "utf-8")
    : "# Progress Log\nNo previous iterations.\n";

  const steeringPath = path.join(ganDir, "steering.md");
  let steeringContent = "";
  if (fs.existsSync(steeringPath)) {
    const raw = fs.readFileSync(steeringPath, "utf-8").trim();
    if (raw) steeringContent = "## Steering Directives (PRIORITY)\n\n" + raw;
  }

  const lastCritiquePath = path.join(ganDir, ".last-critique.md");
  const lastCritique = fs.existsSync(lastCritiquePath)
    ? fs.readFileSync(lastCritiquePath, "utf-8")
    : "";

  const lastCritiqueBlock = lastCritique
    ? `## Previous Critic Feedback (MUST address before marking checkboxes complete)\n\n${lastCritique}`
    : "";

  const stories = parsePrd(prdContent);
  const summary = formatPrdSummary(stories);
  const prdFilename = path.basename(config.prdPath);

  const verifyEditsBlock = config.verifyEdits
    ? `\n## Self-Verification Rule\nAfter every file edit, immediately verify the change with an appropriate command before continuing.\n`
    : "";

  const prdView = renderPrdForPrompt(prdContent, story.id, prdFilename);

  return template
    // A function replacement: a "$&" or "$1" in PRD text must stay literal.
    .replace(/\{\{PRD\}\}/g, () => prdView)
    .replace(/\{\{PROGRESS\}\}/g, progressContent)
    .replace(/\{\{ITERATION\}\}/g, String(iteration))
    .replace(/\{\{MAX_ITERATIONS\}\}/g, String(config.maxIterations))
    .replace(/\{\{SUMMARY\}\}/g, summary)
    .replace(/\{\{STEERING\}\}/g, steeringContent)
    .replace(/\{\{GUARDRAILS\}\}/g, "")
    .replace(/\{\{VERIFY_EDITS\}\}/g, verifyEditsBlock)
    .replace(/\{\{PRD_FILENAME\}\}/g, prdFilename)
    .replace(/\{\{NEXT_STORY\}\}/g, `${story.id}: ${story.title}`)
    .replace(/\{\{LAST_CRITIQUE\}\}/g, lastCritiqueBlock);
}

// ---------------------------------------------------------------------------
// Git diff guard (verify critic cannot have written files)
// ---------------------------------------------------------------------------

async function assertNoCriticEdits(cwd: string): Promise<void> {
  const result = await spawnAndCapture("git", ["diff", "--name-only"], cwd, 10_000);
  const changed = result.output.trim();
  if (changed) {
    console.warn(`[GAN-CRITIC] WARNING: git diff shows changed files after critic run: ${changed}`);
    console.warn("[GAN-CRITIC] Critic may have violated the no-edit constraint.");
  }
}

// ---------------------------------------------------------------------------
// Shared loop helpers
// ---------------------------------------------------------------------------

function exitIfAllBlocked(stories: PrdStory[], statePath: string): void {
  const allBlocked = stories.filter(s => !s.complete).every(s => isBlocked(statePath, s.id));
  if (allBlocked) {
    console.error("[GAN] ALL incomplete stories are BLOCKED. Loop is STUCK.");
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Main GAN loop
// ---------------------------------------------------------------------------

export async function runGanLoop(config: GanConfig): Promise<void> {
  const startTime = Date.now();
  const ganDir = path.dirname(path.resolve(config.prdPath));
  const statePath = path.join(ganDir, "ralph-state.json");
  const criticStatePath = path.join(ganDir, "critic-state.json");
  const criticPromptPath = path.join(SCRIPT_DIR, "CRITIC-PROMPT.md");
  const plannerPromptPath = path.join(SCRIPT_DIR, "PLANNER-PROMPT.md");

  const requiredFiles: Array<[string, string]> = [
    ["PRD file", config.prdPath],
    ["Prompt template", config.promptPath],
    ["Critic prompt", criticPromptPath],
    ["Planner prompt", plannerPromptPath],
  ];
  for (const [label, file] of requiredFiles) {
    if (!fs.existsSync(file)) {
      console.error(`[GAN] ${label} not found: ${file}`);
      process.exit(1);
    }
  }

  // Validate initial stories
  const { stories: initialStories } = parsePrdMeta(config.prdPath);
  if (initialStories.length === 0) {
    console.error("[GAN] PRD has no parseable stories. Expected format: ### US-XXX: Title [Priority: N]");
    process.exit(1);
  }

  const directiveProblems = directiveErrors(fs.readFileSync(config.prdPath, "utf-8"));
  if (directiveProblems.length > 0) {
    console.error(`[GAN] ERROR: ${directiveProblems.length} PRD directive problem(s). Each would deadlock a story or skip its judge:`);
    for (const problem of directiveProblems) console.error(`  ${problem}`);
    process.exit(1);
  }

  if (isAllComplete(initialStories)) {
    console.log("[GAN] All stories already complete. Nothing to do.");
    return;
  }

  if (!config.noGit) await ensureGitRepo(ganDir);
  initProgressFile(config.progressPath);

  // Resolve every story's runtime up front so a bad harness fails before the
  // first generator session rather than partway through the run.
  const prdDefaults = parsePrdDefaults(fs.readFileSync(config.prdPath, "utf-8"));
  for (const story of initialStories) {
    try {
      ganStoryRuntime(story, prdDefaults, config);
    } catch (err) {
      console.error(`[GAN] ${(err as Error).message}`);
      process.exit(1);
    }
  }

  printBanner([
    " GAN Loop (Generative-Adversarial Ralph)",
    ` PRD: ${config.prdPath}`,
    // "(default)" because a story's own Harness: line overrides it -- a banner
    // naming a runtime the run does not use is worse than one saying nothing.
    ` Runtime (default): ${config.runtime}`,
    ` Critic: ${config.criticEnabled ? "enabled" : "disabled"}`,
    ` Max Iterations: ${config.maxIterations}`,
    ` Timeout: ${config.timeoutMs}ms per iteration`,
  ]);
  console.log(formatPrdSummary(initialStories));
  console.log("");

  if (config.dryRun) {
    const declaredPi = await readPiModelRegistry();
    console.log("\n[DRY RUN] Story runtime resolution:\n");
    for (const s of initialStories) {
      const gan = ganStoryRuntime(s, prdDefaults, config);
      // Classified on the RALPH harness, because that is the vocabulary
      // classifyModelSpec reasons about; gan.runtime is the same choice
      // spelled the way getRuntime wants it.
      const ralphHarness = resolveStoryRuntime(s, prdDefaults, {
        model: config.modelSpec, harness: config.runtime,
      }).harness;
      console.log(`  ${s.id}  runtime=${gan.runtime}`);
      console.log(`    model: ${classifyModelSpec(ralphHarness, gan.model, declaredPi)}`);
    }

    const dummyStory = findNextStory(initialStories, statePath);
    if (dummyStory) {
      console.log("\n[DRY RUN] Generator prompt that would be sent:\n");
      console.log(buildGanGeneratorPrompt(config, 1, dummyStory));
    }
    return;
  }

  for (let i = 1; i <= config.maxIterations; i++) {
    // -----------------------------------------------------------------------
    // 1. Parse PRD + find next story
    // -----------------------------------------------------------------------
    const { stories, rubric, verificationCommands } = parsePrdMeta(config.prdPath);
    const nextStory = findNextStory(stories, statePath);

    if (!nextStory) {
      const incompleteCount = stories.filter(s => !s.complete).length;
      if (incompleteCount > 0) {
        const blocked = getBlockedStories(statePath);
        console.error(`[GAN] ALL incomplete stories are BLOCKED (${blocked.join(", ")}). Loop is STUCK.`);
        process.exit(1);
      }
      console.log("[GAN] All stories complete!");
      printBanner([
        " GAN Loop COMPLETE",
        ` Finished in ${i - 1} iteration(s)`,
        ` Total time: ${Math.round((Date.now() - startTime) / 1000)}s`,
      ]);
      return;
    }

    // -----------------------------------------------------------------------
    // 2. Check for STUCK-CRITIC (human must resolve before resuming)
    // -----------------------------------------------------------------------
    const stuckCriticPath = path.join(ganDir, "STUCK-CRITIC.md");
    if (fs.existsSync(stuckCriticPath)) {
      console.error(`[GAN] STUCK-CRITIC.md exists. Resolve critic issue for ${nextStory.id} and delete STUCK-CRITIC.md to resume.`);
      process.exit(2);
    }

    console.log("---------------------------------------------------------------");
    console.log(` Iteration ${i} of ${config.maxIterations}`);
    console.log(` Story: ${nextStory.id}: ${nextStory.title}`);
    console.log("---------------------------------------------------------------");

    // -----------------------------------------------------------------------
    // 3. PLANNER: decompose if story has no checkboxes
    // -----------------------------------------------------------------------
    const storyHasCheckboxes = nextStory.checkboxes.length > 0;
    if (!storyHasCheckboxes) {
      console.log(`[GAN] Story ${nextStory.id} has no checkboxes -- running planner...`);
      const planResult = await runPlanner({
        story: nextStory,
        prdPath: config.prdPath,
        plannerPromptPath,
        cwd: ganDir,
        modelSpec: config.modelSpec,
        verbose: config.verbose,
      });
      if (!planResult.success) {
        console.warn(`[GAN] Planner failed for ${nextStory.id}: ${planResult.error}. Retrying next iteration.`);
        await sleep(config.delayMs);
        continue; // Does NOT count as a generator failure
      }
      // Re-parse after planner wrote checkboxes
    }

    // -----------------------------------------------------------------------
    // 4. GENERATOR
    // -----------------------------------------------------------------------
    const generatorPrompt = buildGanGeneratorPrompt(config, i, nextStory);
    const storyRuntime = ganStoryRuntime(nextStory, prdDefaults, config);
    const generator = getRuntime(storyRuntime.runtime, PROJECT_ROOT);
    console.log(
      `[GAN] Running generator (${storyRuntime.runtime}` +
      `, model: ${storyRuntime.model || "harness default"})...`
    );

    let generatorOutput = "";
    let generatorExitCode = 0;

    try {
      const genResult = await generator.runAgent({
        prompt: generatorPrompt,
        cwd: ganDir,
        timeoutMs: config.timeoutMs,
        onOutput: config.verbose ? (chunk) => process.stdout.write(chunk) : undefined,
        modelSpec: storyRuntime.model,
      });
      generatorOutput = genResult.output;
      generatorExitCode = genResult.exitCode;
      console.log(`[GAN] Generator finished in ${Math.round(genResult.durationMs / 1000)}s (exit: ${generatorExitCode})`);
    } catch (err) {
      console.error(`[GAN] Generator error for ${nextStory.id}:`, err);
      recordFailure(statePath, nextStory.id, i);
      await sleep(config.delayMs);
      continue;
    }

    // -----------------------------------------------------------------------
    // 5. Check if generator completed the story
    // -----------------------------------------------------------------------
    const { stories: storiesAfter } = parsePrdMeta(config.prdPath);
    const storyAfter = storiesAfter.find(s => s.id === nextStory.id);
    const generatorCompleted = storyAfter?.complete === true;

    if (!generatorCompleted) {
      console.log(`[GAN] Generator did not flip all checkboxes for ${nextStory.id}. Recording failure.`);
      recordFailure(statePath, nextStory.id, i);
      const blocked = getBlockedStories(statePath);
      if (blocked.length > 0) console.log(`[GAN] BLOCKED stories: ${blocked.join(", ")}`);
      exitIfAllBlocked(storiesAfter, statePath);
      if (!config.noGit) await gitCheckpoint(ganDir, i, 1);
      await sleep(config.delayMs);
      continue;
    }

    // -----------------------------------------------------------------------
    // 6. CRITIC
    // -----------------------------------------------------------------------
    const override = getEffectiveOverride(
      nextStory.id,
      (nextStory as any).critic,
      ganDir,
    );

    let autoPassReason: string | null = null;
    if (!config.criticEnabled) autoPassReason = "disabled";
    else if (override.action === "skip") autoPassReason = "skipped (override)";
    else if (override.action === "force-pass") autoPassReason = "force-passed (override)";

    if (autoPassReason) {
      console.log(`[GAN] Critic ${autoPassReason} for ${nextStory.id} -- auto-passing.`);
      recordSuccess(statePath, nextStory.id);
      resetCriticUncertain(criticStatePath, nextStory.id);
      if (!config.noGit) await gitCheckpoint(ganDir, i, 0);
      await sleep(config.delayMs);
      continue;
    }

    if (override.action === "force-fail") {
      const msg = override.message || "Forced failure by critic override";
      console.log(`[GAN] Critic force-failed for ${nextStory.id}: ${msg}`);
      const fakeVerdict = { passed: false as const, score: 0, findings: [{ severity: "high", msg }], summary: msg };
      reopenStoryCheckboxes(config.prdPath, nextStory);
      persistCritique(ganDir, nextStory.id, fakeVerdict);
      recordFailure(statePath, nextStory.id, i);
      if (!config.noGit) await gitCheckpoint(ganDir, i, 1);
      await sleep(config.delayMs);
      continue;
    }

    console.log(`[GAN] Running critic for ${nextStory.id}...`);

    const criticOpts: RunCriticOpts = {
      story: nextStory,
      prdPath: config.prdPath,
      criticPromptPath,
      cwd: ganDir,
      ganDir,
      modelSpec: config.modelSpec,
      verbose: config.verbose,
      rubric,
      verificationCommands,
    };

    const { verdict, transcript, isUncertain } = await runCritic(criticOpts);

    // Belt-and-suspenders: check that critic did not edit files
    if (!config.noGit) await assertNoCriticEdits(ganDir);

    // -----------------------------------------------------------------------
    // 7. Handle critic result
    // -----------------------------------------------------------------------
    if (isUncertain) {
      recordCriticUncertain(criticStatePath, nextStory.id, transcript);
      const uncertainCount = getCriticUncertainCount(criticStatePath, nextStory.id);
      console.log(`[GAN] Critic uncertain for ${nextStory.id} (${uncertainCount}/${config.stuckThreshold} attempts). Reason: ${verdict.uncertainReason || "unknown"}`);

      if (uncertainCount >= config.stuckThreshold) {
        writeStuckCritic(ganDir, nextStory.id, transcript, verdict.uncertainReason || "unknown");
        process.exit(2);
      }
      // Do NOT record generator failure -- retry critic on same story next iter
      if (!config.noGit) await gitCheckpoint(ganDir, i, 0);
      await sleep(config.delayMs);
      continue;
    }

    if (verdict.passed) {
      console.log(`[GAN] Critic PASSED for ${nextStory.id}. Story complete!`);
      recordSuccess(statePath, nextStory.id);
      persistPassedVerdict(ganDir, nextStory.id, verdict.score ?? null);
      resetCriticUncertain(criticStatePath, nextStory.id);
      if (!config.noGit) await gitCheckpoint(ganDir, i, 0);

      // Check if all stories are now complete
      const { stories: finalStories } = parsePrdMeta(config.prdPath);
      if (isAllComplete(finalStories)) {
        printBanner([
          " GAN Loop COMPLETE",
          ` Finished in ${i} iteration(s)`,
          ` Total time: ${Math.round((Date.now() - startTime) / 1000)}s`,
        ]);
        console.log(formatPrdSummary(finalStories));
        return;
      }
    } else {
      console.log(`[GAN] Critic FAILED for ${nextStory.id}. Score: ${verdict.score ?? "N/A"}. ${verdict.summary}`);
      reopenStoryCheckboxes(config.prdPath, nextStory);
      persistCritique(ganDir, nextStory.id, verdict);
      recordFailure(statePath, nextStory.id, i);
      resetCriticUncertain(criticStatePath, nextStory.id); // reset uncertain counter on real fail

      const blocked = getBlockedStories(statePath);
      if (blocked.length > 0) console.log(`[GAN] BLOCKED stories: ${blocked.join(", ")}`);

      const { stories: storiesCheck } = parsePrdMeta(config.prdPath);
      exitIfAllBlocked(storiesCheck, statePath);
      if (!config.noGit) await gitCheckpoint(ganDir, i, 1);
    }

    if (i < config.maxIterations) {
      await sleep(config.delayMs);
    }
  }

  console.log("");
  printBanner([
    ` GAN Loop reached max iterations (${config.maxIterations})`,
    ` Total time: ${Math.round((Date.now() - startTime) / 1000)}s`,
  ]);
  console.log(formatPrdSummary(parsePrdMeta(config.prdPath).stories));
  process.exit(1);
}
