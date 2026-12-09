export interface JudgeResult {
  pass: boolean;
  reasoning: string;
}

/**
 * Per-criterion generative-verifier prompt (goal mode, Issue 3d-lite). Asks the
 * judge for a YES/NO line per criterion plus a final VERDICT, so a single fuzzy
 * PASS cannot paper over one unmet criterion.
 */
export function buildCriterionJudgePrompt(
  goal: string,
  criteria: string[],
  evidence: string,
): string {
  return [
    "You are a strict reviewer checking whether an AI agent met EACH success criterion.",
    "",
    "## Goal",
    goal,
    "",
    "## Success criteria",
    ...criteria.map((c, i) => `${i + 1}. ${c}`),
    "",
    "## Evidence (the agent's own output, done-evidence block, and handoff)",
    evidence,
    "",
    "## Instructions",
    "For EACH criterion, output exactly one line:",
    "CRITERION <n>: YES|NO - <one-line reason grounded in the evidence>",
    "Then a final line:",
    "VERDICT: PASS|FAIL",
    "PASS only if every criterion is YES. Output nothing else.",
  ].join("\n");
}

/**
 * Prompt for an independent, TOOL-USING completion verifier (goal mode, Issue:
 * false-DONE hole). Unlike the text judge, this verifier must inspect the ACTUAL
 * workspace with read-only tools rather than trust the agent's evidence block --
 * that is what catches a fabricated "cat e.txt -> e.txt" for a file that does not
 * exist. Reuses the CRITERION/VERDICT format (parseCriterionJudgeResponse).
 */
export function buildVerifyPrompt(goal: string, criteria: string[]): string {
  return [
    "You are a strict independent verifier. An AI agent claims the goal below is",
    "COMPLETE. Do NOT trust its claims. Using your READ-ONLY tools (read, grep,",
    "find, ls), check EACH success criterion against the ACTUAL current state of",
    "the workspace and report what you actually observe.",
    "",
    "## Goal",
    goal,
    "",
    "## Success criteria",
    ...criteria.map((c, i) => `${i + 1}. ${c}`),
    "",
    "## Output (exactly this, nothing else)",
    "For EACH criterion, one line:",
    "CRITERION <n>: YES|NO - <what you actually observed in the workspace>",
    "Then a final line:",
    "VERDICT: PASS|FAIL",
    "PASS only if you independently confirmed every criterion is YES.",
  ].join("\n");
}

/**
 * Parse the per-criterion judge response. PASS requires an explicit
 * `VERDICT: PASS` AND zero `NO` criterion lines. Anything malformed is FAIL,
 * fail-closed.
 *
 * The reasoning is the CRITERION and VERDICT lines themselves, not the head of
 * the output: harnesses print noise first (pi's extension banners took ~110 of
 * the old 300-char slice), and on a FAIL these reasons are what the next
 * iteration is told to fix.
 */
export function parseCriterionJudgeResponse(response: string): JudgeResult {
  const trimmed = response.trim();
  const verdict = trimmed.match(/VERDICT:\s*(PASS|FAIL)/i);
  const noCount = (trimmed.match(/CRITERION\s+\d+:\s*NO\b/gi) || []).length;
  const verdictLines = (trimmed.match(/^\s*(CRITERION\s+\d+:.*|VERDICT:.*)$/gim) || [])
    .map((l: string) => l.trim())
    .join("\n")
    .slice(0, 2000);
  if (verdict && verdict[1].toUpperCase() === "PASS" && noCount === 0) {
    return { pass: true, reasoning: verdictLines };
  }
  if (verdict) {
    return { pass: false, reasoning: verdictLines };
  }
  return { pass: false, reasoning: "Judge response missing VERDICT: " + trimmed.slice(-200) };
}
