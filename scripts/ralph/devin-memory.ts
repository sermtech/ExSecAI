/**
 * `--devin` memory (2026-09-27): keep the FULL story of a loop on disk and let
 * later fresh-context iterations navigate it, instead of loading it.
 *
 * Why not Devin's own shape (one long compacted history)? Measured elsewhere:
 * every model degrades as its input grows (Chroma "context rot", 18 models), and
 * a whole-memory rewrite collapses (ACE: 18,282 -> 122 tokens, below a
 * no-memory baseline). Why not the plain handoff? Cognition found that
 * model-written notes omit what a later step needs -- "it didn't know what it
 * didn't know". So: the fresh context stays, and three things are added.
 *
 *   - A TRANSCRIPT per iteration plus a one-line INDEX, under `.ralph-memory/`.
 *     The folder is hidden from git through `.git/info/exclude` (never the
 *     project's own .gitignore): goal mode counts ANY working-tree change as
 *     progress, so a visible transcript would make a stuck loop look busy.
 *   - A RUNNER RECORD appended to progress.md by the loop itself, on every
 *     iteration -- a timed-out one included (exit 124), which is exactly the
 *     iteration whose agent never got to write its handoff.
 *   - A PROMPT BLOCK: the index tail, how to search the transcripts, and fixed
 *     handoff fields ending in `Look up:` pointers, so the next session knows
 *     WHERE to look rather than having to guess that there is something to find.
 *
 * Shared by PRD mode (ralph.ts) and goal mode (goal-loop.ts). fs only, no model.
 */

import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { isRunnerArtifact } from "./progress-memory.js";

export const DEVIN_DIR = ".ralph-memory";
const ITER_DIR = "iterations";
const INDEX_FILE = "INDEX.md";
/** Index lines shown in the prompt. The rest stay on disk, searchable. */
const INDEX_TAIL_LINES = 20;
const TIMEOUT_EXIT = 124;

export interface IterationRecord {
  /** The loop's own iteration number (PRD restarts it at 1 on every run). */
  iteration: number;
  /** What ran: `US-003: Title` in PRD mode, `goal` in goal mode. */
  label: string;
  exitCode: number;
  durationMs: number;
  /** One phrase from the loop's own verdict, e.g. "story complete". */
  outcome: string;
  /** Working-tree paths, or null when the loop could not list them. */
  changedFiles: string[] | null;
  /** Everything the agent printed this iteration. */
  output: string;
  /** Pi's event trace for this iteration; RENDERED into the transcript when given. */
  traceFile?: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8", timeout: 15000, windowsHide: true });
}

/** The commit an iteration starts from, or null when git cannot answer. */
export function gitHead(cwd: string): string | null {
  try { return git(cwd, ["rev-parse", "HEAD"]).trim() || null; } catch { return null; }
}

/**
 * What the AGENT changed since `startSha`: committed and uncommitted tracked
 * files plus new untracked ones, runner artifacts removed. Measured on the first
 * real run: the agent committed its own work, so the working tree alone showed
 * only `__pycache__/` and `trace.jsonl` for an iteration that wrote two files.
 * Null when there is no start commit or git fails ("not listed", never a guess).
 */
export function filesChangedSince(cwd: string, startSha: string | null): string[] | null {
  if (!startSha) return null;
  try {
    const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const all = [...lines(git(cwd, ["diff", "--name-only", startSha])), ...lines(git(cwd, ["ls-files", "--others", "--exclude-standard"]))];
    return [...new Set(all)].filter((f) => !isRunnerArtifact(f));
  } catch {
    return null;
  }
}

/** Per-item caps for a rendered trace: enough to grep, never a copy of a file dump. */
const THINKING_CAP = 2000;
const ARGS_CAP = 1500;
const RESULT_CAP = 3000;

function capText(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}\n[... ${s.length - n} more chars]` : s;
}

/**
 * Pi's `trace.jsonl` as a readable log: what the model thought and said, each
 * tool call and each result. Measured on the first real run: the raw trace is
 * ~8 MB per 3-minute iteration, almost all of it `message_update` streaming
 * deltas, while pi's PRINTED output is only its closing summary -- so neither
 * the raw file nor the printed output is the story. The prompt (the first user
 * message) is skipped: it is already known and would repeat in every file.
 * A line that does not parse (a trace cut off by a timeout kill) is skipped
 * and counted, never fatal: this is subprocess output.
 */
export function renderPiTrace(traceFile: string): string {
  const out: string[] = [];
  let unreadable = 0;
  const textOf = (content: unknown): string =>
    Array.isArray(content)
      ? content.map((c: any) => (c && typeof c.text === "string" ? c.text : "")).filter(Boolean).join("\n")
      : "";
  for (const line of fs.readFileSync(traceFile, "utf-8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let ev: any;
    try { ev = JSON.parse(line); } catch { unreadable++; continue; }
    if (ev.type === "message_end" && ev.message?.role === "assistant" && Array.isArray(ev.message.content)) {
      for (const c of ev.message.content) {
        if (c?.type === "thinking" && c.thinking) out.push(`*Thinking:* ${capText(String(c.thinking).trim(), THINKING_CAP)}`);
        else if (c?.type === "text" && c.text?.trim()) out.push(`**Assistant:** ${c.text.trim()}`);
      }
    } else if (ev.type === "tool_execution_start") {
      out.push(`**Tool call: ${ev.toolName}** \`${capText(JSON.stringify(ev.args ?? {}), ARGS_CAP)}\``);
    } else if (ev.type === "tool_execution_end") {
      const text = textOf(ev.result?.content).trim();
      out.push(`**Result (${ev.toolName})${ev.isError ? " ERROR" : ""}:**\n\`\`\`\n${capText(text, RESULT_CAP)}\n\`\`\``);
    }
  }
  if (unreadable > 0) out.push(`(${unreadable} unreadable trace line(s) skipped)`);
  return out.join("\n\n");
}

/**
 * The handoff FIELDS inside PRD's own `### Handoff` format (`{{HANDOFF_FIELDS}}`
 * in PROMPT.md). Measured: Ornith copied the format in the template and ignored
 * the fields listed in the memory section below it, so with memory on the
 * template itself has to show them. Classic returns the original two lines.
 */
export function prdHandoffFields(on: boolean): string {
  return on
    ? [
        "- Did: [what this iteration completed]",
        "- Changes: [files or artifacts actually changed]",
        "- Decisions: [choices made and why, one line each]",
        "- Open problems: [what is broken or unknown]",
        "- Next step: [the single exact next action]",
        `- Look up: [where to search ${DEVIN_DIR}/ for detail you could not fit, e.g. "iterations/0007.md, grep 'token refresh'"]`,
      ].join("\n")
    : "- Did: [one line on what this iteration completed]\n- Next: [the single most important thing the next iteration should do]";
}

/** Goal mode's handoff shape already has five fields; memory adds the pointer (`{{HANDOFF_LOOKUP}}`). */
export function goalHandoffLookup(on: boolean): string {
  return on ? `\n       - Look up: where the next iteration should search ${DEVIN_DIR}/ for detail you could not fit` : "";
}

/** Create the memory folder and hide it from git. Idempotent. */
export function ensureDevinMemory(cwd: string): void {
  fs.mkdirSync(path.join(cwd, DEVIN_DIR, ITER_DIR), { recursive: true });
  excludeFromGit(cwd, [`${DEVIN_DIR}/`]);
}

/**
 * Hide runner-owned paths from git through `.git/info/exclude` -- local to this
 * clone, never the project's own .gitignore. Idempotent; no repo, no-op.
 */
export function excludeFromGit(cwd: string, entries: string[]): void {
  if (!fs.existsSync(path.join(cwd, ".git"))) return;
  const infoDir = path.join(cwd, ".git", "info");
  fs.mkdirSync(infoDir, { recursive: true });
  const exclude = path.join(infoDir, "exclude");
  let current = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf-8") : "";
  for (const line of entries) {
    if (current.split(/\r?\n/).some((l) => l.trim() === line)) continue;
    const add = (current === "" || current.endsWith("\n") ? "" : "\n") + line + "\n";
    fs.appendFileSync(exclude, add, "utf-8");
    current += add;
  }
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function describeExit(code: number): string {
  return code === TIMEOUT_EXIT ? `exit ${code} (TIMED OUT)` : `exit ${code}`;
}

function describeFiles(files: string[] | null, max: number): string {
  if (files === null) return "not listed (see the git checkpoint)";
  if (files.length === 0) return "none";
  const shown = files.slice(0, max).join(", ");
  return files.length > max ? `${files.length} (${shown}, ...)` : `${files.length} (${shown})`;
}

/** Next transcript number: one past the highest on disk, so runs never overwrite. */
function nextSequence(iterDir: string): number {
  const nums = fs.readdirSync(iterDir)
    .map((f) => /^(\d+)\.md$/.exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  return nums.length === 0 ? 1 : Math.max(...nums) + 1;
}

/**
 * Save one iteration: transcript file, index line, and the runner record the
 * caller appends to progress.md. Returns both paths relative to `cwd`.
 */
export function recordIteration(
  cwd: string,
  rec: IterationRecord,
): { transcript: string; runnerRecord: string } {
  const iterDir = path.join(cwd, DEVIN_DIR, ITER_DIR);
  const seq = String(nextSequence(iterDir)).padStart(4, "0");
  const transcript = `${DEVIN_DIR}/${ITER_DIR}/${seq}.md`;
  const when = new Date().toISOString();

  fs.writeFileSync(path.join(cwd, transcript), [
    `# Transcript ${seq} -- loop iteration ${rec.iteration}`,
    "",
    `- When: ${when}`,
    `- What: ${rec.label}`,
    `- Result: ${describeExit(rec.exitCode)}, ${formatDuration(rec.durationMs)}, ${rec.outcome}`,
    `- Files changed: ${describeFiles(rec.changedFiles, 50)}`,
    "",
    ...(rec.traceFile && fs.existsSync(rec.traceFile)
      ? ["## What happened (from the agent's event trace)", "", renderPiTrace(rec.traceFile), ""]
      : []),
    "## Agent output",
    "",
    rec.output,
    "",
  ].join("\n"), "utf-8");

  const indexLine = `- ${seq} | iter ${rec.iteration} | ${rec.label} | ${describeExit(rec.exitCode)} | ` +
    `${formatDuration(rec.durationMs)} | ${rec.outcome} | files: ${describeFiles(rec.changedFiles, 4)} | ${transcript}`;
  fs.appendFileSync(path.join(cwd, DEVIN_DIR, INDEX_FILE), indexLine + "\n", "utf-8");

  const runnerRecord = [
    `### Runner record (iteration ${rec.iteration})`,
    `- Written by the loop, not the agent. What: ${rec.label}`,
    `- Result: ${describeExit(rec.exitCode)}, ${formatDuration(rec.durationMs)}, ${rec.outcome}` +
      (rec.exitCode === TIMEOUT_EXIT ? " -- the agent was stopped, so its own handoff may be missing" : ""),
    `- Files changed: ${describeFiles(rec.changedFiles, 20)}`,
    `- Full transcript: ${transcript}`,
  ].join("\n");

  return { transcript, runnerRecord };
}

/**
 * Put the memory section into an assembled prompt: at `{{DEVIN_BLOCK}}` when the
 * template has one, else at the END. Off (`--classic`): the placeholder becomes ""
 * and nothing is appended, so the prompt is byte-identical to the pre-memory one.
 *
 * Appending rather than refusing is deliberate: memory is the DEFAULT, and
 * workflow branches run on their own generated templates, the ones already on
 * disk written before the placeholder existed.
 */
export function applyDevinBlock(prompt: string, cwd: string, on: boolean): string {
  const placeholder = /\{\{DEVIN_BLOCK\}\}/g;
  if (!on) return prompt.replace(placeholder, "");
  const block = devinPromptBlock(cwd);
  return prompt.includes("{{DEVIN_BLOCK}}")
    ? prompt.replace(placeholder, () => block)
    : prompt.replace(/\s*$/, "\n") + block;
}

/**
 * The prompt section, a whole section with its own heading. Placed by
 * `applyDevinBlock`, which substitutes "" when memory is off.
 */
export function devinPromptBlock(cwd: string): string {
  const indexPath = path.join(cwd, DEVIN_DIR, INDEX_FILE);
  const lines = fs.existsSync(indexPath)
    ? fs.readFileSync(indexPath, "utf-8").split(/\r?\n/).filter(Boolean)
    : [];
  const tail = lines.slice(-INDEX_TAIL_LINES);
  const older = lines.length - tail.length;
  const indexView = lines.length === 0
    ? "(no earlier iterations yet)"
    : (older > 0 ? `(${older} older entries are in ${DEVIN_DIR}/${INDEX_FILE})\n` : "") + tail.join("\n");
  const iterDir = path.join(cwd, DEVIN_DIR, ITER_DIR);
  const own = fs.existsSync(iterDir) ? String(nextSequence(iterDir)).padStart(4, "0") : "0001";

  return [
    "",
    "## Full history (`" + DEVIN_DIR + "/`)",
    "",
    "Every earlier iteration's complete output is saved on disk. It is NOT in this",
    "prompt: search it when you need a detail the handoff and progress log do not",
    "give you -- why something was decided, an exact error, a command that worked.",
    "",
    `- \`${DEVIN_DIR}/${INDEX_FILE}\`: one line per iteration (what ran, result, files, transcript path).`,
    `- \`${DEVIN_DIR}/${ITER_DIR}/NNNN.md\`: the full transcript of iteration NNNN.`,
    "- Search, do not read whole: grep for a file name, an error message or a keyword,",
    "  then open only the transcript that matches.",
    "",
    "Recent iterations:",
    "",
    indexView,
    "",
    `This iteration's own output will be saved as \`${DEVIN_DIR}/${ITER_DIR}/${own}.md\` when you finish,`,
    "so a `Look up:` line may point at it.",
    "",
    "Your `### Handoff` block MUST use these fields, one line each:",
    "",
    "- Did: what this iteration completed",
    "- Changes: files or artifacts actually changed",
    "- Decisions: choices made and why",
    "- Open problems: what is broken or unknown",
    "- Next step: the single exact next action",
    "- Look up: where the next iteration should search for detail you could not fit,",
    `  e.g. "auth decision: ${DEVIN_DIR}/${ITER_DIR}/0007.md, grep 'token refresh'"`,
    "",
  ].join("\n");
}
