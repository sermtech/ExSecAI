/**
 * CapabilitySet -- ONE definition site for plan wording, the write badge,
 * and the preview disposition of every capability the engine can call.
 *
 * Anything that renders a capability (plan wording in drafts, the write
 * badge in the workspace, preview behavior before approval) reads from this
 * map. A descriptor must never be hand-typed in two places; the drift test
 * in test/capability-set.test.ts guards the invariants.
 */
export type CapabilityMode = "read" | "write" | "model";
export type PreviewDisposition = "read" | "captured" | "costed";

export interface CapabilityDescriptor {
  id: string;
  label: string;
  planWording: string;
  mode: CapabilityMode;
  /** write badge: true when this capability performs an outward write. */
  writes: boolean;
  /**
   * preview disposition: "read" runs for real later, "captured" is never
   * performed and recorded instead, "costed" shows budget/quota in preview.
   */
  previewDisposition: PreviewDisposition;
  requiresIdempotencyKey: boolean;
}

export const CAPABILITY_SET: Record<string, CapabilityDescriptor> = {
  "records.read": {
    id: "records.read",
    label: "Read fixture record",
    planWording: "Read the incoming fixture record",
    mode: "read",
    writes: false,
    previewDisposition: "read",
    requiresIdempotencyKey: false,
  },
  "llm.extract": {
    id: "llm.extract",
    label: "Extract action items",
    planWording: "Extract action items from the minutes",
    mode: "model",
    writes: false,
    previewDisposition: "costed",
    requiresIdempotencyKey: false,
  },
  "http.get": {
    id: "http.get",
    label: "Research item",
    planWording: "Research the item",
    mode: "read",
    writes: false,
    previewDisposition: "read",
    requiresIdempotencyKey: false,
  },
  "task.create": {
    id: "task.create",
    label: "Create task",
    planWording: "Create a task",
    mode: "write",
    writes: true,
    previewDisposition: "captured",
    requiresIdempotencyKey: true,
  },
  "message.send": {
    id: "message.send",
    label: "Send summary",
    planWording: "Send a summary message",
    mode: "write",
    writes: true,
    previewDisposition: "captured",
    requiresIdempotencyKey: true,
  },
};

export const capabilityIds: readonly string[] = Object.keys(CAPABILITY_SET).sort();

export function capability(id: string): CapabilityDescriptor {
  const descriptor = CAPABILITY_SET[id];
  if (!descriptor) throw new Error(`Unknown capability: ${id}`);
  return descriptor;
}