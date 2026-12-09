/**
 * Test doubles for the two things the replicated workflow touches: an LLM and a
 * file write. Both are deterministic and offline, so a run is reproducible and
 * no live account is contacted (AGENTS.md local contract).
 *
 * The LLM double is the seam where a real LM Studio client would go. It is
 * deliberately the ONLY place in the spike that knows a model exists.
 */

export interface LlmCall {
  readonly stepId: string;
  readonly model: string;
  readonly prompt: string;
  /** Present only on live runs. */
  readonly ms?: number;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
}

export interface FileWrite {
  readonly stepId: string;
  readonly name: string;
  readonly content: string;
  readonly idempotencyKey: string;
}

export interface Capabilities {
  /** One LLM turn. Returns the assistant text. */
  llm(stepId: string, prompt: string): Promise<string>;
  /** A captured outward write. Requires a trigger-derived idempotency key. */
  writeFile(args: Omit<FileWrite, 'stepId'> & { stepId: string }): Promise<void>;
  readonly llmCalls: readonly LlmCall[];
  readonly fileWrites: readonly FileWrite[];
}

export const MODEL = 'bartowski/Qwen3.5-9B-Q4_K_L';

/**
 * Deterministic double. The reply echoes the step id and a hash of the prompt so
 * a test can assert WHICH prompt reached the model without pinning prose.
 */
export function createFakeCapabilities(): Capabilities {
  const llmCalls: LlmCall[] = [];
  const fileWrites: FileWrite[] = [];
  const seen = new Set<string>();

  return {
    llmCalls,
    fileWrites,

    async llm(stepId, prompt) {
      llmCalls.push({ stepId, model: MODEL, prompt });
      return `[${stepId}] output for prompt#${hash(prompt)}`;
    },

    async writeFile(args) {
      if (!args.idempotencyKey) {
        throw new Error(`writeFile from step "${args.stepId}" has no idempotency key`);
      }
      if (seen.has(args.idempotencyKey)) return; // at-least-once delivery, once-only effect
      seen.add(args.idempotencyKey);
      fileWrites.push(args);
    },
  };
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
