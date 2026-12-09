import {
  automationDetailSchema,
  runDetailSchema,
  type AutomationDetail,
  type RunDetail,
} from "./contracts.js";
import { computeSourceSpans } from "./spans.js";

// Canonical source mirror of the engine's Board-action workflow (see
// src/workflows/board-pipeline.ts). The drift test asserts the fixture text
// matches the real engine source so the workspace never renders a stale copy.
const sourceText = `import { defineAutomation, deriveKey, forEach } from "../runtime/automation-definition.js";

const workflow = defineAutomation<BoardEvent, { research: { id: string; note: string }[] }>(
  {
    name: "board-action-research",
    retryPolicy: {
      maximumAttempts: 3,
      initialInterval: "10ms",
      maximumInterval: "10ms",
      backoffCoefficient: 1,
    },
  },
  async ({ input, step }) => {
    const items = await step.run({ name: "read-and-extract" }, () =>
      options.capabilities.extract(input),
    );

    if (items.length === 0) return { research: [] };
    if (items.length > 10) throw new Error("Board actions exceed the maximum of 10 items");

    const research = await forEach(
      step,
      "research",
      items.filter((item) => item.requiresResearch),
      (item) => options.capabilities.research(item),
      { concurrency: 2 },
    );

    await step.sleep("short-pause", options.sleep);

    await Promise.all(
      items.map((item) =>
        step.run({ name: \`task:\${item.id}\` }, () =>
          options.capabilities.task.create({
            title: item.title,
            idempotencyKey: deriveKey("board-actions", "email", triggerIdentity, \`task:\${item.id}\`),
          }),
        ),
      ),
    );

    await step.run({ name: "notify" }, () =>
      options.capabilities.message.send({
        text: \`Created \${items.length} board tasks\`,
        idempotencyKey: deriveKey("board-actions", "email", triggerIdentity, "notify"),
      }),
    );

    return { research };
  },
);`;

// Spans computed from the source text by marker search. Every node anchors to
// the substring its label describes; assert marker presence in the drift test.
const spans = computeSourceSpans(sourceText, [
  { nodeId: "read", marker: "read-and-extract" },
  { nodeId: "branch", marker: "items.length > 10" },
  { nodeId: "research", marker: "concurrency: 2" },
  { nodeId: "pause", marker: "short-pause" },
  { nodeId: "tasks", marker: "capabilities.task.create" },
  { nodeId: "notify", marker: "capabilities.message.send" },
]);

const definitionNodes = [
  { id: "read", label: "Read and extract", kind: "function", source: spans.get("read")!, editable: false, capabilityIds: ["records.read", "llm.extract"] },
  { id: "branch", label: "Too many items?", kind: "function", source: spans.get("branch")!, editable: false },
  { id: "research", label: "Research marked items", kind: "for_each", source: spans.get("research")!, editable: false, capabilityIds: ["http.get"] },
  { id: "pause", label: "Short pause", kind: "sleep", source: spans.get("pause")!, editable: false },
  { id: "tasks", label: "Create tasks", kind: "for_each", source: spans.get("tasks")!, editable: false, capabilityIds: ["task.create"] },
  { id: "notify", label: "Notify", kind: "function", source: spans.get("notify")!, editable: false, capabilityIds: ["message.send"] },
];

const definitionEdges = [
  { id: "read-branch", from: "read", to: "branch", kind: "sequence" as const },
  { id: "branch-research", from: "branch", to: "research", kind: "branch_false" as const },
  { id: "research-pause", from: "research", to: "pause", kind: "fan_in" as const },
  { id: "pause-tasks", from: "pause", to: "tasks", kind: "wait" as const },
  { id: "tasks-notify", from: "tasks", to: "notify", kind: "sequence" as const },
];

// Sanitized fixture data: no real addresses, tokens, recipients, or content.
const rawRunFixture = {
  id: "run_board_20260907_091402",
  automationId: "board-action-triage",
  revision: "r-4ac91",
  status: "completed",
  triggerIdentity: "board-minutes-2026-09-07",
  attempts: 2,
  startedAt: "2026-09-07T13:14:02.000Z",
  finishedAt: "2026-09-07T13:14:06.242Z",
  durationMs: 4242,
  recovered: false,
  graph: {
    derived: true as const,
    nodes: [
      { ...definitionNodes[0], runStatus: "completed", attempts: 1, durationMs: 184, taken: true },
      { id: "research-0", label: "Research [0]", kind: "for_each", source: spans.get("research")!, editable: false, runStatus: "completed", attempts: 1, durationMs: 608, taken: true },
      { id: "research-1", label: "Research [1]", kind: "for_each", source: spans.get("research")!, editable: false, runStatus: "completed", attempts: 2, durationMs: 780, taken: true },
      { ...definitionNodes[3], runStatus: "completed", attempts: 1, durationMs: 10, taken: true },
      { ...definitionNodes[4], runStatus: "completed", attempts: 1, durationMs: 312, taken: true },
      { ...definitionNodes[5], runStatus: "completed", attempts: 1, durationMs: 96, taken: true },
    ],
    edges: [
      { id: "read-research-0", from: "read", to: "research-0", kind: "branch_false" },
      { id: "read-research-1", from: "read", to: "research-1", kind: "branch_false" },
      { id: "research-0-pause", from: "research-0", to: "pause", kind: "fan_in" },
      { id: "research-1-pause", from: "research-1", to: "pause", kind: "fan_in" },
      { id: "pause-tasks", from: "pause", to: "tasks", kind: "wait" },
      { id: "tasks-notify", from: "tasks", to: "notify", kind: "sequence" },
    ],
  },
  steps: [
    { id: "attempt-1", stableStepId: "read-and-extract", label: "Read and extract", kind: "function", status: "completed", attempt: 1, source: spans.get("read")!, durationMs: 184 },
    { id: "attempt-2", stableStepId: "research[0]", label: "Research [0]", kind: "for_each", status: "completed", attempt: 1, source: spans.get("research")!, durationMs: 608 },
    { id: "attempt-3", stableStepId: "research[1]", label: "Research [1]", kind: "for_each", status: "completed", attempt: 2, source: spans.get("research")!, durationMs: 780, error: { message: "ECONNRESET", retryable: true } },
    { id: "attempt-4", stableStepId: "short-pause", label: "Short pause", kind: "sleep", status: "completed", attempt: 1, source: spans.get("pause")!, durationMs: 10 },
    { id: "attempt-5", stableStepId: "task:<item-id>", label: "Create tasks", kind: "for_each", status: "completed", attempt: 1, source: spans.get("tasks")!, durationMs: 312 },
    { id: "attempt-6", stableStepId: "notify", label: "Notify", kind: "function", status: "completed", attempt: 1, source: spans.get("notify")!, durationMs: 96 },
  ],
};

export const boardActionRun: RunDetail = runDetailSchema.parse(rawRunFixture);

export const boardActionAutomation: AutomationDetail = automationDetailSchema.parse({
  id: "board-action-triage",
  name: "Board action triage",
  status: "enabled",
  revision: "r-4ac91",
  source: { path: "src/workflows/board-pipeline.ts", revision: "r-4ac91", language: "typescript", text: sourceText },
  trigger: { kind: "email", label: "Board-minutes email, every 15 minutes", identityDescription: "provider message ID" },
  limits: { maxItems: 10, maxSends: 1, maxUsd: 0.05, concurrency: 2 },
  capabilities: [
    { id: "records.read", label: "Read fixture record", mode: "read", writes: false, requiresIdempotencyKey: false },
    { id: "llm.extract", label: "Extract action items", mode: "model", writes: false, requiresIdempotencyKey: false },
    { id: "http.get", label: "Research item", mode: "read", writes: false, requiresIdempotencyKey: false },
    { id: "task.create", label: "Create task", mode: "write", writes: true, requiresIdempotencyKey: true },
    { id: "message.send", label: "Send summary", mode: "write", writes: true, requiresIdempotencyKey: true },
  ],
  outwardActions: [
    { label: "Create Work task", destination: "Work/", idempotency: "trigger_derived" },
    { label: "Send summary", destination: "Telegram", idempotency: "trigger_derived" },
  ],
  health: { state: "healthy", message: "Last run completed 2 minutes ago", nextExpectedAt: "2026-09-07T13:29:00.000Z" },
  graph: { derived: true, nodes: definitionNodes, edges: definitionEdges },
  runs: [
    { id: boardActionRun.id, status: "completed", triggerIdentity: boardActionRun.triggerIdentity, startedAt: boardActionRun.startedAt, finishedAt: boardActionRun.finishedAt, durationMs: boardActionRun.durationMs, recovered: false },
    { id: "run_board_20260906_091400", status: "canceled", triggerIdentity: "board-minutes-2026-09-06", startedAt: "2026-09-06T13:14:00.000Z", durationMs: 914, recovered: false },
  ],
});