/**
 * "SM - Chain Thinker AGENTS - LM Studio", hand-written in the two-tier shape.
 *
 * Wiring is declared above each body; bodies are ordinary TypeScript the graph
 * never reads. `test/roundtrip.test.ts` asserts this file's derived graph matches
 * the real n8n export in `n8n workflow export (not shipped)`.
 *
 * Node ids match the n8n node names so the comparison is exact. The one
 * deliberate difference: n8n needs a separate model node per consumer and holds
 * five identical ones, where this names the model once and points five steps at
 * it. Both sides are normalised by `collapseAttachments` before comparing.
 */

import { attachment, merge, step, trigger, workflow } from '../graph/authoring.ts';
import type { Capabilities } from '../capabilities.ts';
import type { Ctx } from '../graph/contracts.ts';

/** Injected by the runner; the graph never sees it. */
let cap: Capabilities;
export function bindCapabilities(c: Capabilities): void {
  cap = c;
}

const MODEL = 'qwen9b';

/**
 * `authoring.ts` types a body's argument as a plain record; `src/run/execute.ts`
 * passes the `Ctx` from `graph/contracts.ts`. These two readers span that gap.
 * They stay functions instead of an annotation on each body's parameter because
 * `test/roundtrip.test.ts` counts this file's body headers as a literal string,
 * and an annotated parameter is a different string.
 */
function textFrom(ctx: Record<string, unknown>, nodeId: string): string {
  const value = (ctx as unknown as Ctx).inputs[nodeId];
  if (typeof value !== 'string') {
    throw new Error(`"${nodeId}" produced ${typeof value}, not the text this step reads`);
  }
  return value;
}

/** The chat trigger's payload field, the n8n expression `{{ $json.chatInput }}`. */
function chatInput(ctx: Record<string, unknown>): string {
  const payload = (ctx as unknown as Ctx).event.payload as { chatInput?: unknown };
  if (typeof payload?.chatInput !== 'string') {
    throw new Error('the trigger event carries no chatInput');
  }
  return payload.chatInput;
}

export default workflow('chain-thinker', 'SM - Chain Thinker AGENTS - LM Studio', [
  // The credential is a host-side NAME, never an id or a secret. All five n8n
  // model nodes share this one, which is why they collapse to a single node here.
  attachment(MODEL, 'model', { model: 'bartowski/Qwen3.5-9B-Q4_K_L' }, {
    credential: 'OpenAi account',
  }),

  trigger('When chat message received'),

  step(
    'Improve Prompt',
    { after: ['When chat message received'], using: { model: [MODEL] } },
    async (ctx) =>
      cap.llm(
        'improve-prompt',
        `Considering the user's prompt:"${chatInput(ctx)}"\n` +
          'Rewrite the prompt in a more completed way.\n' +
          'Only output the improved prompt, with no introduction.\n',
      ),
  ),

  step(
    'Write Lecture',
    { after: ['Improve Prompt'], using: { model: [MODEL] } },
    async (ctx) =>
      cap.llm('write-lecture', `Output in markdown format\n\n${textFrom(ctx, 'Improve Prompt')}`),
  ),

  step(
    'Review, Bulletpoints',
    { after: ['Write Lecture'], using: { model: [MODEL] } },
    async (ctx) =>
      cap.llm(
        'review-bulletpoints',
        `Please review the following lecture: ${textFrom(ctx, 'Write Lecture')}`,
      ),
  ),

  step(
    'SummaryBp',
    { after: ['Write Lecture'], using: { model: [MODEL] } },
    async (ctx) =>
      cap.llm(
        'summary-bulletpoints',
        `Please give me a one paragraph summary:${textFrom(ctx, 'Write Lecture')}`,
      ),
  ),

  step(
    "Life Applications Erikson's",
    { after: ['Review, Bulletpoints'], using: { model: [MODEL] } },
    async (ctx) =>
      cap.llm(
        'life-applications',
        `Considering the lecture: ${textFrom(ctx, 'Review, Bulletpoints')}`,
      ),
  ),

  // Two edges into each input, exactly as n8n wires it. This is the structure
  // that `after: string[]` could not express.
  merge('Merge', {
    after: [
      { from: 'Write Lecture', port: 0, input: 0 },
      { from: 'Review, Bulletpoints', port: 0, input: 0 },
      { from: 'SummaryBp', port: 0, input: 1 },
      { from: "Life Applications Erikson's", port: 0, input: 1 },
    ],
  }),

  // Present, and deliberately wired to nothing -- faithful to the original,
  // where this node has no inbound edge and the workflow saves nothing.
  step('Google Drive', { credential: 'Google Drive account' }),
]);
