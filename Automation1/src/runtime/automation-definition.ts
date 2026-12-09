import { defineWorkflow, type Workflow } from "openworkflow";

/**
 * Durable step handle passed to every automation run function. The ONLY
 * surface automations may touch to interact with the runtime.
 */
export interface DurableStep {
  run<T>(
    config: { name: string; retryPolicy?: Record<string, unknown> },
    fn: () => Promise<T> | T,
  ): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
}

export interface AutomationDefinition<Input, Output> {
  readonly implementation: Workflow<Input, Output, Input>;
}

export interface AutomationSpec {
  name: string;
  retryPolicy?: {
    maximumAttempts?: number;
    initialInterval?: string;
    maximumInterval?: string;
    backoffCoefficient?: number;
  };
}

/**
 * Bounded parallel fan-out over a fixed item list. Each item runs as its own
 * durable step named `${id}[${index}]`.
 *
 * Absence semantics: `options.concurrency` is OPTIONAL. A missing value means
 * exactly one -- run the items serially. There is no other meaning for
 * absence. When present it must be a positive integer.
 */
export async function forEach<Input, Output>(
  step: DurableStep,
  id: string,
  items: readonly Input[],
  fn: (item: Input, index: number) => Promise<Output>,
  options?: { concurrency?: number },
): Promise<Output[]> {
  const concurrency = options?.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("forEach concurrency must be a positive integer");
  }

  const results: Output[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await step.run({ name: `${id}[${index}]` }, () => fn(items[index], index));
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Explicit durable parallelism over a fixed set of branches. Each branch runs
 * as its own durable step named `${id}[${index}]`. Unlike forEach there is no
 * concurrency cap -- every branch starts at once, bounded only by the branch
 * list itself (the author expresses parallelism explicitly, as Promise.all
 * would in plain code).
 *
 * Failure semantics: the first rejection propagates; sibling branches still
 * ran (we do not cancel them), matching Promise.all.
 */
export async function parallel<Output>(
  step: DurableStep,
  id: string,
  branches: Array<() => Promise<Output> | Output>,
): Promise<Output[]> {
  return Promise.all(
    branches.map((branch, index) =>
      step.run({ name: `${id}[${index}]` }, branch),
    ),
  );
}

/**
 * Facade entry point. Automations call this with a spec and a run function,
 * and receive { input, step }. The returned definition is the only thing the
 * runtime adapter understands.
 */
export function defineAutomation<Input, Output>(
  spec: AutomationSpec,
  fn: (params: { input: Input; step: DurableStep }) => Promise<Output>,
): AutomationDefinition<Input, Output> {
  return {
    implementation: defineWorkflow(
      spec as never,
      fn as never,
    ) as Workflow<Input, Output, Input>,
  };
}

/**
 * Trigger-derived idempotency key, ONE definition site.
 *
 * Shape: `automationId:triggerKind:triggerIdentity:stepId`.
 * `triggerKind` is INSIDE the key so two triggers differing only by kind can
 * never collide. The identity rules follow the carried contract:
 *   email = provider message id; webhook = delivery id/signature;
 *   telegram/whatsapp = chat + message id; schedule = SCHEDULED fire time,
 *   never actual; manual = id minted at trigger time and pinned into the run.
 *
 * runId-based keys are forbidden. The captured store enforces that no key
 * ever starts with "run-" and keys carry at least four trigger-derived
 * segments.
 */
export function deriveKey(
  automationId: string,
  triggerKind: string,
  triggerIdentity: string,
  stepId: string,
): string {
  return `${automationId}:${triggerKind}:${triggerIdentity}:${stepId}`;
}