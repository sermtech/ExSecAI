/**
 * Workspace Loop - Living task list with plan-before-execute and review queue
 *
 * Core idea: A persistent, living task list where items are worked through iteratively.
 * Each item goes through: todo -> planned -> in-progress -> review -> done
 * The agent plans before executing, and completed items go to a review queue for user approval.
 * Knowledge is accumulated across iterations in knowledge.md.
 */

import * as fs from "fs";
import * as path from "path";
import { resolveDataRoot } from "../core/data-root.js";
import { loadAgentRole, renderAgentRoleBlock } from "../core/agent-role.js";

// These are injected by ralph.ts at import time via the init() function
let spawnAndCapture: any;
let initProgressFile: any;
let printBanner: any;
let assembleGuardrails: (layers: Array<[string, string]>) => string;
let readTrimmed: (filePath: string) => string;
let sleep: any;
let PROJECT_ROOT: string; // CODE_ROOT (repo): skills/node_modules
let DATA_ROOT: string;    // ExSecAI instance data: CONFIG/TASKS/AGENTS

export function init(deps: {
  spawnAndCapture: any;
  initProgressFile: any;
  printBanner: any;
  assembleGuardrails: (layers: Array<[string, string]>) => string;
  readTrimmed: (filePath: string) => string;
  sleep: any;
  PROJECT_ROOT: string;
}): void {
  spawnAndCapture = deps.spawnAndCapture;
  initProgressFile = deps.initProgressFile;
  printBanner = deps.printBanner;
  assembleGuardrails = deps.assembleGuardrails;
  readTrimmed = deps.readTrimmed;
  sleep = deps.sleep;
  PROJECT_ROOT = deps.PROJECT_ROOT;
  DATA_ROOT = resolveDataRoot({ codeRoot: PROJECT_ROOT });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface WorkspaceConfig {
  agent: any;
  workspacePath: string;
  promptPath: string;
  progressPath: string;
  maxIterations: number;
  timeoutMs: number;
  delayMs: number;
  dryRun: boolean;
  verbose: boolean;
  verifyEdits: boolean;
  modelSpec?: string;
  executionMode: "autonomous" | "on-demand";
  noGit: boolean;
  notifyOnItemComplete: boolean;
}

export interface WorkspaceItem {
  id: string;
  title: string;
  priority: number;
  status: "todo" | "planned" | "in-progress" | "review" | "done" | "skipped";
  tags: string[];
  agent?: string;
  prompt?: string;
  template?: string;
  skills?: string[];
  description: string;
  acceptance: string[];
  rawSection: string;
}

interface WorkspaceState {
  iterations: number;
  executionMode: string;
  itemsTotal: number;
  itemsDone: number;
  itemsInReview: number;
  itemsSkipped: number;
  currentItemId: string | null;
  history: Array<{
    iteration: number;
    itemId: string;
    outcome: string;
    plan: string;
    durationSec: number;
  }>;
}

interface ItemReferences {
  promptContent: string;
  templateContent: string;
  agentRole: string;
  skillsDocs: string;
}

// ---------------------------------------------------------------------------
// Workspace Parsing
// ---------------------------------------------------------------------------

/**
 * Parse workspace.md into structured items array.
 * Items are separated by `---` and start with `### WI-NNN:`.
 */
export function parseWorkspace(content: string): { context: string; items: WorkspaceItem[] } {
  const items: WorkspaceItem[] = [];

  // Extract the ## Context section
  let context = "";
  const contextMatch = content.match(/^## Context\s*\n([\s\S]*?)(?=\n## Items|\n## )/m);
  if (contextMatch) {
    context = contextMatch[1].trim();
  }

  // Split on item headers
  const itemRegex = /^###\s+(WI-\d+):\s*(.+?)(?:\s*\[Priority:\s*(\d+)\])?\s*$/gm;
  const matches: Array<{ id: string; title: string; priority: number; start: number }> = [];
  let match;
  while ((match = itemRegex.exec(content)) !== null) {
    matches.push({
      id: match[1],
      title: match[2].trim(),
      priority: parseInt(match[3] || "99", 10),
      start: match.index,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : content.length;
    const section = content.slice(m.start, nextStart);

    // Parse Status field
    const statusMatch = section.match(/^Status:\s*(\S+)/m);
    const status = (statusMatch?.[1]?.toLowerCase() || "todo") as WorkspaceItem["status"];

    // Parse Tags field
    const tagsMatch = section.match(/^Tags:\s*(.+)/m);
    const tags = tagsMatch ? tagsMatch[1].split(",").map(t => t.trim()).filter(Boolean) : [];

    // Parse Agent field
    const agentMatch = section.match(/^Agent:\s*(.+)/m);
    const agent = agentMatch ? agentMatch[1].trim() : undefined;

    // Parse Prompt field
    const promptMatch = section.match(/^Prompt:\s*(.+)/m);
    const prompt = promptMatch ? promptMatch[1].trim() : undefined;

    // Parse Template field
    const templateMatch = section.match(/^Template:\s*(.+)/m);
    const template = templateMatch ? templateMatch[1].trim() : undefined;

    // Parse Skills field
    const skillsMatch = section.match(/^Skills:\s*(.+)/m);
    const skills = skillsMatch ? skillsMatch[1].split(",").map(s => s.trim()).filter(Boolean) : undefined;

    // Parse Acceptance criteria
    const acceptance: string[] = [];
    const acceptanceSection = section.match(/^Acceptance:\s*\n((?:\s*-\s+.+\n?)*)/m);
    if (acceptanceSection) {
      const lines = acceptanceSection[1].split("\n");
      for (const line of lines) {
        const bullet = line.match(/^\s*-\s+(.+)/);
        if (bullet) acceptance.push(bullet[1].trim());
      }
    }

    // Extract description: everything between header+fields and acceptance/separator
    // Remove the header line, known fields, and acceptance section
    const descLines: string[] = [];
    const sectionLines = section.split("\n");
    let pastHeader = false;
    let inAcceptance = false;
    const fieldPattern = /^(Status|Tags|Agent|Prompt|Template|Skills):\s/;
    for (const line of sectionLines) {
      if (line.match(/^###\s+WI-\d+:/)) { pastHeader = true; continue; }
      if (!pastHeader) continue;
      if (line.trim() === "---") break;
      if (fieldPattern.test(line)) continue;
      if (/^Acceptance:\s*$/.test(line)) { inAcceptance = true; continue; }
      if (inAcceptance && /^\s*-\s+/.test(line)) continue;
      if (inAcceptance && !/^\s*-\s+/.test(line)) inAcceptance = false;
      descLines.push(line);
    }
    const description = descLines.join("\n").trim();

    items.push({
      id: m.id,
      title: m.title,
      priority: m.priority,
      status,
      tags,
      agent,
      prompt,
      template,
      skills,
      description,
      acceptance,
      rawSection: section,
    });
  }

  return { context, items };
}

/**
 * Find the next item to work on: filter todo|planned, sort by priority.
 */
export function findNextWorkspaceItem(items: WorkspaceItem[]): WorkspaceItem | null {
  // Prefer planned items (ready for execution) over todo items (need planning)
  const planned = items
    .filter(i => i.status === "planned" || i.status === "in-progress")
    .sort((a, b) => a.priority - b.priority);
  if (planned.length > 0) return planned[0];

  const todo = items
    .filter(i => i.status === "todo")
    .sort((a, b) => a.priority - b.priority);
  return todo[0] || null;
}

/**
 * Resolve Prompt, Template, Agent, and Skills references for an item.
 */
export function resolveItemReferences(item: WorkspaceItem, dataRoot: string, codeRoot: string): ItemReferences {
  const refs: ItemReferences = {
    promptContent: "",
    templateContent: "",
    agentRole: "",
    skillsDocs: "",
  };

  // Resolve Prompt: field -> TASKS/PROMPTS/<name>.md
  if (item.prompt) {
    const promptPath = path.join(dataRoot, "TASKS", "PROMPTS", `${item.prompt}.md`);
    if (fs.existsSync(promptPath)) {
      let content = fs.readFileSync(promptPath, "utf-8");
      // Simple variable resolution: {{date}}
      content = content.replace(/\{\{date\}\}/gi, new Date().toISOString().slice(0, 10));
      refs.promptContent = `## Prompt Library Instructions\n\n${content.trim()}`;
    }
  }

  // Resolve Template: field -> direct path under project root
  if (item.template) {
    const templatePath = path.join(dataRoot, item.template);
    if (fs.existsSync(templatePath)) {
      const content = fs.readFileSync(templatePath, "utf-8");
      refs.templateContent = `## Task Template Reference\n\n${content.trim()}`;
    }
  }

  // Resolve Agent: field -> AGENTS/<name>.md via the shared reader, which strips
  // frontmatter (config, not prompt text) and THROWS on a missing file. This used
  // to skip silently, so a typo in Agent: cost the loop its persona for every
  // iteration with nothing logged.
  if (item.agent) {
    const { body, memory, skills } = loadAgentRole(path.join(dataRoot, "AGENTS"), item.agent);
    refs.agentRole = `## Agent Role
${renderAgentRoleBlock(item.agent, body, memory, skills)}`;
  }

  // Resolve Skills: field -> load SKILL.md from .pi/skills/ or .claude/skills/
  if (item.skills && item.skills.length > 0) {
    const skillDocs: string[] = [];
    for (const skillName of item.skills) {
      const searchDirs = [
        path.join(codeRoot, ".pi", "skills", skillName),
        path.join(codeRoot, ".claude", "skills", skillName),
      ];
      for (const dir of searchDirs) {
        const skillMd = path.join(dir, "SKILL.md");
        if (fs.existsSync(skillMd)) {
          const content = fs.readFileSync(skillMd, "utf-8");
          skillDocs.push(`### Skill: ${skillName}\n\n${content.trim()}`);
          break;
        }
      }
    }
    if (skillDocs.length > 0) {
      refs.skillsDocs = `## Available Skills\n\n${skillDocs.join("\n\n---\n\n")}`;
    }
  }

  return refs;
}

// ---------------------------------------------------------------------------
// Prompt Building
// ---------------------------------------------------------------------------

function buildWorkspacePrompt(
  config: WorkspaceConfig,
  item: WorkspaceItem,
  refs: ItemReferences,
  progress: string,
  knowledge: string,
  context: string,
  iteration: number,
  maxIterations: number,
): string {
  const templatePath = config.promptPath;
  let template = fs.readFileSync(templatePath, "utf-8");

  const cwd = path.dirname(path.resolve(config.workspacePath));

  const guardrails = assembleGuardrails([
    ["System Rules", readTrimmed(path.join(DATA_ROOT, "CONFIG", "global-guardrails.md"))],
    ["Workspace Rules", readTrimmed(path.join(cwd, "guardrails.md"))],
  ]);

  const steeringRaw = readTrimmed(path.join(cwd, "steering.md"));
  const steering = steeringRaw
    ? "## Steering Directives (PRIORITY - address before scheduled items)\n\n" + steeringRaw
    : "";

  // Determine phase
  const isPlanning = item.status === "todo";
  const phaseInstruction = isPlanning
    ? "generate a brief execution plan for the item below"
    : "execute the plan for the item below";

  const phaseDetails = isPlanning
    ? [
        "### Planning Phase",
        "",
        "1. Read the item description and acceptance criteria carefully",
        "2. Generate a brief 3-5 step execution plan",
        "3. Update the item's Status from `todo` to `planned` in workspace.md",
        "4. Write your plan to progress.md under the current iteration heading",
        "5. Do NOT execute the plan yet -- only plan this iteration",
      ].join("\n")
    : [
        "### Execution Phase",
        "",
        "1. Read the plan from the progress log for this item",
        "2. Execute each step of the plan",
        "3. Verify all acceptance criteria are met",
        "4. Update the item's Status to `review` in workspace.md",
        "5. Document what was done in progress.md",
        "6. If you cannot complete the item, set Status to `skipped` and document why",
        "",
        "### Knowledge Capture",
        "If you learned something useful for future iterations",
        "(a pattern, a contact detail, a useful approach, a gotcha), wrap it in tags:",
        "<knowledge>What you learned</knowledge>",
        "",
        "The system will persist this for future iterations automatically.",
      ].join("\n");

  // Format the item for the prompt
  const itemBlock = [
    `### ${item.id}: ${item.title} [Priority: ${item.priority}]`,
    `Status: ${item.status}`,
    item.tags.length > 0 ? `Tags: ${item.tags.join(", ")}` : "",
    item.agent ? `Agent: ${item.agent}` : "",
    "",
    item.description,
    "",
    item.acceptance.length > 0 ? "Acceptance:" : "",
    ...item.acceptance.map(a => `- ${a}`),
  ].filter(l => l !== undefined).join("\n");

  template = template
    .replace(/\{\{ITERATION\}\}/g, String(iteration))
    .replace(/\{\{MAX_ITERATIONS\}\}/g, String(maxIterations))
    .replace(/\{\{PHASE_INSTRUCTION\}\}/g, phaseInstruction)
    .replace(/\{\{NEXT_ITEM\}\}/g, itemBlock)
    .replace(/\{\{ITEM_PROMPT\}\}/g, refs.promptContent)
    .replace(/\{\{ITEM_TEMPLATE\}\}/g, refs.templateContent)
    .replace(/\{\{ITEM_AGENT_ROLE\}\}/g, refs.agentRole)
    .replace(/\{\{ITEM_SKILLS\}\}/g, refs.skillsDocs)
    .replace(/\{\{WORKSPACE_CONTEXT\}\}/g, context || "(no workspace context)")
    .replace(/\{\{KNOWLEDGE\}\}/g, knowledge || "(no knowledge yet)")
    .replace(/\{\{PROGRESS\}\}/g, progress || "(no progress yet)")
    .replace(/\{\{GUARDRAILS\}\}/g, guardrails)
    .replace(/\{\{STEERING\}\}/g, steering)
    .replace(/\{\{PHASE_DETAILS\}\}/g, phaseDetails);

  return template;
}

// ---------------------------------------------------------------------------
// State Management
// ---------------------------------------------------------------------------

function readWorkspaceState(statePath: string): WorkspaceState {
  if (fs.existsSync(statePath)) {
    try {
      return JSON.parse(fs.readFileSync(statePath, "utf-8"));
    } catch { /* fall through */ }
  }
  return {
    iterations: 0,
    executionMode: "autonomous",
    itemsTotal: 0,
    itemsDone: 0,
    itemsInReview: 0,
    itemsSkipped: 0,
    currentItemId: null,
    history: [],
  };
}

function updateWorkspaceState(
  statePath: string,
  items: WorkspaceItem[],
  iteration: number,
  itemId: string,
  outcome: string,
  plan: string,
  durationSec: number,
  executionMode: string,
): void {
  const state = readWorkspaceState(statePath);
  state.iterations = iteration;
  state.executionMode = executionMode;
  state.itemsTotal = items.length;
  state.itemsDone = items.filter(i => i.status === "done").length;
  state.itemsInReview = items.filter(i => i.status === "review").length;
  state.itemsSkipped = items.filter(i => i.status === "skipped").length;
  state.currentItemId = itemId;
  state.history.push({ iteration, itemId, outcome, plan, durationSec });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf-8");
}

// ---------------------------------------------------------------------------
// Knowledge Extraction
// ---------------------------------------------------------------------------

/**
 * Extract <knowledge>...</knowledge> tags from agent output.
 */
export function extractKnowledge(output: string): string[] {
  const entries: string[] = [];
  const regex = /<knowledge>([\s\S]*?)<\/knowledge>/g;
  let match;
  while ((match = regex.exec(output)) !== null) {
    const entry = match[1].trim();
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Append knowledge entries to knowledge.md.
 */
function appendKnowledge(knowledgePath: string, entries: string[]): void {
  if (entries.length === 0) return;

  let existing = "";
  if (fs.existsSync(knowledgePath)) {
    existing = fs.readFileSync(knowledgePath, "utf-8");
  } else {
    existing = "# Workspace Knowledge\n\nAuto-accumulated learnings from workspace iterations.\n\n";
  }

  const timestamp = new Date().toISOString().slice(0, 16);
  const newEntries = entries.map(e => `- [${timestamp}] ${e}`).join("\n");
  fs.writeFileSync(knowledgePath, existing.trimEnd() + "\n" + newEntries + "\n", "utf-8");
}

// ---------------------------------------------------------------------------
// Notification
// ---------------------------------------------------------------------------

async function sendItemNotification(
  itemId: string,
  itemTitle: string,
  workspaceName: string,
  configDir: string,
): Promise<void> {
  try {
    const { NotificationService } = await import(
      "../dashboard/server/lib/notification-service.js"
    );
    const svc = new NotificationService(configDir);
    await svc.send(
      `Workspace '${workspaceName}': Item '${itemTitle}' (${itemId}) ready for review`,
      "workspace_review",
    );
  } catch {
    // Notification is best-effort -- don't fail the loop
  }
}

// ---------------------------------------------------------------------------
// Main Loop
// ---------------------------------------------------------------------------

export async function runWorkspaceLoop(config: WorkspaceConfig): Promise<void> {
  if (!fs.existsSync(config.workspacePath)) {
    console.error(`[WORKSPACE] Workspace file not found: ${config.workspacePath}`);
    process.exit(1);
  }
  if (!fs.existsSync(config.promptPath)) {
    console.error(`[WORKSPACE] Prompt template not found: ${config.promptPath}`);
    process.exit(1);
  }
  if (!(await config.agent.isAvailable())) {
    console.error(`[WORKSPACE] Agent "${config.agent.name}" is not available.`);
    process.exit(1);
  }

  const cwd = path.dirname(path.resolve(config.workspacePath));
  const statePath = path.join(cwd, "workspace-state.json");
  const knowledgePath = path.join(cwd, "knowledge.md");
  const configDir = path.join(DATA_ROOT, "CONFIG");

  initProgressFile(config.progressPath);

  // Initialize knowledge.md if it doesn't exist
  if (!fs.existsSync(knowledgePath)) {
    fs.writeFileSync(
      knowledgePath,
      "# Workspace Knowledge\n\nAuto-accumulated learnings from workspace iterations.\n\n",
      "utf-8",
    );
  }

  // Auto-register with dashboard
  const loopConfigPath = path.join(cwd, "ralph-loop.json");
  if (!fs.existsSync(loopConfigPath)) {
    const loopsDir = path.join(DATA_ROOT, "CONFIG", "ralph-loops");
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const workspaceContent = fs.readFileSync(config.workspacePath, "utf-8");
    const titleMatch = workspaceContent.match(/^#\s+Workspace:\s*(.+)/m);
    const name = titleMatch ? titleMatch[1].trim() : "Workspace";
    const loopConfig = {
      id,
      name,
      mode: "workspace" as const,
      status: "running" as const,
      agent: config.agent.name,
      directory: cwd.replace(/\\/g, "/"),
      workspaceFile: "workspace.md",
      progressFile: path.basename(config.progressPath),
      executionMode: config.executionMode,
      noGit: config.noGit,
      notifyOnItemComplete: config.notifyOnItemComplete,
      maxIterations: config.maxIterations,
      createdAt: new Date().toISOString(),
      lastRunAt: new Date().toISOString(),
      pid: process.pid,
    };
    fs.writeFileSync(loopConfigPath, JSON.stringify(loopConfig, null, 2), "utf-8");
    if (fs.existsSync(loopsDir)) {
      fs.writeFileSync(
        path.join(loopsDir, `${id}.json`),
        JSON.stringify({ id, directory: loopConfig.directory }, null, 2),
        "utf-8",
      );
    }
    console.log(`[WORKSPACE] Auto-registered with dashboard (id: ${id})`);
  }

  // Clean up stale STUCK file
  const stuckPath = path.join(cwd, "STUCK");
  if (fs.existsSync(stuckPath)) {
    fs.unlinkSync(stuckPath);
    console.log("[WORKSPACE] Removed stale STUCK file from previous run.");
  }

  // Read initial state
  const initialState = readWorkspaceState(statePath);
  const startIter = initialState.iterations + 1;

  // Parse workspace for banner
  const { items: initialItems } = parseWorkspace(fs.readFileSync(config.workspacePath, "utf-8"));
  const todoCount = initialItems.filter(i => i.status === "todo" || i.status === "planned").length;
  const doneCount = initialItems.filter(i => i.status === "done").length;
  const reviewCount = initialItems.filter(i => i.status === "review").length;

  printBanner([
    " Workspace Loop Runner",
    ` Items: ${doneCount} done, ${reviewCount} in review, ${todoCount} todo (${initialItems.length} total)`,
    ` Agent: ${config.agent.name}`,
    ` Mode: ${config.executionMode}`,
    ` Iterations: ${startIter - 1} done, max ${config.maxIterations}`,
  ]);
  console.log("");

  for (let i = startIter; i <= config.maxIterations; i++) {
    // Check for STOP file
    if (fs.existsSync(path.join(cwd, "STOP"))) {
      console.log("[WORKSPACE] STOP file detected. Halting gracefully.");
      break;
    }

    // Re-read workspace.md fresh each iteration
    const workspaceContent = fs.readFileSync(config.workspacePath, "utf-8");
    const { context, items } = parseWorkspace(workspaceContent);

    // Find next item
    const nextItem = findNextWorkspaceItem(items);
    if (!nextItem) {
      // Check if there are items in review
      const inReview = items.filter(i => i.status === "review");
      if (inReview.length > 0) {
        console.log(`[WORKSPACE] No actionable items. ${inReview.length} item(s) awaiting review.`);
      } else {
        console.log("[WORKSPACE] All items are done or skipped.");
        printBanner([" Workspace Loop COMPLETE"]);
      }
      break;
    }

    // Determine phase
    const isPlanning = nextItem.status === "todo";
    const phaseLabel = isPlanning ? "PLANNING" : "EXECUTING";

    console.log("---------------------------------------------------------------");
    console.log(` Workspace Iteration ${i} of ${config.maxIterations}`);
    console.log(` ${phaseLabel}: ${nextItem.id} - ${nextItem.title}`);
    console.log("---------------------------------------------------------------");

    // Resolve references
    const refs = resolveItemReferences(nextItem, DATA_ROOT, PROJECT_ROOT);

    // Read supporting files
    const progress = fs.existsSync(config.progressPath)
      ? fs.readFileSync(config.progressPath, "utf-8")
      : "(no progress yet)";
    const knowledge = fs.existsSync(knowledgePath)
      ? fs.readFileSync(knowledgePath, "utf-8")
      : "(no knowledge yet)";

    // Build prompt
    const prompt = buildWorkspacePrompt(
      config, nextItem, refs, progress, knowledge, context,
      i, config.maxIterations,
    );

    if (config.dryRun) {
      console.log(prompt);
      return;
    }

    // Run agent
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
      console.error(`[WORKSPACE] Iteration ${i} error:`, err);
      result = { output: String(err), exitCode: 1, durationMs: Date.now() - iterStart };
    }

    const durationSec = Math.round((Date.now() - iterStart) / 1000);

    // Extract knowledge from output (execution phase only)
    if (!isPlanning) {
      const knowledgeEntries = extractKnowledge(result.output);
      if (knowledgeEntries.length > 0) {
        appendKnowledge(knowledgePath, knowledgeEntries);
        console.log(`[WORKSPACE] Extracted ${knowledgeEntries.length} knowledge entry/entries.`);
      }
    }

    // Re-read workspace to see status changes the agent made
    const updatedContent = fs.readFileSync(config.workspacePath, "utf-8");
    const { items: updatedItems } = parseWorkspace(updatedContent);
    const updatedItem = updatedItems.find(it => it.id === nextItem.id);
    const outcome = updatedItem?.status || nextItem.status;

    // Update state
    updateWorkspaceState(
      statePath, updatedItems, i, nextItem.id,
      outcome, isPlanning ? "planned" : "executed",
      durationSec, config.executionMode,
    );

    console.log(
      `\n[WORKSPACE] Iteration ${i}: ${nextItem.id} -> ${outcome} (${durationSec}s)`,
    );

    // Send notification if item reached review status
    if (outcome === "review" && config.notifyOnItemComplete) {
      const wsContent = fs.readFileSync(config.workspacePath, "utf-8");
      const titleMatch = wsContent.match(/^#\s+Workspace:\s*(.+)/m);
      const wsName = titleMatch ? titleMatch[1].trim() : "Workspace";
      await sendItemNotification(nextItem.id, nextItem.title, wsName, configDir);
    }

    // On-demand mode: exit after one item phase
    if (config.executionMode === "on-demand") {
      console.log("[WORKSPACE] On-demand mode: pausing after this iteration.");
      break;
    }

    // In autonomous mode with planning phase, continue immediately to execution
    // (no delay between planning and execution of the same item)
    if (isPlanning && outcome === "planned") {
      // Skip delay -- go straight to execution
      continue;
    }

    if (i < config.maxIterations) {
      await sleep(config.delayMs);
    }
  }

  console.log("");
  const finalContent = fs.readFileSync(config.workspacePath, "utf-8");
  const { items: finalItems } = parseWorkspace(finalContent);
  const finalDone = finalItems.filter(i => i.status === "done").length;
  const finalReview = finalItems.filter(i => i.status === "review").length;
  const finalTodo = finalItems.filter(i => i.status === "todo" || i.status === "planned").length;
  printBanner([
    ` Workspace Summary: ${finalDone} done, ${finalReview} in review, ${finalTodo} remaining`,
  ]);
}
