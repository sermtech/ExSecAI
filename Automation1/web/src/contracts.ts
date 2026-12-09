import { z } from "zod";

export const sourceSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export const stepStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "canceled",
  "skipped",
  "recovered",
]);

export const stepKindSchema = z.enum([
  "function",
  "sleep",
  "for_each",
  "parallel",
  "child_workflow",
  "signal_send",
  "signal_wait",
  "locked_code",
]);

export const graphNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: stepKindSchema,
  source: sourceSpanSchema,
  editable: z.boolean(),
  lockedReason: z.string().optional(),
  capabilityIds: z.array(z.string()).optional(),
  runStatus: stepStatusSchema.optional(),
  attempts: z.number().int().positive().optional(),
  durationMs: z.number().nonnegative().optional(),
  taken: z.boolean().optional(),
  recovered: z.boolean().optional(),
});

export const graphEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.enum(["sequence", "branch_true", "branch_false", "fan_out", "fan_in", "wait"]),
});

export const runSummarySchema = z.object({
  id: z.string().min(1),
  status: z.enum(["pending", "running", "waiting", "completed", "failed", "canceled", "recovering"]),
  triggerIdentity: z.string().min(1),
  startedAt: z.string().min(1),
  finishedAt: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  recovered: z.boolean(),
});

export const stepAttemptSchema = z.object({
  id: z.string().min(1),
  stableStepId: z.string().min(1),
  label: z.string().min(1),
  kind: stepKindSchema,
  status: stepStatusSchema,
  attempt: z.number().int().positive(),
  source: sourceSpanSchema,
  durationMs: z.number().nonnegative().optional(),
  error: z.object({ message: z.string().min(1), retryable: z.boolean().optional() }).optional(),
  recovered: z.boolean().optional(),
});

export const runDetailSchema = runSummarySchema.extend({
  automationId: z.string().min(1),
  revision: z.string().min(1),
  attempts: z.number().int().nonnegative(),
  steps: z.array(stepAttemptSchema).min(1),
  graph: z.object({
    derived: z.literal(true),
    nodes: z.array(graphNodeSchema).min(1),
    edges: z.array(graphEdgeSchema),
  }),
});

export const automationDetailSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(["draft", "awaiting_approval", "enabled", "paused", "archived"]),
  revision: z.string().min(1),
  source: z.object({
    path: z.string().min(1),
    revision: z.string().min(1),
    language: z.enum(["typescript", "javascript"]),
    text: z.string().min(1),
  }),
  trigger: z.object({
    kind: z.string().min(1),
    label: z.string().min(1),
    identityDescription: z.string().min(1),
  }),
  limits: z.object({
    maxItems: z.number().int().positive(),
    maxSends: z.number().int().positive(),
    maxUsd: z.number().nonnegative(),
    concurrency: z.number().int().positive(),
  }),
  capabilities: z.array(z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    mode: z.enum(["read", "write", "model"]),
    writes: z.boolean(),
    requiresIdempotencyKey: z.boolean(),
  })).min(1),
  outwardActions: z.array(z.object({
    label: z.string().min(1),
    destination: z.string().min(1),
    idempotency: z.literal("trigger_derived"),
  })),
  health: z.object({
    state: z.enum(["healthy", "degraded", "failing", "missed", "unknown"]),
    message: z.string().min(1),
    nextExpectedAt: z.string().optional(),
  }),
  graph: z.object({
    derived: z.literal(true),
    nodes: z.array(graphNodeSchema).min(1),
    edges: z.array(graphEdgeSchema),
  }),
  runs: z.array(runSummarySchema).min(1),
});

export type RunDetail = z.infer<typeof runDetailSchema>;
export type RunSummary = z.infer<typeof runSummarySchema>;
export type AutomationDetail = z.infer<typeof automationDetailSchema>;
export type GraphNode = z.infer<typeof graphNodeSchema>;
export type GraphEdge = z.infer<typeof graphEdgeSchema>;
export type SourceSpan = z.infer<typeof sourceSpanSchema>;