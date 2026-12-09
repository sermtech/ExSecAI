#!/usr/bin/env npx tsx
/**
 * Ralph Loop Runner - Agent-Agnostic Autonomous Coding Loop
 *
 * A minimal, portable TypeScript implementation of the Ralph Wiggum Loop pattern.
 * Runs any AI coding agent in a loop with fresh context per iteration,
 * persisting state through Markdown PRD files and progress logs.
 *
 * Usage:
 *   npx tsx scripts/ralph/ralph.ts [options]
 *
 * Options:
 *   --agent <name>        Agent adapter: pi | claude | generic (default: pi)
 *   --prd <path>          Path to PRD markdown file (required)
 *   --prompt <path>       Path to prompt template (default: scripts/ralph/PROMPT.md)
 *   --progress <path>     Path to progress file (default: progress.md next to PRD)
 *   --max-iterations <n>  Maximum loop iterations (default: 50)
 *   --timeout <ms>        Per-iteration timeout in ms (default: 3600000 = 60min)
 *   --delay <ms>          Delay between iterations in ms (default: 2000)
 *   --generic-cmd <cmd>   Command for generic adapter (e.g. "codex exec --full-auto")
 *   --dry-run             Print the prompt that would be sent, then exit
 *   --verbose             Print detailed iteration info
 *
 * Completion Detection:
 *   The loop exits when the agent outputs <promise>COMPLETE</promise>
 *   or when all PRD checkboxes are marked [x].
 */

import { spawn, execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { isBlocked, recordFailure, recordSuccess, getBlockedStories } from "./ralph-state.js";
import { buildVerifyPrompt, parseCriterionJudgeResponse, type JudgeResult } from "./llm-judge.js";
import { reopenStoryCheckboxes } from "./critic.js";
import { buildProgressMemory, isRunnerArtifact } from "./progress-memory.js";
import { ensureDevinMemory, recordIteration, applyDevinBlock, prdHandoffFields, gitHead, filesChangedSince } from "./devin-memory.js";
import { writeLaunchers, writePidFile, teeOutputTo, launchDetached, winQuote, LOG_FILE } from "./launchers.js";
import { resolveDataRoot } from "../core/data-root.js";
import { safeSpawn } from "../core/spawn-utils.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// CODE_ROOT (repo: node_modules, .pi skills, SDK infra) vs DATA_ROOT (ExSecAI
// instance CONFIG/MEMORY/guardrails, from EXSECAI_DATA_DIR when spawned).
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "../..");
const DATA_ROOT = resolveDataRoot({ codeRoot: PROJECT_ROOT });

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ExecuteOptions {
  prompt: string;
  cwd: string;
  timeout: number;
  onOutput?: (chunk: string) => void;
  modelSpec?: string;
  /** "read-only" restricts an iteration to reading: the recon pass and the
   * independent completion verifier, which must not be able to write.
   * Enforced by PiAdapter (SDK readOnlyTools) and ClaudeAdapter
   * (--allowedTools, no --dangerously-skip-permissions). GenericAdapter
   * still ignores it -- its command is whatever you passed. */
  toolMode?: "coding" | "read-only";
  /** Thinking level for this call. Absent = the model's own default. Only
   * PiAdapter applies it (SDK `thinkingLevel`); the others have no such knob. */
  thinking?: ThinkingLevel;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** The `thinkingLevel` field of the generated Pi runner, or "" to keep the model's default. */
export function piRunnerThinkingExpr(thinking: ThinkingLevel | undefined): string {
  return thinking ? `thinkingLevel: ${JSON.stringify(thinking)},` : "";
}

/**
 * The JS expression the generated Pi runner uses for its `tools:` field.
 * Read-only recon gets the SDK's readOnlyTools (no coding tools, no subagent);
 * coding mode preserves the prior behavior. Pure and exported for testing.
 */
export function piRunnerToolsExpr(
  toolMode: "coding" | "read-only" | undefined,
  subagentsEnabled: boolean,
): string {
  if (toolMode === "read-only") return "readOnlyTools";
  return subagentsEnabled ? "[...codingTools, _spawnSubagentTool]" : "codingTools";
}

interface ExecuteResult {
  output: string;
  exitCode: number;
  durationMs: number;
}

interface AgentAdapter {
  name: string;
  isAvailable(): Promise<boolean>;
  execute(options: ExecuteOptions): Promise<ExecuteResult>;
}

interface RalphConfig {
  agent: AgentAdapter;
  /**
   * The `--agent` name behind `agent`, kept as a raw string because
   * `agent.name` is `generic(<cmd>)` for the generic adapter. It is the bottom
   * tier of the per-story harness cascade.
   *
   * OPTIONAL, and absent means `pi` -- the same default `--agent` carries.
   * Callers that build a config literal (the wiring tests, the workflow
   * generator) predate this field and must keep resolving to today's harness.
   */
  harness?: string;
  /** `--generic-cmd`, needed to build a generic adapter for a story mid-loop. */
  genericCmd?: string;
  prdPath: string;
  promptPath: string;
  progressPath: string;
  maxIterations: number;
  timeoutMs: number;
  delayMs: number;
  completionSignal: string;
  dryRun: boolean;
  verbose: boolean;
  verifyEdits: boolean;
  modelSpec?: string;
  evolvePath?: string;
  goalPath?: string;
  judge?: boolean;
  workspacePath?: string;
  stuckThreshold: number;
  executionMode?: "autonomous" | "on-demand";
  noGit?: boolean;
  notifyOnItemComplete?: boolean;
  ganPath?: string;
  ganRuntime?: "pi" | "claude-code";
  noCritic?: boolean;
  /**
   * Optional role file whose CONTENT fills {{AGENT_PERSONA_CONTENT}}. Workflow
   * branches use this to give each branch its own persona; a template without
   * that placeholder is unaffected.
   */
  personaPath?: string;
  /**
   * Optional directory of shared input files, listed into {{CONTEXT_FILE_LIST}}
   * as paths the agent can actually open.
   */
  contextDir?: string;
  /**
   * Memory (devin-memory.ts): keep every iteration's transcript under
   * `.ralph-memory/`, append a runner-written record to progress.md each
   * iteration, and show the index in the prompt. PRD and goal mode only.
   * `parseArgs` turns it ON unless `--classic`; a config literal without the
   * field (tests, older callers) is off.
   */
  devin?: boolean;
}

interface IterationResult {
  iteration: number;
  output: string;
  exitCode: number;
  durationMs: number;
  isComplete: boolean;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printBanner(lines: string[]): void {
  console.log("===============================================================");
  for (const line of lines) {
    console.log(line);
  }
  console.log("===============================================================");
}

function readTrimmed(filePath: string): string {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf-8").trim() : "";
}

function assembleGuardrails(layers: Array<[string, string]>): string {
  const parts: string[] = [];
  for (const [label, content] of layers) {
    if (content) parts.push(`### ${label}\n\n${content}`);
  }
  return parts.length > 0
    ? "## Guardrails (DO NOT violate these)\n\n" + parts.join("\n\n")
    : "";
}

function buildVerifyEditsBlock(enabled: boolean): string {
  if (!enabled) return "";
  return `## Self-Verification Rule (MANDATORY)

After EVERY file edit or file creation, you MUST immediately verify the change before proceeding:

1. Choose the appropriate verification method:
   - JavaScript/TypeScript: \`node -e "..."\` or a temp .js/.ts script
   - Python: \`python -c "..."\` or a temp .py script
   - Shell/Config: run the relevant command to validate (e.g., \`jq . config.json\`, \`yamllint file.yml\`)
   - API/Server code: \`curl\` or a quick HTTP request
   - Build files: run the build/compile step
   - CSS/HTML: skip (not programmatically testable inline)
2. Run the verification with bash
3. Confirm the output matches expectations
4. If verification fails, fix the issue BEFORE moving on
5. Log each verification result briefly in your progress notes

Skip verification only for trivial changes (comments, formatting, documentation).`;
}

// ---------------------------------------------------------------------------
// Process Spawning
// ---------------------------------------------------------------------------

function killProcessTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // Best-effort: process may already be dead
  }
}

function spawnAndCapture(
  cmd: string,
  args: string[],
  cwd: string,
  timeout: number,
  onOutput?: (chunk: string) => void,
  stdin?: string
): Promise<ExecuteResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const proc = safeSpawn(cmd, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONLEGACYWINDOWSSTDIO: "utf-8",
      },
    });

    let output = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (proc.pid) {
        killProcessTree(proc.pid);
      } else {
        proc.kill();
      }
    }, timeout);

    function onData(data: Buffer): void {
      const chunk = data.toString("utf-8");
      output += chunk;
      onOutput?.(chunk);
    }

    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);

    if (stdin && proc.stdin) {
      proc.stdin.write(stdin);
      proc.stdin.end();
    }

    proc.on("close", (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - start;
      if (timedOut) {
        resolve({ output: output + "\n[RALPH] Iteration timed out.", exitCode: 124, durationMs });
      } else {
        resolve({ output, exitCode: code ?? 1, durationMs });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ---------------------------------------------------------------------------
// Git helpers (project-level repos)
// ---------------------------------------------------------------------------

const GIT_TIMEOUT_MS = 10_000;

/** Best-effort checkpoint: commit all changes + tag with iteration number. */
async function gitCheckpoint(cwd: string, iteration: number, exitCode: number): Promise<void> {
  try {
    await spawnAndCapture("git", ["add", "-A"], cwd, GIT_TIMEOUT_MS);
    await spawnAndCapture("git", [
      "commit", "--allow-empty", "-m",
      `ralph checkpoint: iteration ${iteration} (exit: ${exitCode})`
    ], cwd, GIT_TIMEOUT_MS);
  } catch {
    return; // commit failed, skip tag
  }
  try {
    await spawnAndCapture("git", ["tag", "-f", `iter-${iteration}`], cwd, GIT_TIMEOUT_MS);
  } catch {
    // tag failed but commit succeeded -- not critical
  }
  console.log(`[RALPH] Git checkpoint created: iter-${iteration}`);
}

/** If the project directory has no .git, initialise one with a sensible .gitignore. */
async function ensureGitRepo(cwd: string): Promise<void> {
  if (fs.existsSync(path.join(cwd, ".git"))) return;
  console.log("[RALPH] No .git found -- initializing project git repo...");
  try {
    await spawnAndCapture("git", ["init"], cwd, GIT_TIMEOUT_MS);
    const gitignorePath = path.join(cwd, ".gitignore");
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(gitignorePath, "node_modules\ndist\n*.log\n.ralph-pi-runner.mjs\n");
    }
    await spawnAndCapture("git", ["add", "-A"], cwd, GIT_TIMEOUT_MS);
    await spawnAndCapture("git", ["commit", "-m", "ralph: initial project setup"], cwd, GIT_TIMEOUT_MS);
    console.log("[RALPH] Git repo initialized with initial commit.");
  } catch {
    console.warn("[RALPH] Failed to initialize git repo -- continuing without checkpoints.");
  }
}

// ---------------------------------------------------------------------------
// Agent Adapters
// ---------------------------------------------------------------------------

/** Pi Coding Agent SDK adapter - uses @mariozechner/pi-coding-agent */
async function isCommandAvailable(cmd: string): Promise<boolean> {
  try {
    const result = await spawnAndCapture(cmd, ["--version"], ".", 10000);
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

class PiAdapter implements AgentAdapter {
  name = "pi";
  private readonly pkgPath = path.join(PROJECT_ROOT, "node_modules", "@mariozechner", "pi-coding-agent");

  async isAvailable(): Promise<boolean> {
    return fs.existsSync(this.pkgPath);
  }

  async execute(options: ExecuteOptions): Promise<ExecuteResult> {
    // Read package.json to resolve the ESM entry point (Node ESM doesn't support directory imports)
    const piPkgJson = JSON.parse(fs.readFileSync(path.join(this.pkgPath, "package.json"), "utf-8"));
    const entryPoint = piPkgJson.exports?.["."]?.import || piPkgJson.main || "index.js";
    const piEntryFile = path.join(this.pkgPath, entryPoint);
    const piImportUrl = "file:///" + piEntryFile.replace(/\\/g, "/");

    // Read context profile for ralph -- bake bootstrap content into the generated script
    let ralphBootstrapContent = "";
    try {
      const settingsPath = path.join(DATA_ROOT, "CONFIG", "advanced-settings.json");
      if (fs.existsSync(settingsPath)) {
        const settings = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
        const profileName = settings.context_defaults?.ralph || "none";
        const profiles = settings.context_profiles || {};
        const profile = profiles[profileName];
        if (profile?.files?.length) {
          const parts: string[] = [];
          for (const f of profile.files) {
            const fullPath = path.join(DATA_ROOT, f);
            if (fs.existsSync(fullPath)) {
              parts.push(fs.readFileSync(fullPath, "utf-8").slice(0, 8000));
            }
          }
          if (parts.length > 0) {
            ralphBootstrapContent = "\n--- Bootstrap Context ---\n" + parts.join("\n\n---\n\n") + "\n--- End Bootstrap Context ---\n";
          }
        }
      }
    } catch { /* settings read is best-effort */ }

    let subagentsEnabled = false;
    let subagentsMax = 3;
    let subagentsMaxSteps = 15;
    try {
      const subSettingsPath = path.join(DATA_ROOT, "CONFIG", "advanced-settings.json");
      if (fs.existsSync(subSettingsPath)) {
        const s = JSON.parse(fs.readFileSync(subSettingsPath, "utf-8"));
        subagentsEnabled = s.subagents_enabled === true && s.subagents_in_ralph !== false;
        subagentsMax = s.subagents_max || 3;
        subagentsMaxSteps = s.subagents_max_steps || 15;
      }
    } catch { /* best-effort */ }

    let modelInit = "";
    let modelArg = "undefined";
    if (options.modelSpec) {
      const slash = options.modelSpec.indexOf("/");
      if (slash > 0) {
        const specProvider = options.modelSpec.slice(0, slash);
        const specModelId = options.modelSpec.slice(slash + 1);
        const agentDir = path.join(PROJECT_ROOT, "node_modules", "@mariozechner", "pi-coding-agent");
        const piPkgForAgent = JSON.parse(fs.readFileSync(path.join(agentDir, "package.json"), "utf-8"));
        const agentEntry = piPkgForAgent.exports?.["."]?.import || piPkgForAgent.main || "index.js";
        const agentEntryFile = path.join(agentDir, agentEntry);
        const agentImportUrl = "file:///" + agentEntryFile.replace(/\\/g, "/");
        const sdkImport = JSON.stringify(agentImportUrl) === JSON.stringify(piImportUrl)
          ? piImportUrl
          : agentImportUrl;
        modelInit = `
import { ModelRegistry, AuthStorage, SettingsManager, DefaultResourceLoader, getAgentDir } from ${JSON.stringify(sdkImport)};
import { join as _join } from 'path';
const _agentDir = getAgentDir();
const _auth = AuthStorage.create(_join(_agentDir, 'auth.json'));
const _reg = new ModelRegistry(_auth, _join(_agentDir, 'models.json'));
const _settings = SettingsManager.create(${JSON.stringify(PROJECT_ROOT)}, _agentDir);
const _bootstrapCtx = ${JSON.stringify(ralphBootstrapContent)};
const _loader = new DefaultResourceLoader({ cwd: ${JSON.stringify(PROJECT_ROOT)}, agentDir: _agentDir, settingsManager: _settings, appendSystemPromptOverride: (base) => _bootstrapCtx ? [...base, _bootstrapCtx] : [] });
await _loader.reload();
const _ext = _loader.getExtensions();
const _provRegs = _ext.runtime?.pendingProviderRegistrations || [];
for (const { name, config } of _provRegs) {
  _reg.registerProvider(name, config);
}
const _model = _reg.find(${JSON.stringify(specProvider)}, ${JSON.stringify(specModelId)});
if (!_model) {
  process.stderr.write('ERROR: Model ' + ${JSON.stringify(specProvider)} + '/' + ${JSON.stringify(specModelId)} + ' not found in registry (including extensions). Aborting.\\n');
  process.exit(1);
}
`;
        modelArg = "_model";
      }
    }

    const subagentBlock = subagentsEnabled ? `
import { Type as _Type } from '@sinclair/typebox';
let _subagentCount = 0;
const _spawnSubagentTool = {
  name: 'spawn_subagent',
  label: 'Spawn Sub-agent',
  description: 'Spawns a sub-agent to perform a specific sub-task autonomously. The sub-agent gets its own session with coding tools and runs independently.',
  parameters: _Type.Object({
    goal: _Type.String({ description: 'The specific goal for the sub-agent.' }),
    context: _Type.String({ description: 'Relevant context or information for the sub-agent.' }),
  }),
  execute: async (_toolCallId, _params) => {
    if (_subagentCount >= ${subagentsMax}) {
      return { content: [{ type: 'text', text: 'Error: Maximum sub-agents (${subagentsMax}) reached.' }], details: {} };
    }
    _subagentCount++;
    const _subId = 'ralph-sub-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    process.stderr.write('[Ralph] Spawning subagent ' + _subId + ': ' + _params.goal + '\\n');
    try {
      const _subServices = await createAgentSessionServices({
        cwd: _cwd,
        agentDir: _agentDirVal,
        ${modelArg !== "undefined" ? `authStorage: _auth, modelRegistry: _reg, settingsManager: _settings,` : ""}
      });
      const _subSm = SessionManager.create(_cwd);
      const _subResult = await createAgentSessionFromServices({
        services: _subServices,
        sessionManager: _subSm,
        tools: codingTools,
        ${modelArg !== "undefined" ? `model: ${modelArg},` : ""}
      });
      const _subSession = _subResult.session;
      const _subPrompt = 'Goal: ' + _params.goal + '\\n\\nContext: ' + _params.context + '\\n\\nComplete this goal. Be concise in your final response.';
      let _subSteps = 0;
      _subSession.subscribe((_ev) => {
        if (_ev.type === 'turn_end') _subSteps++;
        if (_subSteps >= ${subagentsMaxSteps}) _subSession.abort();
      });
      const _subResponse = await _subSession.prompt(_subPrompt);
      const _subOutput = typeof _subResponse === 'string' ? _subResponse : JSON.stringify(_subResponse);
      process.stderr.write('[Ralph] Subagent ' + _subId + ' done (' + _subSteps + ' steps)\\n');
      return { content: [{ type: 'text', text: _subOutput.slice(0, 8000) }], details: {} };
    } catch (_subErr) {
      process.stderr.write('[Ralph] Subagent ' + _subId + ' error: ' + _subErr + '\\n');
      return { content: [{ type: 'text', text: 'Sub-agent error: ' + _subErr }], details: {} };
    }
  },
};
` : '';

    const runnerScript = `
${modelInit}
import { createWriteStream } from 'fs';
import { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, runPrintMode, codingTools, readOnlyTools, SessionManager${modelArg === "undefined" ? ", getAgentDir" : ""} } from ${JSON.stringify(piImportUrl)};
${subagentBlock}
const _traceStream = createWriteStream('trace.jsonl', { flags: 'w' });
const _cwd = process.cwd();
const _agentDirVal = ${modelArg !== "undefined" ? "_agentDir" : "getAgentDir()"};

// SDK 0.58.0 pattern: use createAgentSessionRuntime with factory
const _createRuntime = async ({ cwd, sessionManager, sessionStartEvent }) => {
  const _services = await createAgentSessionServices({
    cwd,
    agentDir: _agentDirVal,
    ${modelArg !== "undefined" ? `authStorage: _auth,
    modelRegistry: _reg,
    settingsManager: _settings,` : ""}
  });
  const _result = await createAgentSessionFromServices({
    services: _services,
    sessionManager,
    sessionStartEvent,
    tools: ${piRunnerToolsExpr(options.toolMode, subagentsEnabled)},
    ${modelArg !== "undefined" ? `model: ${modelArg},` : ""}
    ${piRunnerThinkingExpr(options.thinking)}
  });
  _result.session.subscribe((event) => {
    _traceStream.write(JSON.stringify(event) + '\\n');
  });
  return { ..._result, services: _services, diagnostics: _services.diagnostics };
};

const _runtime = await createAgentSessionRuntime(_createRuntime, {
  cwd: _cwd,
  agentDir: _agentDirVal,
  sessionManager: SessionManager.create(_cwd),
});

let _exitCode = 0;
try {
  await runPrintMode(_runtime, { mode: "text", initialMessage: ${JSON.stringify(options.prompt)} });
} catch (e) {
  process.stderr.write(String(e));
  _exitCode = 1;
} finally {
  await new Promise(r => _traceStream.end(r));
  process.exit(_exitCode);
}
`;
    const tmpFile = path.join(options.cwd, ".ralph-pi-runner.mjs");
    fs.writeFileSync(tmpFile, runnerScript, "utf-8");

    try {
      return await spawnAndCapture("node", [tmpFile], options.cwd, options.timeout, options.onOutput);
    } finally {
      try { fs.unlinkSync(tmpFile); } catch { /* temp file cleanup is best-effort */ }
    }
  }
}

/** Claude Code CLI adapter - uses `claude` command */
/**
 * The argv for a `claude -p` iteration. Pure and exported for testing.
 *
 * A "read-only" call is the independent completion verifier or the recon pass:
 * it must NOT be able to write, because a verifier that can edit the artifact,
 * the tests or the evaluator can make its own verdict true. Before this existed
 * ClaudeAdapter ignored toolMode entirely and every call ran with
 * --dangerously-skip-permissions.
 *
 * Probed against claude 2.1.219: --allowedTools "Read,Grep,Glob" WITHOUT
 * --dangerously-skip-permissions completes unattended (exit 0), reads fine, and
 * DECLINES a write without hanging -- the property an unattended loop needs.
 */
export function claudeArgsForToolMode(
  toolMode: "coding" | "read-only" | undefined,
  modelSpec: string | undefined,
): string[] {
  const args = toolMode === "read-only"
    ? ["-p", "--allowedTools", CLAUDE_READ_ONLY_TOOLS, "--verbose"]
    : ["-p", "--dangerously-skip-permissions", "--verbose"];
  if (modelSpec) {
    // Strip provider prefix (e.g. "anthropic/claude-opus-4-6" -> "claude-opus-4-6")
    const slash = modelSpec.indexOf("/");
    args.push("--model", slash > 0 ? modelSpec.slice(slash + 1) : modelSpec);
  }
  return args;
}

/** Read-only tool allowlist for Claude. Mirrors the Pi adapter's readOnlyTools. */
const CLAUDE_READ_ONLY_TOOLS = "Read,Grep,Glob";

class ClaudeAdapter implements AgentAdapter {
  name = "claude";

  async isAvailable(): Promise<boolean> {
    return isCommandAvailable("claude");
  }

  async execute(options: ExecuteOptions): Promise<ExecuteResult> {
    const args = claudeArgsForToolMode(options.toolMode, options.modelSpec);
    return spawnAndCapture(
      "claude",
      args,
      options.cwd,
      options.timeout,
      options.onOutput,
      options.prompt
    );
  }
}

/** Generic CLI adapter - wraps any agent that accepts prompt via stdin */
class GenericAdapter implements AgentAdapter {
  name: string;
  private command: string;
  private args: string[];

  constructor(fullCommand: string) {
    const parts = fullCommand.split(/\s+/);
    this.command = parts[0];
    this.args = parts.slice(1);
    this.name = `generic(${this.command})`;
  }

  async isAvailable(): Promise<boolean> {
    return isCommandAvailable(this.command);
  }

  async execute(options: ExecuteOptions): Promise<ExecuteResult> {
    return spawnAndCapture(
      this.command,
      this.args,
      options.cwd,
      options.timeout,
      options.onOutput,
      options.prompt
    );
  }
}

// ---------------------------------------------------------------------------
// Dry-run model diagnostics
// ---------------------------------------------------------------------------

/**
 * Flatten pi's `models.json` into the `provider/modelId` strings a `--model`
 * spec is written as. A model id containing its own slash is preserved whole --
 * pi splits a spec on the FIRST slash only, so `llama-swap/foo/bar` is one id
 * under one provider, not a nested path.
 *
 * Tolerant of shape on purpose: this feeds a DIAGNOSTIC, and a malformed
 * registry must degrade to "nothing declared", never throw inside --dry-run.
 */
export function parsePiModelIds(registry: unknown): Set<string> {
  const ids = new Set<string>();
  const providers = (registry as { providers?: Record<string, { models?: { id?: string }[] }> })?.providers;
  if (!providers || typeof providers !== "object") return ids;
  for (const [provider, entry] of Object.entries(providers)) {
    for (const model of entry?.models ?? []) {
      if (model?.id) ids.add(`${provider}/${model.id}`);
    }
  }
  return ids;
}

/**
 * One line describing what a story's model spec will actually do, for --dry-run.
 *
 * This exists because the provider prefix means DIFFERENT things per harness and
 * that is the trap the feature ships with:
 *   - pi     resolves `provider/id` against its registry and ABORTS if missing.
 *   - claude STRIPS the prefix and hands the bare id to the CLI, so `anthropic/`
 *            is decorative there and a pi-registry check would be nonsense.
 *   - generic IGNORES modelSpec completely -- GenericAdapter.execute never reads
 *            it -- so a Model: line on a generic story does nothing at all.
 *
 * A missing pi model is reported as a WARNING, never a verdict: extensions
 * register providers at runtime (`pendingProviderRegistrations`), so models.json
 * is a lower bound on what will resolve. Refusing on it would block valid runs.
 *
 * @param declaredPiModels null when models.json could not be read at all
 */
export function classifyModelSpec(
  harness: RalphHarness,
  model: string | undefined,
  declaredPiModels: Set<string> | null,
): string {
  if (!model) return "harness default (no model pinned)";

  if (harness === "generic") {
    return `"${model}" is IGNORED -- the generic adapter never passes a model to its command`;
  }

  if (harness === "claude") {
    const slash = model.indexOf("/");
    const bare = slash > 0 ? model.slice(slash + 1) : model;
    return `passed to the claude CLI as --model ${bare} (any provider prefix is stripped); not checkable from here`;
  }

  if (declaredPiModels === null) {
    return `"${model}" -- could not read pi's models.json, so it was not checked`;
  }
  if (declaredPiModels.has(model)) {
    return `"${model}" is declared in pi's registry`;
  }
  return `"${model}" is NOT in the pi registry's models.json -- the run aborts unless an extension provides it`;
}

/**
 * The `provider/modelId` strings pi's registry declares, or null if it could not
 * be read. Resolves the agent dir through the SDK's own `getAgentDir` rather
 * than guessing `~/.pi/agent`, and imports it DYNAMICALLY so a normal run never
 * pays for loading the SDK in the parent process.
 *
 * Returns null rather than throwing: this feeds a --dry-run diagnostic, and
 * `classifyModelSpec` reports "could not read" plainly instead of inventing a
 * verdict.
 */
export async function readPiModelRegistry(): Promise<Set<string> | null> {
  try {
    const pkgPath = path.join(PROJECT_ROOT, "node_modules", "@mariozechner", "pi-coding-agent");
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgPath, "package.json"), "utf-8"));
    const entry = pkg.exports?.["."]?.import || pkg.main || "index.js";
    const url = "file:///" + path.join(pkgPath, entry).replace(/\\/g, "/");
    const { getAgentDir } = await import(url);
    const modelsPath = path.join(getAgentDir(), "models.json");
    return parsePiModelIds(JSON.parse(fs.readFileSync(modelsPath, "utf-8")));
  } catch {
    return null;
  }
}

/**
 * Build the adapter for a harness name. The ONE construction site, called both
 * by parseArgs for the loop default and per-iteration once a story may pick its
 * own harness -- adapters are stateless, so building one per iteration is free.
 *
 * `generic` is refused without a command rather than degraded to pi: a story
 * cannot supply `--generic-cmd`, so a generic story is only legal in a loop that
 * was started with one.
 */
export function makeAdapter(harness: string, genericCmd?: string): AgentAdapter {
  const name = normalizeHarness(harness);
  if (name === "pi") return new PiAdapter();
  if (name === "claude") return new ClaudeAdapter();
  if (!genericCmd) {
    throw new Error('Harness "generic" requires --generic-cmd on the loop.');
  }
  return new GenericAdapter(genericCmd);
}

// ---------------------------------------------------------------------------
// PRD Parsing (Markdown Checkbox Format)
// ---------------------------------------------------------------------------

interface PrdCheckbox {
  line: number;
  checked: boolean;
  text: string;
}

interface PrdStory {
  id: string;
  title: string;
  priority: number;
  complete: boolean;
  lineStart: number;
  checkboxes: PrdCheckbox[];
  review?: string;
  /** Story-level `Model:` directive -- overrides the PRD default and --model. */
  model?: string;
  /** Story-level `Harness:` directive -- overrides the PRD default and --agent. */
  harness?: string;
}

/** PRD-level `## Defaults` section: the whole-PRD model/harness choice. */
interface PrdDefaults {
  model?: string;
  harness?: string;
  // Per-role overrides. Absent = the PRD runtime (Model:/Harness: above, else the CLI)
  // and the model's own thinking. See resolveRoleRuntime.
  judgeModel?: string;
  judgeHarness?: string;
  judgeThinking?: string;
  consolidationModel?: string;
  consolidationHarness?: string;
  consolidationThinking?: string;
}

function parsePrd(content: string): PrdStory[] {
  const lines = content.replace(/\r\n|\r/g, "\n").split("\n");
  const stories: PrdStory[] = [];
  let currentStory: PrdStory | null = null;
  /**
   * True once a `## ` heading has been passed while a story is still open.
   *
   * Directives (`Review:` / `Model:` / `Harness:`) stop being collected there,
   * because a `## ` heading starts a new DOCUMENT section and its lines are not
   * the story's. Without this a trailing `## Defaults` block was attributed to
   * the last story too, and since a later match overwrote an earlier one it beat
   * that story's own `Model:` -- the exact inverse of the documented precedence.
   *
   * Checkbox collection is deliberately NOT bounded by this. Ending a story's
   * checkboxes at a `## ` heading would flip a story with boxes in a trailing
   * section from incomplete to complete, which is a live behaviour change on
   * existing PRDs; this bug is about directives only.
   */
  let pastStorySection = false;

  for (let i = 0; i < lines.length; i++) {
    const storyMatch = lines[i].match(
      /^###\s+(US-[\w-]+):\s+(.+?)(?:\s+\[Priority:\s*(\d+)\])?\s*$/
    );
    if (storyMatch) {
      if (currentStory) {
        finalizeStory(currentStory);
        stories.push(currentStory);
      }
      currentStory = {
        id: storyMatch[1],
        title: storyMatch[2].trim(),
        priority: parseInt(storyMatch[3] || "5", 10),
        complete: false,
        lineStart: i,
        checkboxes: [],
      };
      pastStorySection = false;
      continue;
    }

    if (currentStory && /^##\s/.test(lines[i])) {
      pastStorySection = true;
    }

    if (currentStory) {
      const cbMatch = lines[i].match(/^(\s*)-\s+\[([ xX])\]\s+(.+)$/);
      if (cbMatch) {
        currentStory.checkboxes.push({
          line: i,
          checked: cbMatch[2].toLowerCase() === "x",
          text: cbMatch[3],
        });
      }
      // Directives belong to the story's OWN section only -- see pastStorySection.
      if (!pastStorySection) {
        // Parse Review field
        const reviewMatch = lines[i].match(/^Review:\s+(.+)$/i);
        if (reviewMatch) {
          currentStory.review = reviewMatch[1].trim();
        }
        // Per-story runtime directives. Anchored at line start like Review:, so
        // a `- [ ] Model: ...` checkbox is a checkbox and not a directive.
        const modelMatch = lines[i].match(/^Model:\s+(.+)$/i);
        if (modelMatch) {
          currentStory.model = modelMatch[1].trim();
        }
        const harnessMatch = lines[i].match(/^Harness:\s+(.+)$/i);
        if (harnessMatch) {
          currentStory.harness = harnessMatch[1].trim();
        }
      }
    }
  }

  if (currentStory) {
    finalizeStory(currentStory);
    stories.push(currentStory);
  }

  return stories;
}

function finalizeStory(story: PrdStory): void {
  story.complete = story.checkboxes.length > 0 && story.checkboxes.every((cb) => cb.checked);
}

// ---------------------------------------------------------------------------
// Per-story / per-PRD model and harness selection
// ---------------------------------------------------------------------------

/**
 * The PRD-level `## Defaults` section, read the same way `## Verification`
 * carries its bare `Command:` / `Method:` lines. Stops at the next `##`, so a
 * `Model:` line belonging to a story is never picked up as a PRD default.
 *
 * Normalizes line endings itself: every line-based PRD parser in this tree does
 * its own, deliberately, rather than assuming it inherits parsePrd's.
 */
export function parsePrdDefaults(content: string): PrdDefaults {
  const normalized = content.replace(/\r\n|\r/g, "\n");
  // Two boundary rules, both learned the hard way:
  //   - No `m` flag: with it, `$` means end-of-LINE and the section stops after
  //     its first line. Same shape as gan-loop's `## Rubric` parser.
  //   - Stop at `#{2,}`, not just `##`. A PRD with no `## Stories` heading puts
  //     `### US-001` straight after this block; stopping only at `## ` ran the
  //     section to EOF and absorbed every story's directives, so the LAST
  //     story's `Harness:` silently became the whole PRD's default.
  const section = normalized.match(/(?:^|\n)##\s+Defaults\s*\n([\s\S]*?)(?=\n#{2,}\s|$)/);
  if (!section) return {};

  const defaults: PrdDefaults = {};
  for (const line of section[1].split("\n")) {
    // <Role>-Model / <Role>-Harness / <Role>-Thinking, e.g. `Judge-Model:`.
    const roleMatch = line.match(/^(Judge|Consolidation)-(Model|Harness|Thinking):\s+(.+)$/i);
    if (roleMatch) {
      const key = (roleMatch[1].toLowerCase() + roleMatch[2][0].toUpperCase() + roleMatch[2].slice(1).toLowerCase()) as keyof PrdDefaults;
      defaults[key] = roleMatch[3].trim();
      continue;
    }
    const modelMatch = line.match(/^Model:\s+(.+)$/i);
    if (modelMatch) { defaults.model = modelMatch[1].trim(); continue; }
    const harnessMatch = line.match(/^Harness:\s+(.+)$/i);
    if (harnessMatch) { defaults.harness = harnessMatch[1].trim(); }
  }
  return defaults;
}

/**
 * The harnesses a ralph loop can run a story on. This is the `--agent`
 * vocabulary; GAN mode and `scripts/core/agent-harness.js` spell the Claude one
 * `claude-code`, so that is accepted as an alias rather than rejected -- a PRD
 * author should not have to know which of the two seams their mode uses.
 */
const RALPH_HARNESSES = ["pi", "claude", "generic"] as const;
export type RalphHarness = (typeof RALPH_HARNESSES)[number];

/** What an unset harness means, matching `--agent`'s own default. */
export const DEFAULT_HARNESS: RalphHarness = "pi";

/**
 * Canonicalize a declared harness name, or throw naming the legal ones.
 * Fail-fast: silently falling back to pi would run a story on a harness it did
 * not ask for, with nothing said.
 */
export function normalizeHarness(name: string): RalphHarness {
  const trimmed = String(name).trim().toLowerCase();
  const canonical = trimmed === "claude-code" ? "claude" : trimmed;
  if (!(RALPH_HARNESSES as readonly string[]).includes(canonical)) {
    throw new Error(
      `Unknown harness "${name}". Use one of: ${RALPH_HARNESSES.join(", ")} ` +
      `(or "claude-code" as an alias for "claude").`
    );
  }
  return canonical as RalphHarness;
}

/**
 * Which model and harness one story runs on.
 *
 * Cascade, highest first: the story's own field, then the PRD `## Defaults`
 * section, then the CLI (`--model` / `--agent`). Model and harness resolve
 * INDEPENDENTLY -- a story that pins only `Model:` keeps the harness it would
 * otherwise have had, rather than dragging one along with it.
 *
 * With no new field present anywhere this returns exactly the CLI values, which
 * is what keeps an existing PRD running byte-identically.
 *
 * A model of `undefined` means "this harness's own default" and must stay
 * undefined -- turning it into a string would make PiAdapter hunt the registry
 * for a model literally named "undefined".
 */
export function resolveStoryRuntime(
  story: PrdStory,
  prdDefaults: PrdDefaults,
  cli: { model?: string; harness: string },
): { model?: string; harness: RalphHarness } {
  const declared = story.harness ?? prdDefaults.harness ?? cli.harness;
  let harness: RalphHarness;
  try {
    harness = normalizeHarness(declared);
  } catch (err) {
    // Name the story, or the operator has to guess which of forty declared it.
    throw new Error(`${story.id}: ${(err as Error).message}`);
  }
  return {
    model: story.model ?? prdDefaults.model ?? cli.model,
    harness,
  };
}

/** The whole PRD's runtime: `## Defaults` Model:/Harness:, else the CLI. */
export function prdRuntime(
  prdDefaults: PrdDefaults,
  cli: { model?: string; harness: string },
): { model?: string; harness: RalphHarness } {
  return {
    model: prdDefaults.model ?? cli.model,
    harness: normalizeHarness(prdDefaults.harness ?? cli.harness),
  };
}

/** Work the loop does besides the stories themselves. */
export type LoopRole = "judge" | "consolidation";

/**
 * Which harness, model and thinking level a loop role runs on.
 *
 * By DEFAULT every role runs on the PRD runtime with the model's own thinking --
 * the owner's rule: the harness and model chosen for the whole PRD do the
 * judging, the lesson cleanup and everything else. A story that pins its own
 * `Model:` does not move them. `## Defaults` `<Role>-Model:` / `<Role>-Harness:`
 * / `<Role>-Thinking:` override field by field. Invalid values throw, naming the
 * role, so a typo fails at start-up and not mid-run.
 */
export function resolveRoleRuntime(
  role: LoopRole,
  prdDefaults: PrdDefaults,
  prd: { model?: string; harness: string },
): { model?: string; harness: RalphHarness; thinking?: ThinkingLevel } {
  const label = role === "judge" ? "Judge" : "Consolidation";
  const model = prdDefaults[`${role}Model`] ?? prd.model;
  const thinkingRaw = prdDefaults[`${role}Thinking`];
  let harness: RalphHarness;
  try {
    harness = normalizeHarness(prdDefaults[`${role}Harness`] ?? prd.harness);
  } catch (err) {
    throw new Error(`${label}-Harness: ${(err as Error).message}`);
  }
  let thinking: ThinkingLevel | undefined;
  if (thinkingRaw !== undefined) {
    const t = thinkingRaw.trim().toLowerCase();
    if (!(THINKING_LEVELS as readonly string[]).includes(t)) {
      throw new Error(`${label}-Thinking: "${thinkingRaw}" is not one of ${THINKING_LEVELS.join(", ")}.`);
    }
    thinking = t as ThinkingLevel;
  }
  return { model, harness, thinking };
}

/**
 * The story judge: a READ-ONLY verifier that inspects the workspace against the
 * story's criteria. It is never handed the worker's output -- a judge that reads
 * the author's own account of the work is fooled by the same claims.
 * Fail-closed: an adapter error is a FAIL.
 */
async function runStoryJudge(
  agent: AgentAdapter,
  story: PrdStory,
  cwd: string,
  timeout: number,
  modelSpec: string | undefined,
  thinking: ThinkingLevel | undefined,
): Promise<JudgeResult> {
  const criteria = story.checkboxes.map((cb) => cb.text);
  const prompt = buildVerifyPrompt(`${story.id}: ${story.title}`, criteria);
  try {
    const result = await agent.execute({ prompt, cwd, timeout, toolMode: "read-only", modelSpec, thinking });
    return parseCriterionJudgeResponse(result.output || "");
  } catch (err) {
    return { pass: false, reasoning: `judge error: ${err}` };
  }
}

/** Tell the next iteration why its story was reopened; progress.md's tail is injected. */
function appendJudgeFailure(progressPath: string, storyId: string, iteration: number, reasoning: string): void {
  fs.appendFileSync(
    progressPath,
    `\n### Judge verdict (iteration ${iteration}) - ${storyId}: FAIL\n${reasoning}\n` +
    "The story's checkboxes were reopened. Fix what the verifier observed before ticking them again.\n",
    "utf-8",
  );
}

/**
 * Past this many chars, {{PRD}} is the preamble plus the CURRENT story only.
 * Under it the PRD is injected verbatim, so every small PRD's prompt is unchanged
 * (the same zero-regression rule buildProgressMemory follows).
 */
export const PRD_INJECT_CAP = 12_000;

/**
 * The PRD as the agent should see it this iteration.
 *
 * The agent works ONE story, and it edits `prd.md` on disk to tick boxes, so the
 * other stories' criteria are dead weight in every prompt (session-06: 27 stories,
 * 49,610 bytes). Throws if the story is not in the PRD: rendering some other
 * story would send the agent to the wrong work.
 */
export function renderPrdForPrompt(
  content: string,
  storyId: string,
  prdFilename: string,
  cap: number = PRD_INJECT_CAP,
): string {
  if (content.length <= cap) return content;
  const lines = content.replace(/\r\n|\r/g, "\n").split("\n");
  const headerId = (line: string) => line.match(/^###\s+(US-[\w-]+):/)?.[1];
  const start = lines.findIndex((l) => headerId(l) === storyId);
  if (start < 0) throw new Error(`renderPrdForPrompt: ${storyId} is not a story in ${prdFilename}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (headerId(lines[i])) { end = i; break; }
  }
  const firstStory = lines.findIndex((l) => headerId(l) !== undefined);
  const preamble = lines.slice(0, firstStory).join("\n").trimEnd();
  const section = lines.slice(start, end).join("\n").trimEnd();
  const note =
    `(PRD view: the preamble and the current story only. The full PRD is \`${prdFilename}\` ` +
    `in this directory: read other stories there when you need them, and tick boxes there.)`;
  return [preamble, section, note].filter(Boolean).join("\n\n") + "\n";
}

/**
 * guardrails.md lessons, on any model (2026-09-24, spec
 * docs/plans/2026-09-24-ralph-small-model-support.md).
 *
 * The file has two parts. Everything above the first `## Lessons...` heading is
 * AUTHORED: injected verbatim, never rewritten. Below it are the lessons agents
 * append (PROMPT.md step 8). A file with no `##` headings at all is all lessons.
 */
export const LESSONS_HEADING = "## Lessons (loop-managed)";
/** Past this many chars of lessons, the prompt carries only the newest that fit. */
export const LESSONS_PROMPT_BUDGET_CHARS = 8_000;
/** The length each lesson is shortened toward. A target, not a rejection line. */
export const LESSON_MAX_CHARS = 200;
/** Lessons per shortening call, and calls per iteration: bounded work for slow models. */
const SHORTEN_CHUNK = 12;
const SHORTEN_CHUNKS_PER_ITERATION = 2;

interface LessonItem { start: number; end: number; text: string; wrapped: boolean }

/** Split normalized (LF) guardrails text into its authored part and its lesson items. */
export function splitGuardrails(content: string): {
  authoredEnd: number; hasLessonsHeading: boolean; items: LessonItem[];
} {
  const text = content.replace(/\r\n|\r/g, "\n");
  const heading = text.match(/(^|\n)(##[ \t]+lessons\b[^\n]*)(\n|$)/i);
  let regionStart: number;
  let authoredEnd: number;
  if (heading) {
    authoredEnd = heading.index! + heading[1].length;
    regionStart = authoredEnd + heading[2].length + heading[3].length;
  } else if (!/(^|\n)##\s/.test(text)) {
    authoredEnd = 0;
    regionStart = 0;
  } else {
    return { authoredEnd: text.length, hasLessonsHeading: false, items: [] };
  }
  const items: LessonItem[] = [];
  const re = /(^|\n)- /g;
  re.lastIndex = regionStart;
  const starts: number[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index + m[1].length < regionStart) continue;
    starts.push(m.index + m[1].length);
  }
  for (let k = 0; k < starts.length; k++) {
    let end = k + 1 < starts.length ? starts[k + 1] : text.length;
    // An item ends at a blank line or a heading, whichever comes first.
    const stop = text.slice(starts[k], end).search(/\n\s*\n|\n#/);
    if (stop >= 0) end = starts[k] + stop + 1;
    const raw = text.slice(starts[k], end).replace(/\n$/, "");
    items.push({
      start: starts[k], end,
      text: raw.slice(2).replace(/\s*\n\s*/g, " ").trim(),
      wrapped: raw.includes("\n"),
    });
  }
  return { authoredEnd, hasLessonsHeading: Boolean(heading), items };
}

/**
 * guardrails.md as the prompt should carry it: verbatim while the lessons fit
 * LESSONS_PROMPT_BUDGET_CHARS, else the authored part verbatim, the NEWEST lessons
 * that fit (original order), and one line counting the rest, which stay on disk.
 */
export function renderGuardrailsForPrompt(content: string): string {
  const text = content.replace(/\r\n|\r/g, "\n");
  const { items } = splitGuardrails(text);
  const total = items.reduce((n, it) => n + it.text.length + 3, 0);
  if (total <= LESSONS_PROMPT_BUDGET_CHARS) return content;
  const kept: LessonItem[] = [];
  let used = 0;
  for (let k = items.length - 1; k >= 0; k--) {
    const cost = items[k].text.length + 3;
    if (used + cost > LESSONS_PROMPT_BUDGET_CHARS) break;
    kept.unshift(items[k]);
    used += cost;
  }
  const head = text.slice(0, items[0].start);
  const older = items.length - kept.length;
  return head + kept.map((it) => `- ${it.text}`).join("\n") +
    `\n- (${older} older lessons are in guardrails.md; grep it before repeating a mistake.)\n`;
}

/**
 * Give a guardrails.md with authored `##` sections but no Lessons heading one, at
 * the end, so lessons appended from now on are loop-managed and the authored
 * sections stay authored. Returns true when the file was changed.
 */
export function ensureLessonsHeading(guardPath: string): boolean {
  if (!fs.existsSync(guardPath)) return false;
  const raw = fs.readFileSync(guardPath, "utf-8");
  const split = splitGuardrails(raw);
  if (split.hasLessonsHeading || split.authoredEnd === 0) return false;
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const sep = raw.endsWith("\n") ? eol : eol + eol;
  writeFileAtomic(guardPath, raw + sep + LESSONS_HEADING + eol + eol);
  return true;
}

function writeFileAtomic(filePath: string, content: string): void {
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, "utf-8");
  fs.renameSync(tmp, filePath);
}

function buildShortenPrompt(texts: string[]): string {
  return [
    `Shorten each numbered lesson to ONE imperative line of at most ${LESSON_MAX_CHARS} characters.`,
    "Keep its specific rule, names, numbers and its (iter N) tag; drop stories and justifications.",
    "Output exactly one line per input, formatted `N: text`, in the same order, and nothing else.",
    "Do not edit any file; the loop writes the result.",
    "",
    ...texts.map((t, k) => `${k + 1}: ${t}`),
  ].join("\n");
}

/**
 * Shorten long lessons, newest first, at most SHORTEN_CHUNKS_PER_ITERATION calls
 * of SHORTEN_CHUNK items. Each item is checked on its own: it must come back,
 * be non-empty, be SHORTER than before and keep its (iter N) tag. An item that
 * fails keeps its original text; nothing is ever lost, originals are archived.
 * `attempted` holds lesson texts already tried this run, so a model that cannot
 * do one is not asked again every iteration. Never throws. True when edited.
 * Exported so a real model can be checked against a copied project by hand.
 */
export async function shortenLessons(
  agent: AgentAdapter,
  runtime: { model?: string; thinking?: ThinkingLevel },
  cwd: string,
  progressPath: string,
  iteration: number,
  timeout: number,
  attempted: Set<string>,
): Promise<boolean> {
  const guardPath = path.join(cwd, "guardrails.md");
  if (!fs.existsSync(guardPath)) return false;
  const raw = fs.readFileSync(guardPath, "utf-8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const text = raw.replace(/\r\n|\r/g, "\n");
  const { items } = splitGuardrails(text);
  const todo = items
    .filter((it) => (it.text.length > LESSON_MAX_CHARS || it.wrapped) && !attempted.has(it.text))
    .reverse()
    .slice(0, SHORTEN_CHUNK * SHORTEN_CHUNKS_PER_ITERATION);
  if (todo.length === 0) return false;

  const hasTag = (s: string) => /\(iter[^)]*\)/i.test(s);
  const replacement = new Map<LessonItem, string>();
  for (let c = 0; c < todo.length; c += SHORTEN_CHUNK) {
    const chunk = todo.slice(c, c + SHORTEN_CHUNK);
    chunk.forEach((it) => attempted.add(it.text));
    let output = "";
    try {
      const result = await agent.execute({
        prompt: buildShortenPrompt(chunk.map((it) => it.text)), cwd, timeout,
        toolMode: "read-only", modelSpec: runtime.model, thinking: runtime.thinking,
      });
      output = result.output || "";
    } catch (err) {
      console.warn(`[RALPH] WARNING: lesson shortening failed (${err}); those lessons are unchanged.`);
      continue;
    }
    const got = new Map<number, string>();
    for (const m of output.matchAll(/^\s*(\d+):\s*(.+?)\s*$/gm)) got.set(Number(m[1]), m[2]);
    chunk.forEach((it, k) => {
      const line = got.get(k + 1);
      if (line && line.length < it.text.length && (!hasTag(it.text) || hasTag(line))) {
        replacement.set(it, line);
      }
    });
    if (got.size === 0) {
      console.warn(`[RALPH] WARNING: lesson shortening returned no usable lines; tail: ${output.slice(-300)}`);
    }
  }
  if (replacement.size === 0) return false;

  let next = text;
  const edited = [...replacement.keys()].sort((a, b) => b.start - a.start);
  for (const it of edited) {
    const tail = text.slice(it.start, it.end).endsWith("\n") ? "\n" : "";
    next = next.slice(0, it.start) + `- ${replacement.get(it)}` + tail + next.slice(it.end);
  }
  const before = edited.reduce((n, it) => n + it.text.length, 0);
  const after = edited.reduce((n, it) => n + replacement.get(it)!.length, 0);
  fs.appendFileSync(
    path.join(cwd, "guardrails-archive.md"),
    `\n## Originals of lessons shortened in iteration ${iteration}\n\n` +
      edited.map((it) => `- ${it.text}`).reverse().join("\n") + "\n",
    "utf-8",
  );
  writeFileAtomic(guardPath, next.replace(/\n/g, eol));
  fs.appendFileSync(
    progressPath,
    `\n- Lessons shortened (iteration ${iteration}): ${replacement.size} of ${todo.length} tried, ` +
      `${before} -> ${after} chars; originals are in guardrails-archive.md.\n`,
    "utf-8",
  );
  console.log(`[RALPH] Shortened ${replacement.size} of ${todo.length} long lessons (${before} -> ${after} chars).`);
  return true;
}

/** A directive written as a checkbox, ticked or not: parsed as an ordinary box. */
const CHECKBOX_DIRECTIVE_RE = /^\s*-\s+\[[ xX]\]\s+(Review|Model|Harness|Critic):\s*(.*)$/i;

/** The corrected form of a directive that was written as a checkbox. */
function directiveFix(name: string, value: string): string {
  const [head = "", ...restWords] = value.trim().split(/\s+/);
  const rest = restWords.join(" ").replace(/^[-:"'\s]+/, "").replace(/["'\s]+$/, "");
  const directive = `"${name}: ${head}" on its own line (no bullet, no checkbox)`;
  return rest ? `${directive}, and "- [ ] ${rest}" as an ordinary criterion` : directive;
}

/**
 * PRD shapes that parse but can never work, one message per problem (empty = OK).
 *
 * - A directive written as a checkbox (`- [ ] Review: llm-judge`) is read as an
 *   ordinary criterion: unticked it deadlocks the story, ticked it claims a
 *   review that never ran. 103 such lines in 18 of 71 real PRDs (2026-09-24).
 * - `Review:` accepts exactly `llm-judge`; anything after it silently disabled
 *   the judge. The judged question belongs in an ordinary criterion.
 *
 * Like `#### US-` and zero-checkbox stories, both are rejected before iteration 1.
 */
export function directiveErrors(content: string): string[] {
  const lines = content.replace(/\r\n|\r/g, "\n").split("\n");
  const errors: string[] = [];
  let storyId: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].match(/^###\s+(US-[\w-]+):/);
    if (header) { storyId = header[1]; continue; }
    if (!storyId) continue;
    const m = lines[i].match(CHECKBOX_DIRECTIVE_RE);
    if (m) {
      errors.push(
        `${storyId} line ${i + 1}: directive written as a checkbox: "${lines[i].trim()}". ` +
        `Fix: ${directiveFix(m[1], m[2])}.`,
      );
    }
  }
  for (const story of parsePrd(content)) {
    if (story.review !== undefined && story.review !== "llm-judge") {
      errors.push(
        `${story.id}: "Review:" accepts exactly "llm-judge", got "${story.review}". ` +
        `Put the judged question in an ordinary "- [ ]" criterion.`,
      );
    }
  }
  return errors;
}

function readAndParsePrd(prdPath: string): PrdStory[] {
  return parsePrd(fs.readFileSync(prdPath, "utf-8"));
}

function isAllComplete(stories: PrdStory[]): boolean {
  return stories.length > 0 && stories.every((s) => s.complete);
}

function findNextStory(stories: PrdStory[], statePath?: string): PrdStory | null {
  const incomplete = stories
    .filter((s) => !s.complete)
    .filter((s) => !statePath || !isBlocked(statePath, s.id))
    .sort((a, b) => a.priority - b.priority);
  return incomplete[0] || null;
}

function formatPrdSummary(stories: PrdStory[]): string {
  const done = stories.filter((s) => s.complete).length;
  const lines: string[] = [`Progress: ${done}/${stories.length} stories complete`];
  for (const s of stories) {
    const status = s.complete ? "[DONE]" : "[TODO]";
    lines.push(`  ${status} ${s.id}: ${s.title}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Productivity detection (did the iteration actually DO anything?)
// ---------------------------------------------------------------------------

// isRunnerArtifact lives in progress-memory.ts (goal mode needs it too) and is
// re-exported below for existing importers.

/**
 * Did this iteration accomplish anything observable?
 *
 * Counted, never narrated. An explicit BLOCKER note in progress.md was ignored
 * for six consecutive iterations, so telling the agent it has been idle is not
 * the mechanism -- recording a failure so BLOCKED/STUCK can fire is.
 *
 * @param changedFiles - working-tree paths, or NULL when the diff is unknown
 *   (noGit mode, or git unavailable). Unknown must NOT read as "nothing
 *   happened": that would punish a productive iteration for a missing tool, so
 *   it falls back to checkbox evidence alone.
 */
export function wasProductive(
  { changedFiles, ticksBefore, ticksAfter }:
  { changedFiles: string[] | null; ticksBefore: number; ticksAfter: number },
): boolean {
  if (ticksAfter > ticksBefore) return true;
  if (changedFiles === null) return true;   // diff unknown -> do not accuse
  return changedFiles.some((f) => f && !isRunnerArtifact(f));
}

/**
 * Working-tree paths, or null when git cannot answer. Must be read BEFORE the
 * per-iteration checkpoint commit, or the tree is already clean.
 */
export function listChangedFiles(cwd: string): string[] | null {
  try {
    const out = execSync("git status --porcelain", {
      cwd, encoding: "utf-8", timeout: 15000, windowsHide: true,
    });
    return out.split("\n")
      .map((l) => l.slice(3).trim())      // strip the XY status columns
      .filter(Boolean);
  } catch {
    return null;                           // no repo, no git, or it failed
  }
}

/** Ticked checkboxes for one story id, 0 when the story is gone. */
export function countTicks(stories: PrdStory[], storyId: string): number {
  const s = stories.find((x) => x.id === storyId);
  if (!s) return 0;
  return s.checkboxes.filter((cb) => cb.checked).length;
}

// ---------------------------------------------------------------------------
// Prompt Builder
// ---------------------------------------------------------------------------

/**
 * `story` is the story the LOOP is running (it skips blocked stories). Omitted,
 * the first incomplete story is used, as before -- which can be a blocked one.
 */
function buildPrompt(config: RalphConfig, iteration: number, story?: PrdStory): string {
  const template = fs.readFileSync(config.promptPath, "utf-8");
  const prdContent = fs.readFileSync(config.prdPath, "utf-8");
  const progressContent = fs.existsSync(config.progressPath)
    ? fs.readFileSync(config.progressPath, "utf-8")
    : "# Progress Log\nNo previous iterations.\n";

  const prdDir = path.dirname(path.resolve(config.prdPath));

  // Read steering file (next to PRD) if it exists
  const steeringPath = path.join(prdDir, "steering.md");
  let steeringContent = "";
  const steeringRaw = readTrimmed(steeringPath);
  if (steeringRaw) {
    steeringContent = "## Steering Directives (PRIORITY - address before scheduled stories)\n\n" + steeringRaw;
  }

  // Build layered guardrails: global -> workflow -> branch (highest to lowest priority)
  const guardrailsContent = assembleGuardrails([
    ["System Rules",   readTrimmed(path.join(DATA_ROOT, "CONFIG", "global-guardrails.md"))],
    ["Workflow Rules",  readTrimmed(path.join(prdDir, "..", "..", "guardrails.md"))],
    // Authored rules verbatim; lessons bounded to the newest that fit (see renderGuardrailsForPrompt).
    ["Branch Rules",    renderGuardrailsForPrompt(readTrimmed(path.join(prdDir, "guardrails.md"))).trim()],
  ]);

  const verifyEditsContent = buildVerifyEditsBlock(config.verifyEdits);

  // Optional branch role. Substituted only where the template asks for it, so
  // templates without the placeholder (every non-workflow loop) are untouched.
  const personaContent = config.personaPath
    ? readTrimmed(config.personaPath)
    : "";

  // Shared input files, as paths relative to the loop's own directory -- a bare
  // filename is useless to an agent that has to open it.
  let contextFileList = "(none)";
  if (config.contextDir && fs.existsSync(config.contextDir)) {
    const entries = fs.readdirSync(config.contextDir)
      .filter((f) => !f.startsWith("."))
      .sort();
    if (entries.length > 0) {
      contextFileList = entries
        .map((f) => "- " + path.relative(prdDir, path.join(config.contextDir!, f)).split(path.sep).join("/"))
        .join("\n");
    } else {
      contextFileList = "(none - the context directory is empty)";
    }
  }

  const personaBlock = personaContent
    ? `## Your Role\n\n${personaContent}\n\n`
    : "";
  const contextBlock = config.contextDir
    ? `## Shared Context Files\n\n${contextFileList}\n\nRead any that are relevant before starting. Paths are relative to this directory.\n\n`
    : "";

  const stories = parsePrd(prdContent);
  const nextStory = story ?? findNextStory(stories);
  const summary = formatPrdSummary(stories);

  const prdFilename = path.basename(config.prdPath);
  const prdView = nextStory ? renderPrdForPrompt(prdContent, nextStory.id, prdFilename) : prdContent;

  const prompt = template
    // A function replacement: a "$&" or "$1" in PRD text must stay literal.
    .replace(/\{\{PRD\}\}/g, () => prdView)
    // {{PROGRESS}} was the WHOLE progress.md, uncapped, so a long single-branch
    // run bloated every prompt with the full log. buildProgressMemory returns it
    // verbatim while short (every current run is unchanged) and, once it grows
    // past the cap, keeps the curated `## Codebase Patterns` + latest `### Handoff`
    // + a capped tail. See progress-memory.ts.
    .replace(/\{\{PROGRESS\}\}/g, buildProgressMemory(progressContent))
    .replace(/\{\{ITERATION\}\}/g, String(iteration))
    .replace(/\{\{MAX_ITERATIONS\}\}/g, String(config.maxIterations))
    .replace(/\{\{SUMMARY\}\}/g, summary)
    .replace(/\{\{STEERING\}\}/g, steeringContent)
    .replace(/\{\{GUARDRAILS\}\}/g, guardrailsContent)
    .replace(/\{\{VERIFY_EDITS\}\}/g, verifyEditsContent)
    // Whole-section forms, so a loop with no persona/context gets a prompt
    // byte-identical to the pre-2026-08-06 one instead of two empty headings.
    .replace(/\{\{PERSONA_BLOCK\}\}/g, personaBlock)
    .replace(/\{\{CONTEXT_BLOCK\}\}/g, contextBlock)
    // Bare value forms, for templates that place them themselves (the
    // workflow generator's per-branch PROMPT.md asks for these names).
    .replace(/\{\{AGENT_PERSONA_CONTENT\}\}/g, personaContent)
    .replace(/\{\{CONTEXT_FILE_LIST\}\}/g, contextFileList)
    .replace(/\{\{PRD_FILENAME\}\}/g, prdFilename)
    // Memory on: the handoff format the agent copies shows the fixed fields (a
    // 9B model copied this format and ignored a list further down). Classic: the
    // original two lines.
    .replace(/\{\{HANDOFF_FIELDS\}\}/g, () => prdHandoffFields(!!config.devin))
    .replace(
      /\{\{NEXT_STORY\}\}/g,
      nextStory ? `${nextStory.id}: ${nextStory.title}` : "ALL COMPLETE"
    );
  // At {{DEVIN_BLOCK}}, or appended when a custom template has none; "" when off.
  return applyDevinBlock(prompt, prdDir, !!config.devin);
}

// ---------------------------------------------------------------------------
// Progress File Management
// ---------------------------------------------------------------------------

function initProgressFile(progressPath: string): void {
  if (fs.existsSync(progressPath)) {
    return;
  }
  const content = [
    "# Ralph Progress Log",
    `Started: ${new Date().toISOString()}`,
    "",
    "## Codebase Patterns",
    "Consolidate reusable discoveries here -- conventions, file locations, common gotchas.",
    "This section is a living knowledge base read by every future iteration.",
    "Add entries as you discover them. Do NOT duplicate patterns already listed.",
    "",
    "---",
    "",
  ].join("\n");
  fs.writeFileSync(progressPath, content, "utf-8");
}

// ---------------------------------------------------------------------------
// Stale Story Detection
// ---------------------------------------------------------------------------

function detectStaleStories(stories: PrdStory[]): PrdStory[] {
  return stories.filter((s) => {
    if (s.complete) return false;
    if (s.checkboxes.length === 0) return false;
    const checked = s.checkboxes.filter((cb) => cb.checked).length;
    // Stale = has some checked but not all (partially completed)
    return checked > 0 && checked < s.checkboxes.length;
  });
}

// ---------------------------------------------------------------------------
// Main Loop
// ---------------------------------------------------------------------------

export async function runRalphLoop(config: RalphConfig): Promise<void> {
  const startTime = Date.now();
  const results: IterationResult[] = [];

  if (!fs.existsSync(config.prdPath)) {
    console.error(`[RALPH] PRD file not found: ${config.prdPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(config.promptPath)) {
    console.error(`[RALPH] Prompt template not found: ${config.promptPath}`);
    process.exit(1);
  }

  const initialStories = readAndParsePrd(config.prdPath);
  if (initialStories.length === 0) {
    console.error("[RALPH] PRD has no parseable stories. Expected format: ### US-XXX: Title [Priority: N]");
    // Check for common mistake: using #### instead of ###
    const prdRawCheck = fs.readFileSync(config.prdPath, "utf8");
    const fourHashLines = prdRawCheck.split("\n").filter((l: string) => /^####\s+US-/.test(l));
    if (fourHashLines.length > 0) {
      console.error(`[RALPH] Found ${fourHashLines.length} stories using #### (4 hashes) instead of ### (3 hashes).`);
      console.error("[RALPH] Fix: change '#### US-' to '### US-' in your PRD file.");
    }
    console.error("[RALPH] See scripts/ralph/examples/ for PRD templates.");
    process.exit(1);
  }

  const directiveProblems = directiveErrors(fs.readFileSync(config.prdPath, "utf-8"));
  if (directiveProblems.length > 0) {
    console.error(`[RALPH] ERROR: ${directiveProblems.length} PRD directive problem(s). Each would deadlock a story or skip its judge:`);
    for (const problem of directiveProblems) console.error(`  ${problem}`);
    process.exit(1);
  }

  const noCheckbox = initialStories.filter((s) => s.checkboxes.length === 0);
  if (noCheckbox.length > 0) {
    console.error(`[RALPH] ERROR: ${noCheckbox.length} ${noCheckbox.length === 1 ? "story has" : "stories have"} no checkboxes and can never be detected as complete:`);
    for (const s of noCheckbox) {
      console.error(`  ${s.id}: ${s.title}`);
    }
    console.error("[RALPH] Each story must have at least one '- [ ]' checkbox for completion tracking.");
    console.error("[RALPH] See scripts/ralph/examples/ for correct PRD format.");
    process.exit(1);
  }

  // Warn about bare bullets (plain `- item` without checkboxes) inside story sections
  const prdRaw = fs.readFileSync(config.prdPath, "utf8");
  const prdLines = prdRaw.split("\n");
  const bareBullets: { line: number; text: string; storyId: string }[] = [];
  let inStory: string | null = null;

  for (let i = 0; i < prdLines.length; i++) {
    const storyHdr = prdLines[i].match(/^###\s+(US-[\w-]+):/);
    if (storyHdr) {
      inStory = storyHdr[1];
      continue;
    }
    if (prdLines[i].startsWith("## ")) {
      inStory = null;
      continue;
    }
    if (inStory && /^\s*-\s+[^\[]/.test(prdLines[i])) {
      bareBullets.push({ line: i + 1, text: prdLines[i].trim(), storyId: inStory });
    }
  }

  if (bareBullets.length > 0) {
    console.warn(`[RALPH] WARNING: ${bareBullets.length} bare bullet(s) found without checkboxes. These will NOT be tracked for completion:`);
    for (const bb of bareBullets.slice(0, 10)) {
      console.warn(`  Line ${bb.line} (${bb.storyId}): ${bb.text}`);
    }
    if (bareBullets.length > 10) {
      console.warn(`  ... and ${bareBullets.length - 10} more.`);
    }
    console.warn("[RALPH] Convert to '- [ ] item' format for tracking. See scripts/ralph/examples/.");
  }

  // Per-story / per-PRD runtime selection. Resolved for EVERY story up front so
  // a typo'd harness in story 40 fails now rather than after 39 iterations, and
  // so each harness a run will actually use is probed once instead of per pass.
  const prdDefaults = parsePrdDefaults(fs.readFileSync(config.prdPath, "utf-8"));
  const loopHarness = config.harness ?? DEFAULT_HARNESS;
  const cliRuntime = { model: config.modelSpec, harness: loopHarness };

  /**
   * The adapter for a resolved harness.
   *
   * The loop's OWN harness reuses `config.agent` rather than building a fresh
   * adapter, because `config.agent` is the injection seam the wiring tests
   * substitute a stub through -- constructing past it silently ignores the
   * stub and the loop runs a real agent under test.
   */
  const adapterFor = (harness: string): AgentAdapter =>
    harness === normalizeHarness(loopHarness)
      ? config.agent
      : makeAdapter(harness, config.genericCmd);

  const harnessesInUse = new Set<string>();
  for (const story of initialStories) {
    try {
      harnessesInUse.add(resolveStoryRuntime(story, prdDefaults, cliRuntime).harness);
    } catch (err) {
      console.error(`[RALPH] ${(err as Error).message}`);
      process.exit(1);
    }
  }

  // Loop roles: by default the PRD runtime does the judging and the lesson
  // cleanup; `<Role>-Model:` etc. in ## Defaults override. Resolved once here so
  // a bad value fails before iteration 1, and each role's harness is probed below.
  let judgeRuntime: ReturnType<typeof resolveRoleRuntime>;
  let consolidationRuntime: ReturnType<typeof resolveRoleRuntime>;
  try {
    const prd = prdRuntime(prdDefaults, cliRuntime);
    judgeRuntime = resolveRoleRuntime("judge", prdDefaults, prd);
    consolidationRuntime = resolveRoleRuntime("consolidation", prdDefaults, prd);
  } catch (err) {
    console.error(`[RALPH] ${(err as Error).message}`);
    process.exit(1);
  }
  if (initialStories.some((s) => s.review === "llm-judge")) harnessesInUse.add(judgeRuntime.harness);
  harnessesInUse.add(consolidationRuntime.harness);
  const describeRole = (r: typeof judgeRuntime) =>
    `${r.harness}/${r.model || "(harness default)"}${r.thinking ? ` thinking=${r.thinking}` : ""}`;
  console.log(`[RALPH] Judge: ${describeRole(judgeRuntime)} | Lesson cleanup: ${describeRole(consolidationRuntime)}`);

  for (const harness of harnessesInUse) {
    let adapter: AgentAdapter;
    try {
      adapter = adapterFor(harness);
    } catch (err) {
      console.error(`[RALPH] ${(err as Error).message}`);
      process.exit(1);
    }
    if (!(await adapter.isAvailable())) {
      console.error(`[RALPH] Agent "${adapter.name}" is not available.`);
      process.exit(1);
    }
  }

  initProgressFile(config.progressPath);

  // Derive working directory from PRD path (same as what the agent sees)
  const cwd = path.dirname(path.resolve(config.prdPath));
  const statePath = path.join(cwd, "ralph-state.json");
  // Lesson texts already sent for shortening this run; never asked twice.
  const attemptedLessons = new Set<string>();
  await ensureGitRepo(cwd);
  if (config.devin && !config.dryRun) ensureDevinMemory(cwd);
  if (!config.dryRun && ensureLessonsHeading(path.join(cwd, "guardrails.md"))) {
    console.log(`[RALPH] guardrails.md: added "${LESSONS_HEADING}" after your own sections; lessons go below it.`);
  }

  // Warn about potentially stale stories (crashed mid-iteration)
  const staleStories = detectStaleStories(initialStories);
  if (staleStories.length > 0) {
    console.log("[RALPH] WARNING: Potentially stale stories detected (partially checked):");
    for (const s of staleStories) {
      const checked = s.checkboxes.filter((cb) => cb.checked).length;
      console.log(`  ${s.id}: ${s.title} (${checked}/${s.checkboxes.length} checkboxes)`);
    }
    console.log("[RALPH] These may be from a crashed iteration. The agent will attempt to complete them.");
    console.log("");
  }

  printBanner([
    " Ralph Loop Runner",
    // "(default)" because a story's own Harness: line overrides it; the
    // per-iteration line below is what says which one actually ran.
    ` Agent (default): ${config.agent.name}`,
    ` PRD: ${config.prdPath}`,
    ` Max Iterations: ${config.maxIterations}`,
    ` Timeout: ${config.timeoutMs}ms per iteration`,
  ]);
  console.log("");

  if (isAllComplete(initialStories)) {
    console.log("[RALPH] All stories already complete! Nothing to do.");
    return;
  }

  console.log(formatPrdSummary(initialStories));
  console.log("");

  for (let i = 1; i <= config.maxIterations; i++) {
    // stop.bat writes STOP; like goal/evolve/workspace, the loop halts between
    // iterations, so the current one has finished and been checkpointed.
    if (fs.existsSync(path.join(cwd, "STOP"))) {
      console.log("[RALPH] STOP file detected. Halting gracefully (start.bat removes it).");
      return;
    }
    const stories = readAndParsePrd(config.prdPath);
    const nextStory = findNextStory(stories, statePath);
    if (!nextStory) {
      // Check if null because all done or all blocked
      const incompleteCount = stories.filter((s) => !s.complete).length;
      if (incompleteCount > 0) {
        const blocked = getBlockedStories(statePath);
        console.error(`[RALPH] ALL incomplete stories are BLOCKED (${blocked.join(", ")}). Loop is STUCK.`);
        process.exit(1);
      }
      console.log("[RALPH] All stories complete!");
      break;
    }

    // Re-resolved per iteration, not cached from the start-up pass: the PRD is
    // re-read every iteration and an operator may retune a story mid-run.
    const storyRuntime = resolveStoryRuntime(nextStory, prdDefaults, cliRuntime);
    const storyAgent = adapterFor(storyRuntime.harness);

    console.log("---------------------------------------------------------------");
    console.log(` Iteration ${i} of ${config.maxIterations}`);
    console.log(` Next: ${nextStory.id}: ${nextStory.title}`);
    console.log(` Harness: ${storyRuntime.harness} | Model: ${storyRuntime.model || "(harness default)"}`);
    console.log("---------------------------------------------------------------");

    // Shorten long lessons BEFORE the prompt is built, so the story already sees
    // them short. On the Consolidation role runtime. Not in a dry run.
    const lessonsEdited = config.dryRun
      ? false
      : await shortenLessons(
          adapterFor(consolidationRuntime.harness), consolidationRuntime, cwd, config.progressPath, i,
          config.timeoutMs, attemptedLessons,
        );

    const prompt = buildPrompt(config, i, nextStory);

    if (config.dryRun) {
      // Every story, not just this one: a typo in story 40 is exactly what a
      // dry run should surface, and this is the only place the model spec gets
      // checked at all (pi resolves it inside the spawned agent, too late).
      const declaredPi = await readPiModelRegistry();
      console.log("\n[DRY RUN] Story runtime resolution:\n");
      for (const s of stories) {
        const r = resolveStoryRuntime(s, prdDefaults, cliRuntime);
        console.log(`  ${s.id}  harness=${r.harness}`);
        console.log(`    model: ${classifyModelSpec(r.harness, r.model, declaredPi)}`);
      }
      console.log("\n[DRY RUN] Prompt that would be sent:\n");
      console.log(prompt);
      return;
    }

    // Files are listed against this commit, because agents commit their own work.
    const startSha = config.devin ? gitHead(cwd) : null;

    try {
      const result = await storyAgent.execute({
        prompt,
        cwd,
        timeout: config.timeoutMs,
        onOutput: config.verbose
          ? (chunk) => process.stdout.write(chunk)
          : undefined,
        modelSpec: storyRuntime.model,
      });

      // Guard: if agent edited a different PRD file (e.g. prd.md copy), sync back
      const prdBasename = path.basename(config.prdPath);
      if (prdBasename !== "prd.md") {
        const altPrd = path.join(cwd, "prd.md");
        if (fs.existsSync(altPrd)) {
          const altStories = parsePrd(fs.readFileSync(altPrd, "utf-8"));
          const altCompleted = altStories.filter(s => s.complete).length;
          const mainStories = readAndParsePrd(config.prdPath);
          const mainCompleted = mainStories.filter(s => s.complete).length;
          if (altCompleted > mainCompleted) {
            console.log(`[RALPH] Agent edited prd.md instead of ${prdBasename} -- syncing checkboxes back.`);
            fs.copyFileSync(altPrd, config.prdPath);
          }
        }
      }

      let storiesAfter = readAndParsePrd(config.prdPath);

      // LLM judge for `Review: llm-judge`: runs when the story became complete
      // this iteration -- including the LAST story -- and a FAIL reopens it.
      let judgeFailed = false;
      const justCompleted = storiesAfter.find((s) => s.id === nextStory.id && s.complete);
      if (justCompleted && nextStory.review === "llm-judge" && result.exitCode === 0) {
        console.log(`[RALPH] Running read-only LLM judge for ${nextStory.id} (${describeRole(judgeRuntime)})...`);
        const verdict = await runStoryJudge(
          adapterFor(judgeRuntime.harness), justCompleted, cwd, config.timeoutMs, judgeRuntime.model, judgeRuntime.thinking,
        );
        console.log(`[RALPH] Judge verdict: ${verdict.pass ? "PASS" : "FAIL"} - ${verdict.reasoning}`);
        if (!verdict.pass) {
          reopenStoryCheckboxes(config.prdPath, justCompleted);
          appendJudgeFailure(config.progressPath, nextStory.id, i, verdict.reasoning);
          storiesAfter = readAndParsePrd(config.prdPath);
          judgeFailed = true;
        }
      }

      const prdComplete = isAllComplete(storiesAfter);
      const agentClaimsComplete = result.output.includes(config.completionSignal);

      if (agentClaimsComplete && !prdComplete) {
        const remaining = storiesAfter.filter(s => !s.complete);
        console.log(
          `[RALPH] Agent claimed COMPLETE but ${remaining.length}/${storiesAfter.length} ` +
          `stories still incomplete per PRD. Continuing loop...`
        );
      }

      const isComplete = prdComplete;

      results.push({
        iteration: i,
        output: result.output,
        exitCode: judgeFailed ? 1 : result.exitCode,
        durationMs: result.durationMs,
        isComplete,
      });

      console.log(
        `\n[RALPH] Iteration ${i} finished in ${Math.round(result.durationMs / 1000)}s ` +
        `(exit: ${result.exitCode})`
      );

      // A per-iteration self-evolution reflection used to run here. REMOVED
      // 2026-08-06, deliberately:
      //   - it was a FRESH subprocess that never saw the iteration; it worked by
      //     re-reading progress.md, so its output was a derivative copy of a
      //     record the loop already keeps locally and already injects;
      //   - ralph discarded its result entirely (never captured, never parsed);
      //   - its prompt told the agent to write `evolution/insights.md` via
      //     `memory_write` -- a tool a ralph-spawned agent does not have -- so a
      //     full-permission coding agent improvised with file writes and landed
      //     lessons in the USER's global MEMORY/, where no loop ever reads them
      //     (35 such entries on this machine, every one Score 0 / Uses 0);
      //   - it cost up to 180s plus model spend on every iteration.
      // A loop's lessons belong in the loop: guardrails.md (injected, layered
      // branch -> workflow -> system) and progress.md's Codebase Patterns.

      // Per-story success/failure tracking.
      //
      // Read the working tree BEFORE gitCheckpoint below, or the tree is already
      // clean and every iteration looks idle.
      // The loop's own consolidation edited guardrails.md this iteration; that
      // edit is not the story's work, so it cannot buy the iteration a pass.
      // null (git could not answer) must stay null: it means "do not accuse".
      const treeChanges = config.noGit ? null : listChangedFiles(cwd);
      const changedFiles = treeChanges && lessonsEdited
        ? treeChanges.filter((f) => !/(^|\/)guardrails\.md$/.test(f.replace(/\\/g, "/").trim()))
        : treeChanges;
      const productive = wasProductive({
        changedFiles,
        ticksBefore: countTicks(stories, nextStory.id),
        ticksAfter: countTicks(storiesAfter, nextStory.id),
      });

      if (config.devin) {
        const outcome = justCompleted && !judgeFailed ? "story complete"
          : judgeFailed ? "judge failed, story reopened"
          : productive ? "progress, story not complete"
          : "no progress";
        recordDevinIteration(config, cwd, {
          iteration: i, label: `${nextStory.id}: ${nextStory.title}`,
          exitCode: result.exitCode, durationMs: result.durationMs, outcome,
          changedFiles: filesChangedSince(cwd, startSha), output: result.output,
          traceFile: storyAgent.name === "pi" ? path.join(cwd, "trace.jsonl") : undefined,
        });
      }

      const storyProgressed = storiesAfter.find(
        (s) => s.id === nextStory.id && s.complete
      );
      if (storyProgressed) {
        recordSuccess(statePath, nextStory.id);
      } else if (result.exitCode !== 0 || !productive || judgeFailed) {
        // The `|| !productive` is the whole point. Before it, an agent that
        // finished nothing and exited 0 recorded NEITHER success nor failure, so
        // no counter moved and BLOCKED/STUCK could never fire -- measured at 6
        // consecutive zero-artifact iterations. Counted, deliberately not
        // narrated: a BLOCKER note in progress.md was ignored all six times.
        if (result.exitCode === 0 && !productive) {
          console.log(
            `[RALPH] Iteration ${i} exited 0 but produced nothing: no new checkbox on ` +
            `${nextStory.id} and no file changes outside runner artifacts. Counting it as a failure.`,
          );
        }
        recordFailure(statePath, nextStory.id, i);
        const blocked = getBlockedStories(statePath);
        if (blocked.length > 0) {
          console.log(`[RALPH] BLOCKED stories (3 failures): ${blocked.join(", ")}`);
        }
        // Check if ALL incomplete stories are now blocked
        const allIncompleteBlocked = storiesAfter
          .filter((s) => !s.complete)
          .every((s) => isBlocked(statePath, s.id));
        if (allIncompleteBlocked) {
          console.error("[RALPH] ALL incomplete stories are BLOCKED. Loop is STUCK.");
          process.exit(1);
        }
      }

      if (isComplete) {
        await gitCheckpoint(cwd, i, result.exitCode);
        console.log("");
        printBanner([
          " Ralph Loop COMPLETE",
          ` Finished in ${i} iteration(s)`,
          ` Total time: ${Math.round((Date.now() - startTime) / 1000)}s`,
        ]);
        console.log("");
        console.log(formatPrdSummary(storiesAfter));
        return;
      }
    } catch (err) {
      console.error(`[RALPH] Iteration ${i} error:`, err);
      results.push({
        iteration: i,
        output: String(err),
        exitCode: 1,
        durationMs: 0,
        isComplete: false,
      });
      if (config.devin) {
        recordDevinIteration(config, cwd, {
          iteration: i, label: `${nextStory.id}: ${nextStory.title}`, exitCode: 1, durationMs: 0,
          outcome: "runner error", changedFiles: filesChangedSince(cwd, startSha), output: String(err),
        });
      }
      // Record failure for the current story on exception too
      recordFailure(statePath, nextStory.id, i);
    }

    await gitCheckpoint(cwd, i, results[results.length - 1]?.exitCode ?? 1);

    if (i < config.maxIterations) {
      console.log(`[RALPH] Waiting ${config.delayMs}ms before next iteration...`);
      await sleep(config.delayMs);
    }
  }

  console.log("");
  printBanner([
    ` Ralph Loop reached max iterations (${config.maxIterations})`,
    ` Total time: ${Math.round((Date.now() - startTime) / 1000)}s`,
  ]);
  console.log("");
  console.log(formatPrdSummary(readAndParsePrd(config.prdPath)));
  process.exit(1);
}

/** Save one --devin iteration and append the loop's own record to progress.md. */
function recordDevinIteration(
  config: RalphConfig, cwd: string, rec: Parameters<typeof recordIteration>[1],
): void {
  const { runnerRecord } = recordIteration(cwd, rec);
  fs.appendFileSync(config.progressPath, `
${runnerRecord}
`, "utf-8");
}

// ---------------------------------------------------------------------------
// CLI Argument Parsing
// ---------------------------------------------------------------------------

const BOOLEAN_FLAGS = new Set(["dry-run", "verbose", "help", "verify-edits", "no-critic", "judge", "devin", "classic", "detach"]);

function parseArgs(): RalphConfig {
  const args = process.argv.slice(2);
  const opts: Record<string, string> = {};
  const flags = new Set<string>();

  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) {
      continue;
    }
    const key = args[i].slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags.add(key);
    } else if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
      opts[key] = args[i + 1];
      i++;
    }
  }

  if (opts["mission"]) {
    console.error("[RALPH] --mission mode has been removed.");
    console.error("Use --goal instead:");
    console.error("  rename mission.md to a goal spec with a `## Success Criteria` section");
    console.error("  run: ralph --goal <goal-dir>");
    console.error("Note: the standalone `longrun` skill is also still installed globally");
    console.error("      (~/.pi/agent/skills/longrun) if you want its detached-worker model.");
    process.exit(2);
  }

  if (flags.has("help") || (!opts["prd"] && !opts["evolve"] && !opts["workspace"] && !opts["gan"] && !opts["goal"])) {
    console.log(`
Ralph Loop Runner - Agent-Agnostic Autonomous Coding Loop

Usage:
  npx tsx scripts/ralph/ralph.ts --prd <path> [options]
  npx tsx scripts/ralph/ralph.ts --evolve <path> [options]
  npx tsx scripts/ralph/ralph.ts --workspace <path> [options]
  npx tsx scripts/ralph/ralph.ts --gan <path> [options]
  npx tsx scripts/ralph/ralph.ts --goal <path> [options]

Required (one of):
  --prd <path>          Path to PRD markdown file (story-driven mode)
  --evolve <path>       Path to evolve markdown file (ratchet mode with external evaluator)
  --workspace <path>    Path to workspace markdown file (living task list mode)
  --gan <path>          Path to PRD markdown file (GAN generator+critic mode)
  --goal <path>         Path to goal markdown file (open-ended goal-seeking mode)

Options:
  --agent <name>        Agent: pi | claude | generic (default: pi)
  --model <spec>        Model override as provider/modelId (e.g. anthropic/claude-sonnet-4-6, pi agent only)
  --prompt <path>       Prompt template path (default: auto-selected per mode)
  --progress <path>     Progress file path (default: progress.md next to PRD/evolve)
  --max-iterations <n>  Max iterations (default: 50)
  --timeout <ms>        Per-iteration timeout (default: 3600000 = 60min)
  --delay <ms>          Delay between iterations (default: 2000)
  --generic-cmd <cmd>   Command for generic adapter
  --dry-run             Print prompt and exit
  --verbose             Print agent output in real-time
  --stuck-threshold <n> No-progress iterations before STUCK (default: 3, evolve/goal)
  --verify-edits        Inject self-verification rule into prompt
  --judge               Goal: use LLM judge for completion (when no ## Verification)
  --execution-mode <m>  Workspace: autonomous | on-demand (default: autonomous)
  --no-git              Workspace: skip git operations (default for workspace mode)
  --notify              Workspace: send notification when items reach review status
  --runtime <r>         GAN: generator runtime: pi | claude-code (default: pi)
  --no-critic           GAN: disable critic stage (generator-only run)
  --persona <path>      Role file filling {{AGENT_PERSONA_CONTENT}} in the prompt
  --context-dir <path>  Dir of shared inputs listed as {{CONTEXT_FILE_LIST}}
  --classic             PRD/goal: turn OFF the default memory (transcripts in
                        .ralph-memory/, runner record, index in the prompt)
  --devin               PRD/goal: the default memory, stated explicitly
  --log <file>          Also append everything printed to this file (start.bat uses it)
  --detach              PRD/goal: start the loop as a separate background process and
                        return at once (for an agent starting a loop from its own turn)
  --help                Show this help
`);
    process.exit(flags.has("help") ? 0 : 1);
  }
  const modeCount = [opts["prd"], opts["evolve"], opts["workspace"], opts["gan"], opts["goal"]].filter(Boolean).length;
  if (modeCount > 1) {
    console.error("[RALPH] Cannot use multiple modes. Pick one of --prd, --evolve, --workspace, --gan, or --goal.");
    process.exit(1);
  }
  if (flags.has("devin") && flags.has("classic")) {
    console.error("[RALPH] --devin and --classic contradict each other; pick one (memory is the default).");
    process.exit(1);
  }
  if (flags.has("devin") && !opts["prd"] && !opts["goal"]) {
    console.error("[RALPH] --devin works with --prd and --goal only; this mode would ignore it.");
    process.exit(1);
  }
  // Memory is the DEFAULT for the two modes that support it; --classic is the
  // pre-2026-09-27 behaviour. Other modes are always classic.
  const devin = (!!opts["prd"] || !!opts["goal"]) && !flags.has("classic");

  const evolvePath = opts["evolve"] ? path.resolve(opts["evolve"]) : undefined;
  const goalPath = opts["goal"] ? path.resolve(opts["goal"]) : undefined;
  const workspacePath = opts["workspace"] ? path.resolve(opts["workspace"]) : undefined;
  const ganPath = opts["gan"] ? path.resolve(opts["gan"]) : undefined;
  const prdPath = opts["prd"] ? path.resolve(opts["prd"]) : "";
  const basePath = workspacePath || evolvePath || goalPath || ganPath || prdPath;
  const promptPath = opts["prompt"]
    ? path.resolve(opts["prompt"])
    : workspacePath
      ? path.join(SCRIPT_DIR, "WORKSPACE-PROMPT.md")
      : evolvePath
        ? path.join(SCRIPT_DIR, "EVOLVE-PROMPT.md")
        : goalPath
          ? path.join(SCRIPT_DIR, "GOAL-PROMPT.md")
          : ganPath
            ? path.join(SCRIPT_DIR, "GAN-PROMPT.md")
            : path.join(SCRIPT_DIR, "PROMPT.md");
  const progressPath = opts["progress"]
    ? path.resolve(opts["progress"])
    : path.join(path.dirname(basePath), "progress.md");

  const agentName = opts["agent"] || "pi";
  let agent: AgentAdapter;
  try {
    agent = makeAdapter(agentName, opts["generic-cmd"]);
  } catch (err) {
    console.error(`[RALPH] ${(err as Error).message}`);
    process.exit(1);
  }

  const maxIterations = parseInt(opts["max-iterations"] || "50", 10);
  const timeoutMs = parseInt(opts["timeout"] || "3600000", 10);
  const delayMs = parseInt(opts["delay"] || "2000", 10);
  const stuckThreshold = parseInt(opts["stuck-threshold"] || "3", 10);

  if (maxIterations < 1 || maxIterations > 1000) {
    console.error("[RALPH] --max-iterations must be between 1 and 1000");
    process.exit(1);
  }
  if (timeoutMs < 10000) {
    console.error("[RALPH] --timeout must be at least 10000ms (10 seconds)");
    process.exit(1);
  }
  if (stuckThreshold < 1 || stuckThreshold > 20) {
    console.error("[RALPH] --stuck-threshold must be between 1 and 20");
    process.exit(1);
  }

  return {
    agent,
    harness: agentName,
    genericCmd: opts["generic-cmd"],
    prdPath,
    promptPath,
    progressPath,
    maxIterations,
    timeoutMs,
    delayMs,
    completionSignal: "<promise>COMPLETE</promise>",
    dryRun: flags.has("dry-run"),
    verbose: flags.has("verbose"),
    verifyEdits: flags.has("verify-edits"),
    modelSpec: opts["model"] || undefined,
    evolvePath,
    goalPath,
    judge: flags.has("judge"),
    workspacePath,
    ganPath,
    ganRuntime: (opts["runtime"] as "pi" | "claude-code") || "pi",
    noCritic: flags.has("no-critic"),
    stuckThreshold,
    executionMode: (opts["execution-mode"] as "autonomous" | "on-demand") || "autonomous",
    noGit: flags.has("no-git") || !!workspacePath,
    notifyOnItemComplete: flags.has("notify"),
    personaPath: opts["persona"] ? path.resolve(opts["persona"]) : undefined,
    contextDir: opts["context-dir"] ? path.resolve(opts["context-dir"]) : undefined,
    devin,
  };
}

/**
 * What only a command-line start does, before any mode runs: `--log` (copy the
 * output to a file) and, for PRD and goal, start.bat / stop.bat plus the pid
 * file stop.bat checks (launchers.ts). Skipped for a dry run and for a
 * dashboard-owned folder (ralph-loop.json): the dashboard spawns this same
 * entry point for its loops, and starts and stops them itself.
 */
function prepareCommandLineRun(config: RalphConfig): void {
  const argv = process.argv.slice(2);
  const modeFlag = config.goalPath ? "--goal" : config.prdPath ? "--prd" : null;

  // --detach: relaunch this same command as a process that outlives us (WMI on
  // Windows, see launchDetached) and return at once. For an agent starting a
  // loop from inside its own turn: the turn ends, the loop does not. The copy
  // writes start.bat / stop.bat / the pid file itself, and logs to the folder.
  if (argv.includes("--detach")) {
    if (!modeFlag || config.dryRun) {
      console.error("[RALPH] --detach works with --prd or --goal, and not with --dry-run.");
      process.exit(1);
    }
    const loopDir = path.dirname(path.resolve(config.goalPath || config.prdPath));
    const rest = argv.filter((a) => a !== "--detach");
    const log = rest.includes("--log") ? path.resolve(rest[rest.indexOf("--log") + 1]) : path.join(loopDir, LOG_FILE);
    if (!rest.includes("--log")) rest.push("--log", log);
    try {
      const commandLine = [process.execPath, path.join(PROJECT_ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
        path.join(SCRIPT_DIR, "ralph.ts"), ...rest].map(winQuote).join(" ");
      const pid = launchDetached(commandLine, process.cwd());
      console.log(`[RALPH] Started in the background (pid ${pid}). Log: ${log}`);
      console.log(`[RALPH] Stop it with ${path.join(loopDir, "stop.bat")} (add "now" to stop at once).`);
    } catch (err) {
      console.error(`[RALPH] --detach failed: ${(err as Error).message}`);
      process.exit(1);
    }
    process.exit(0);
  }

  const logAt = argv.indexOf("--log");
  if (logAt >= 0) {
    const file = argv[logAt + 1];
    if (!file || file.startsWith("--")) {
      console.error("[RALPH] --log needs a file path.");
      process.exit(1);
    }
    teeOutputTo(path.resolve(file));
    argv.splice(logAt, 2);
  }
  if (!modeFlag || config.dryRun) return;
  const loopDir = path.dirname(path.resolve(config.goalPath || config.prdPath));
  if (!fs.existsSync(loopDir) || fs.existsSync(path.join(loopDir, "ralph-loop.json"))) return;
  try {
    writeLaunchers({
      loopDir, name: path.basename(loopDir), launchCwd: process.cwd(), nodePath: process.execPath,
      tsxCli: path.join(PROJECT_ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
      ralphScript: path.join(SCRIPT_DIR, "ralph.ts"),
      args: argv, dataRoot: process.env.EXSECAI_DATA_DIR || null,
      modePath: argv[argv.indexOf(modeFlag) + 1],
    });
  } catch (err) {
    console.error(`[RALPH] ${(err as Error).message}`);
    process.exit(1);
  }
  writePidFile(loopDir);
}

// -- Exports for testing --
export { parsePrd, findNextStory, formatPrdSummary, isAllComplete, finalizeStory, buildPrompt, initProgressFile, detectStaleStories };
export { isRunnerArtifact };
export { spawnAndCapture, gitCheckpoint, ensureGitRepo, sleep, printBanner };
export { PiAdapter, ClaudeAdapter, GenericAdapter };
export type { PrdStory, PrdCheckbox, PrdDefaults, RalphConfig, IterationResult, AgentAdapter, ExecuteOptions, ExecuteResult };

// ---------------------------------------------------------------------------
// Entry Point (only runs when executed directly, not when imported)
// ---------------------------------------------------------------------------

const isDirectRun = process.argv[1] && (
  process.argv[1].endsWith("ralph.ts") || process.argv[1].endsWith("ralph.js")
);

if (isDirectRun) {
  const config = parseArgs();
  prepareCommandLineRun(config);
  const runner = config.ganPath
    ? import("./gan-loop.js").then(({ runGanLoop }) => {
        return runGanLoop({
          prdPath: config.ganPath!,
          promptPath: config.promptPath,
          progressPath: config.progressPath,
          maxIterations: config.maxIterations,
          timeoutMs: config.timeoutMs,
          delayMs: config.delayMs,
          dryRun: config.dryRun,
          verbose: config.verbose,
          verifyEdits: config.verifyEdits,
          modelSpec: config.modelSpec,
          runtime: config.ganRuntime || "pi",
          criticEnabled: !config.noCritic,
          stuckThreshold: config.stuckThreshold,
          noGit: config.noGit ?? false,
        });
      })
    : config.workspacePath
    ? import("./workspace-loop.js").then(({ init, runWorkspaceLoop }) => {
        init({
          spawnAndCapture,
          initProgressFile,
          printBanner,
          assembleGuardrails,
          readTrimmed,
          sleep,
          PROJECT_ROOT,
        });
        return runWorkspaceLoop({
          agent: config.agent,
          workspacePath: config.workspacePath!,
          promptPath: config.promptPath,
          progressPath: config.progressPath,
          maxIterations: config.maxIterations,
          timeoutMs: config.timeoutMs,
          delayMs: config.delayMs,
          dryRun: config.dryRun,
          verbose: config.verbose,
          verifyEdits: config.verifyEdits,
          modelSpec: config.modelSpec,
          executionMode: config.executionMode || "autonomous",
          noGit: config.noGit ?? true,
          notifyOnItemComplete: config.notifyOnItemComplete || false,
        });
      })
    : config.goalPath
      ? import("./goal-loop.js").then(({ initGoalLoop, runGoalLoop }) => {
          initGoalLoop({
            spawnAndCapture,
            ensureGitRepo,
            gitCheckpoint,
            initProgressFile,
            printBanner,
            assembleGuardrails,
            buildVerifyEditsBlock,
            readTrimmed,
            sleep,
            GIT_TIMEOUT_MS,
            PROJECT_ROOT,
            shortenLessons,
            renderGuardrailsForPrompt,
            ensureLessonsHeading,
          });
          return runGoalLoop({
            agent: config.agent,
            goalPath: config.goalPath!,
            promptPath: config.promptPath,
            progressPath: config.progressPath,
            maxIterations: config.maxIterations,
            timeoutMs: config.timeoutMs,
            delayMs: config.delayMs,
            stuckThreshold: config.stuckThreshold,
            judge: config.judge ?? false,
            dryRun: config.dryRun,
            verbose: config.verbose,
            verifyEdits: config.verifyEdits,
            modelSpec: config.modelSpec,
            devin: config.devin ?? false,
          });
        })
    : config.evolvePath
      ? import("./evolve-loop.js").then(({ init, runEvolveLoop }) => {
          init({
            spawnAndCapture,
            ensureGitRepo,
            gitCheckpoint,
            initProgressFile,
            printBanner,
            assembleGuardrails,
            buildVerifyEditsBlock,
            readTrimmed,
            sleep,
            GIT_TIMEOUT_MS,
            PROJECT_ROOT,
          });
          return runEvolveLoop({
            agent: config.agent,
            evolvePath: config.evolvePath!,
            promptPath: config.promptPath,
            progressPath: config.progressPath,
            maxIterations: config.maxIterations,
            timeoutMs: config.timeoutMs,
            delayMs: config.delayMs,
            stuckThreshold: config.stuckThreshold,
            dryRun: config.dryRun,
            verbose: config.verbose,
            verifyEdits: config.verifyEdits,
            modelSpec: config.modelSpec,
          });
        })
      : runRalphLoop(config);
  runner.catch((err) => {
    console.error("[RALPH] Fatal error:", err);
    process.exit(1);
  });
}
