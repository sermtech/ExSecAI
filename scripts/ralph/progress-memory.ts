/**
 * PRD-mode cross-iteration memory (2026-08-06, spike).
 *
 * PRD mode injected the ENTIRE progress.md verbatim into {{PROGRESS}}, uncapped,
 * so a long single-branch run bloated every prompt with the full iteration log --
 * the in-prompt version of context rot. Goal mode already solved the long-run
 * case (a capped tail + a bonus ### Handoff), and its hard-won lesson from a live
 * smoke (2026-07-11) is the load-bearing one: real models FREQUENTLY OMIT the
 * handoff, so the raw TAIL is the reliable carry-forward and the handoff is only a
 * bonus anchor. Do not build a design that depends on the handoff existing.
 *
 * PRD adds one wrinkle goal lacks: a curated `## Codebase Patterns` section at the
 * TOP of progress.md that the prompt promises "is read first by every future
 * iteration". Pure tailing would drop exactly that. So `buildProgressMemory`:
 *   - returns the file VERBATIM when it is under `cap` (every short run -- the
 *     common case today -- is therefore byte-for-byte unchanged, zero regression);
 *   - otherwise assembles: the Codebase Patterns section (always) + the latest
 *     ### Handoff (bonus, when present) + a truncation marker + the last `cap`
 *     chars (the reliable recent log).
 *
 * Self-contained and pure so it is unit-testable without a model. The extractors
 * are intentionally a small copy of goal-loop's; if this spike is adopted, the
 * dedup is to move goal-loop's copies here and import them (a follow-up, kept out
 * of the spike to avoid destabilizing goal mode's own tests).
 */

const PATTERNS_CAP = 2000;
const HANDOFF_CAP = 2000;
const DEFAULT_CAP = 4000;

/** Mask fenced code blocks with spaces (preserving newlines) so headings inside
 * fences are ignored, while raw-line indices still align for content extraction. */
function maskFences(text: string): string {
  return text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, " "));
}

/**
 * Locate a `##`/`###` heading block: the heading is matched on the fence-masked
 * text (so copies inside code fences are ignored) but content is sliced from the
 * RAW lines, verbatim, through the next `##`/`###` heading or EOF.
 */
export function extractHeadingBlock(
  content: string,
  headingRe: RegExp,
  opts: { last?: boolean } = {},
): { block: string; headingLine: string } | null {
  const masked = maskFences(content).split(/\r\n|\r|\n/);
  const raw = content.split(/\r\n|\r|\n/);
  let startIdx = -1;
  for (let i = 0; i < masked.length; i++) {
    if (headingRe.test(masked[i])) {
      startIdx = i;
      if (!opts.last) break;
    }
  }
  if (startIdx === -1) return null;
  let endIdx = raw.length;
  for (let i = startIdx + 1; i < masked.length; i++) {
    if (/^#{2,3}\s+/.test(masked[i])) { endIdx = i; break; }
  }
  return { block: raw.slice(startIdx, endIdx).join("\n").trim(), headingLine: raw[startIdx] };
}

/**
 * The LAST `### Handoff` block in progress content, verbatim, capped at 2000
 * chars (always preserving the `- Next step:` line). Returns null when absent
 * (the loop then degrades to the raw tail). Ignores blocks inside code fences.
 * This is the canonical copy; goal-loop.ts imports it.
 */
export function extractLatestHandoff(
  content: string,
): { block: string; iteration: number | null } | null {
  const found = extractHeadingBlock(content, /^###\s+Handoff\b/, { last: true });
  if (!found) return null;
  let block = found.block;
  const iterMatch = found.headingLine.match(/iteration\s+(\d+)/i);
  const iteration = iterMatch ? parseInt(iterMatch[1], 10) : null;
  if (block.length > HANDOFF_CAP) {
    const nextStep = block.split(/\r\n|\r|\n/).find((l) => /^\s*-\s*Next step:/i.test(l)) || "";
    block = block.slice(0, HANDOFF_CAP).trimEnd();
    if (nextStep && !block.includes(nextStep)) block += "\n" + nextStep;
  }
  return { block, iteration };
}

/** Last `n` chars of `s`, trimmed forward to a line boundary so the first line is
 * never chopped mid-sentence. */
function tailFrom(s: string, n: number): string {
  if (s.length <= n) return s;
  const slice = s.slice(s.length - n);
  const nl = slice.indexOf("\n");
  return (nl >= 0 ? slice.slice(nl + 1) : slice).trimStart();
}

function capBlock(s: string, n: number): string {
  return s.length > n ? s.slice(0, n).trimEnd() + "\n[...]" : s;
}

/**
 * Build the {{PROGRESS}} injection for one PRD iteration.
 *
 * @param content the full progress.md
 * @param opts.cap the verbatim threshold AND the tail budget (default 4000)
 * @returns the file verbatim when short; otherwise Patterns + Handoff + tail.
 */
export function buildProgressMemory(content: string, opts: { cap?: number } = {}): string {
  const cap = opts.cap ?? DEFAULT_CAP;
  if (content.length <= cap) return content;

  const tail = tailFrom(content, cap);
  const parts: string[] = [];

  const patterns = extractHeadingBlock(content, /^##\s+Codebase Patterns\b/i);
  if (patterns && !tail.includes(patterns.block)) {
    parts.push(capBlock(patterns.block, PATTERNS_CAP));
  }

  const handoff = extractLatestHandoff(content);
  if (handoff && !tail.includes(handoff.block)) {
    parts.push(handoff.block);
  }

  parts.push("... [earlier progress log truncated to fit context; the Codebase Patterns above, guardrails.md, and git history hold what is not shown] ...");
  parts.push(tail);

  return parts.join("\n\n");
}

/**
 * The ONE guardrails budget test, shared by goal mode (nudge) and PRD mode
 * (enforced consolidation). Lines are counted the same way in both.
 */
export function isOverGuardrailsBudget(content: string, maxChars: number, maxLines: number): boolean {
  const lineCount = content.split(/\r\n|\r|\n/).length;
  return content.length > maxChars || lineCount > maxLines;
}

/**
 * Return a consolidation directive when guardrails.md is over budget, else ''.
 * Goal mode's mechanical anti-bloat hint (Issue 2); it never truncates the file.
 */
export function guardrailsBudgetNote(content: string, maxChars: number, maxLines: number): string {
  if (!isOverGuardrailsBudget(content, maxChars, maxLines)) return "";
  const lineCount = content.split(/\r\n|\r|\n/).length;
  return `guardrails.md is over budget (${lineCount} lines, ${content.length} chars); before other work, merge duplicate or overlapping lines into fewer lines (keep the (iter N) of the newest source). Do not drop distinct lessons.`;
}

/**
 * Files the RUNNER writes on every iteration. If these counted as work the check
 * would be permanently green -- the trace, the progress log and the state file
 * are rewritten on every single pass, whatever the agent did or did not do.
 */
const RUNNER_ARTIFACT_PATTERNS = [
  /(^|\/)trace\.jsonl$/,
  /(^|\/)progress\.md$/,
  /(^|\/)ralph-state\.json$/,
  /(^|\/)ralph-loop\.(log|json)$/,
  /(^|\/)evolution\//,
  /(^|\/)\.ralph-prompt-.*\.tmp$/,
  /(^|\/)STUCK(-CRITIC)?(\.md)?$/,
  /(^|\/)goal-state\.json$/,
  /(^|\/)evolve-state\.json$/,
  /(^|\/)critic-state\.json$/,
  /(^|\/)guardrails-archive\.md$/,
  /(^|\/)\.ralph-memory\//,   // devin-memory.ts DEVIN_DIR; pinned by ralph-devin-memory.test.js
];

/** True when this path is something the runner wrote, not something the agent made. */
export function isRunnerArtifact(file: string): boolean {
  const f = file.replace(/\\/g, "/").trim();
  return RUNNER_ARTIFACT_PATTERNS.some((re) => re.test(f));
}
