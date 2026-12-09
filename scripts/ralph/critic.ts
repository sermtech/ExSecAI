import * as fs from "fs";
import * as path from "path";
import type { PrdStory } from "./ralph.js";
import { spawnCapture, resolveModelFlag } from "./runtime.js";

// Return the [start, end) line range of a story's section in the PRD
// (from its header line through the line before the next `### US-` header).
export function storyLineRange(lines: string[], story: PrdStory): [number, number] {
  let end = lines.length;
  for (let i = story.lineStart + 1; i < lines.length; i++) {
    if (/^###\s+US-/.test(lines[i])) { end = i; break; }
  }
  return [story.lineStart, end];
}

function splitPrdLines(raw: string): string[] {
  return raw.replace(/\r\n|\r/g, "\n").split("\n");
}

const CRITIC_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_JSON_RETRIES = 2;
export const MAX_UNCERTAIN_PER_STORY = 2;

// Critic tool allowlist: read-only access + gated bash (verification commands only)
const CRITIC_ALLOWED_TOOLS = ["Read", "Glob", "Grep", "Bash"];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CriticFinding {
  severity: string;
  file?: string;
  msg: string;
}

export interface CriticVerdict {
  passed: boolean | null; // null = uncertain ("I cannot tell")
  score: number | null;
  findings: CriticFinding[];
  summary: string;
  uncertainReason?: string;
}

// ---------------------------------------------------------------------------
// critic-state.json (separate from ralph-state.json -- tracks uncertain counts)
// ---------------------------------------------------------------------------

interface CriticStateEntry {
  uncertainCount: number;
  lastTranscript?: string;
}

type CriticState = Record<string, CriticStateEntry>;

function loadCriticState(statePath: string): CriticState {
  if (!fs.existsSync(statePath)) return {};
  try { return JSON.parse(fs.readFileSync(statePath, "utf-8")); } catch { return {}; }
}

function saveCriticState(statePath: string, state: CriticState): void {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");
}

export function getCriticUncertainCount(statePath: string, storyId: string): number {
  return loadCriticState(statePath)[storyId]?.uncertainCount ?? 0;
}

export function recordCriticUncertain(statePath: string, storyId: string, transcript: string): void {
  const state = loadCriticState(statePath);
  if (!state[storyId]) state[storyId] = { uncertainCount: 0 };
  state[storyId].uncertainCount += 1;
  state[storyId].lastTranscript = transcript.slice(-4000);
  saveCriticState(statePath, state);
}

export function resetCriticUncertain(statePath: string, storyId: string): void {
  const state = loadCriticState(statePath);
  if (state[storyId]) {
    delete state[storyId].lastTranscript;
    state[storyId].uncertainCount = 0;
  }
  saveCriticState(statePath, state);
}

// ---------------------------------------------------------------------------
// JSON extraction from critic output
// ---------------------------------------------------------------------------

function extractCriticJson(output: string): CriticVerdict | null {
  const matches = [...output.matchAll(/```json\s*([\s\S]*?)```/g)];
  if (matches.length === 0) return null;
  const lastBlock = matches[matches.length - 1][1];
  try {
    const parsed = JSON.parse(lastBlock.trim());
    if (!parsed || typeof parsed !== "object" || !("summary" in parsed)) return null;
    return {
      passed: "passed" in parsed ? (parsed.passed === null ? null : Boolean(parsed.passed)) : null,
      score: typeof parsed.score === "number" ? Math.max(0, Math.min(100, parsed.score)) : null,
      findings: Array.isArray(parsed.findings) ? parsed.findings : [],
      summary: String(parsed.summary || ""),
      uncertainReason: typeof parsed.uncertain_reason === "string" ? parsed.uncertain_reason : undefined,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Checkbox reopening
// ---------------------------------------------------------------------------

/**
 * Flip all `- [x]` lines back to `- [ ]` within the given story's section in the PRD.
 */
export function reopenStoryCheckboxes(prdPath: string, story: PrdStory): void {
  const raw = fs.readFileSync(prdPath, "utf-8");
  const lines = splitPrdLines(raw);
  const [startLine, endLine] = storyLineRange(lines, story);

  let reopened = 0;
  for (let i = startLine; i < endLine; i++) {
    if (/^\s*-\s+\[x\]/i.test(lines[i])) {
      lines[i] = lines[i].replace(/\[x\]/i, "[ ]");
      reopened++;
    }
  }

  fs.writeFileSync(prdPath, lines.join("\n"), "utf-8");
  console.log(`[GAN-CRITIC] Reopened ${reopened} checkbox(es) for ${story.id}.`);
}

// ---------------------------------------------------------------------------
// Critique persistence
// ---------------------------------------------------------------------------

export function persistCritique(ganDir: string, storyId: string, verdict: CriticVerdict): void {
  const lines = [
    `# Critic Feedback for ${storyId}`,
    `Score: ${verdict.score !== null ? `${verdict.score}/100` : "N/A"}`,
    "",
    "## Summary",
    verdict.summary,
    "",
    "## Findings",
  ];
  for (const f of verdict.findings) {
    lines.push(`- [${f.severity.toUpperCase()}]${f.file ? ` \`${f.file}\`` : ""} ${f.msg}`);
  }
  lines.push("", "## Instructions for Generator");
  lines.push("Address ALL findings above before marking checkboxes as complete.");
  lines.push("Pay special attention to HIGH and CRITICAL severity findings.");
  lines.push("", "Verdict: failed");
  fs.writeFileSync(path.join(ganDir, ".last-critique.md"), lines.join("\n"), "utf-8");
}

export function persistPassedVerdict(ganDir: string, storyId: string, score: number | null): void {
  const lines = [
    `# Critic Feedback for ${storyId}`,
    `Score: ${score !== null ? `${score}/100` : "N/A"}`,
    "",
    "## Summary",
    "Critic accepted this story.",
    "",
    "Verdict: passed",
  ];
  fs.writeFileSync(path.join(ganDir, ".last-critique.md"), lines.join("\n"), "utf-8");
}

export function writeStuckCritic(
  ganDir: string,
  storyId: string,
  transcript: string,
  uncertainReason: string,
): void {
  const content = [
    `# STUCK-CRITIC: ${storyId}`,
    "",
    `The critic was unable to evaluate this story after ${MAX_UNCERTAIN_PER_STORY} attempts.`,
    `Uncertain reason: ${uncertainReason}`,
    "",
    "## Resolution steps",
    "1. Review the critic transcript below.",
    "2. Fix the verification command in the PRD ## Rubric section, OR",
    "   add a 'Critic: skip' field to the story to bypass critic evaluation.",
    "3. Delete this file to resume the loop.",
    "",
    `## Last Critic Transcript (last 4000 chars)`,
    transcript.slice(-4000),
  ].join("\n");
  fs.writeFileSync(path.join(ganDir, "STUCK-CRITIC.md"), content, "utf-8");
}

// ---------------------------------------------------------------------------
// Prompt building
// ---------------------------------------------------------------------------

function buildCriticPrompt(
  criticPromptPath: string,
  story: PrdStory,
  prdPath: string,
  ganDir: string,
  rubric: string,
  verificationCommands: string[],
): string {
  const template = fs.readFileSync(criticPromptPath, "utf-8");
  const prdContent = fs.readFileSync(prdPath, "utf-8");

  const prdLines = splitPrdLines(prdContent);
  const [startLine, endLine] = storyLineRange(prdLines, story);
  const storySection = prdLines.slice(startLine, endLine).join("\n");

  const lastCritiquePath = path.join(ganDir, ".last-critique.md");
  const lastCritique = fs.existsSync(lastCritiquePath)
    ? fs.readFileSync(lastCritiquePath, "utf-8")
    : "(No previous critique)";

  return template
    .replace(/\{\{STORY_ID\}\}/g, story.id)
    .replace(/\{\{STORY_TITLE\}\}/g, story.title)
    .replace(/\{\{STORY_SECTION\}\}/g, storySection)
    .replace(/\{\{RUBRIC\}\}/g, rubric || "(No rubric - evaluate based on story checkboxes only)")
    .replace(/\{\{VERIFICATION_COMMANDS\}\}/g, verificationCommands.length > 0 ? verificationCommands.join("\n") : "(No verification commands defined)")
    .replace(/\{\{LAST_CRITIQUE\}\}/g, lastCritique);
}

// ---------------------------------------------------------------------------
// Main critic runner
// ---------------------------------------------------------------------------

export interface RunCriticOpts {
  story: PrdStory;
  prdPath: string;
  criticPromptPath: string;
  cwd: string;
  ganDir: string;
  modelSpec?: string;
  verbose: boolean;
  rubric: string;
  verificationCommands: string[];
}

export interface CriticRunResult {
  verdict: CriticVerdict;
  transcript: string;
  isUncertain: boolean;
}

export async function runCritic(opts: RunCriticOpts): Promise<CriticRunResult> {
  const { story, prdPath, criticPromptPath, cwd, ganDir, modelSpec, verbose, rubric, verificationCommands } = opts;

  const claudeArgs = ["-p", "--dangerously-skip-permissions", "--allowedTools", CRITIC_ALLOWED_TOOLS.join(",")];
  const modelFlag = resolveModelFlag(modelSpec);
  if (modelFlag) claudeArgs.push("--model", modelFlag);

  let transcript = "";
  let verdict: CriticVerdict | null = null;

  for (let attempt = 0; attempt <= MAX_JSON_RETRIES; attempt++) {
    if (attempt > 0) {
      console.log(`[GAN-CRITIC] JSON parse failed on attempt ${attempt}, retrying with reminder...`);
      await new Promise(r => setTimeout(r, 1500));
    }

    const basePrompt = buildCriticPrompt(criticPromptPath, story, prdPath, ganDir, rubric, verificationCommands);
    const prompt = attempt === 0
      ? basePrompt
      : basePrompt + `\n\n---\n\nREMINDER: Your previous response did not contain a valid JSON fenced block. Output ONLY a single \`\`\`json block matching the required schema. No other text after the block.`;

    const result = await spawnCapture(
      "claude", claudeArgs, cwd, CRITIC_TIMEOUT_MS,
      verbose ? (chunk) => process.stdout.write(chunk) : undefined,
      prompt,
    );

    transcript = result.output;

    if (result.exitCode === 124) {
      console.log(`[GAN-CRITIC] Critic timed out for ${story.id}.`);
      return {
        verdict: { passed: null, score: null, findings: [], summary: "Critic timed out", uncertainReason: "timeout" },
        transcript,
        isUncertain: true,
      };
    }

    verdict = extractCriticJson(transcript);
    if (verdict !== null) break;

    if (attempt === MAX_JSON_RETRIES) {
      console.log(`[GAN-CRITIC] Could not parse JSON after ${MAX_JSON_RETRIES + 1} attempt(s).`);
      return {
        verdict: { passed: null, score: null, findings: [], summary: "Malformed critic output after retries", uncertainReason: "malformed_json" },
        transcript,
        isUncertain: true,
      };
    }
  }

  if (!verdict) {
    return {
      verdict: { passed: null, score: null, findings: [], summary: "No verdict produced", uncertainReason: "no_output" },
      transcript,
      isUncertain: true,
    };
  }

  // Explicit uncertainty (passed: null)
  if (verdict.passed === null) {
    console.log(`[GAN-CRITIC] Critic returned passed:null (uncertain): ${verdict.uncertainReason || verdict.summary}`);
    return { verdict, transcript, isUncertain: true };
  }

  const resultLabel = verdict.passed ? "PASS" : "FAIL";
  console.log(`[GAN-CRITIC] Verdict: ${resultLabel} | Score: ${verdict.score ?? "N/A"}/100 | ${verdict.summary}`);
  return { verdict, transcript, isUncertain: false };
}
