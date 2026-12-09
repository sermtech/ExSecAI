import * as fs from "fs";
import type { PrdStory } from "./ralph.js";
import { spawnCapture, resolveModelFlag } from "./runtime.js";

const PLANNER_TIMEOUT_MS = 3 * 60 * 1000;
const MIN_CHECKBOXES = 2;
const MAX_CHECKBOXES = 10;

export interface PlannerResult {
  success: boolean;
  checkboxes: string[];
  error?: string;
}

function extractCheckboxLines(output: string): string[] {
  const boxes: string[] = [];
  for (const line of output.split("\n")) {
    const m = line.match(/^\s*-\s+\[\s*\]\s+(.+)$/);
    if (m) boxes.push(m[1].trim());
  }
  return boxes;
}

/**
 * Decompose a story with no checkboxes into concrete acceptance criteria.
 * Writes the generated checkboxes into the PRD file directly, tagged with
 * <!-- planner-generated --> so the user can audit or remove them.
 *
 * Only runs when story.checkboxes.length === 0. If the story already has
 * any checkbox (user-authored) this function must NOT be called.
 */
export async function runPlanner(opts: {
  story: PrdStory;
  prdPath: string;
  plannerPromptPath: string;
  cwd: string;
  modelSpec?: string;
  verbose: boolean;
}): Promise<PlannerResult> {
  const { story, prdPath, plannerPromptPath, cwd, modelSpec, verbose } = opts;

  const template = fs.readFileSync(plannerPromptPath, "utf-8");
  const prdContent = fs.readFileSync(prdPath, "utf-8");

  const prompt = template
    .replace(/\{\{STORY_ID\}\}/g, story.id)
    .replace(/\{\{STORY_TITLE\}\}/g, story.title)
    .replace(/\{\{PRD\}\}/g, prdContent);

  const claudeArgs = ["-p", "--dangerously-skip-permissions"];
  const modelFlag = resolveModelFlag(modelSpec);
  if (modelFlag) claudeArgs.push("--model", modelFlag);

  console.log(`[GAN-PLANNER] Decomposing ${story.id}: "${story.title}" into checkboxes...`);

  const result = await spawnCapture(
    "claude", claudeArgs, cwd, PLANNER_TIMEOUT_MS,
    verbose ? (chunk) => process.stdout.write(chunk) : undefined,
    prompt,
  );

  if (result.exitCode === 124) {
    return { success: false, checkboxes: [], error: "Planner timed out" };
  }

  const checkboxes = extractCheckboxLines(result.output);

  if (checkboxes.length < MIN_CHECKBOXES) {
    return {
      success: false,
      checkboxes: [],
      error: `Planner produced ${checkboxes.length} checkbox(es), need at least ${MIN_CHECKBOXES}`,
    };
  }

  const capped = checkboxes.slice(0, MAX_CHECKBOXES);

  // Insert generated checkboxes into PRD, right after the ### US-XXX header line
  const lines = prdContent.replace(/\r\n|\r/g, "\n").split("\n");
  const insertIdx = story.lineStart + 1;
  const newLines = capped.map(cb => `- [ ] ${cb} <!-- planner-generated -->`);
  lines.splice(insertIdx, 0, ...newLines);
  fs.writeFileSync(prdPath, lines.join("\n"), "utf-8");

  console.log(`[GAN-PLANNER] Wrote ${capped.length} checkboxes for ${story.id}.`);
  return { success: true, checkboxes: capped };
}
