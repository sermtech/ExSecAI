/**
 * capture-agent.js -- the model behind Organize and Digest.
 *
 * `capture-organizer.js` takes an injected `{ run(prompt) }` so every rule in it
 * is testable without a model. This is the one real implementation of that
 * interface, and it is deliberately the only place in the capture feature that
 * knows an LLM exists.
 *
 * ZERO TOOLS, on purpose, AND IT TAKES BOTH FLAGS. Organizing a transcript is a
 * pure text transform: it reads what it is given and writes prose.
 *
 * `tools: []` alone is NOT enough, which was learned the expensive way. It
 * replaces only the BUILT-IN (coding) set; `bootstrapAgentSession` spreads the
 * SHARED agent tools -- memory_write, create_task -- in regardless. Run against
 * the real model on a two-line fixture transcript, this organizer called
 * `commitment_add` and wrote a commitment into the user's ledger, from a
 * meeting it was only supposed to summarize (2026-07-30). That tool went with
 * the commitment feature, but the writers that remain reach the user's files
 * the same way, so this stays. A pass that reads other people's conversations
 * must not be able to act on them: the design's whole promotion posture is that
 * turning a note into a task or a memory is a CLICK, never automatic.
 *
 * One session PER CALL rather than one long-lived session, because the organizer
 * bounds each call to about 30 transcript-minutes for a reason: carrying hours
 * of prior transcript in a conversation would defeat the bound and drift. The
 * continuity that IS wanted -- extending an open topic instead of restarting it
 * -- is carried explicitly, as the tail of notes.md in the prompt.
 */
import { bootstrapAgentSession } from './agent-bootstrap.js';
import { emptyUsage, addUsage } from '../../../core/usage-accumulator.js';
import { statsLog, updateDailyCost } from '../../../core/cost-tracking.js';

/**
 * @param {string} projectRoot
 * @param {{memoryDir?: string, label?: string}} [opts]
 *   memoryDir enables spend logging (the shared ledger the daily budget and the
 *   Analytics page read). Omitted in tests, where there is no ledger to write.
 * @returns {{run: (prompt: string) => Promise<string>}}
 */
export function createOrganizerAgent(projectRoot, opts = {}) {
  const label = opts.label || 'captures';

  return {
    async run(prompt) {
      const { session } = await bootstrapAgentSession(projectRoot, {
        sessionMode: 'create',
        logPrefix: '[Captures]',
        tools: [],           // no coding tools
        sharedTools: false,  // and no memory/task tools either
      });

      let text = '';
      let usage = emptyUsage();
      const unsubscribe = session.subscribe((event) => {
        if (event.type !== 'message_update' || !event.assistantMessageEvent) return;
        const ame = event.assistantMessageEvent;
        if (ame.type === 'text_delta') {
          text += (ame.textDelta || ame.delta || '');
        } else if (ame.type === 'done' && ame.message?.usage) {
          // The SDK reports per-turn usage on the completed message.
          usage = addUsage(usage, ame.message.usage);
        }
      });

      const model = session.model?.name || session.model?.modelId || undefined;
      try {
        await session.prompt(prompt);
      } finally {
        unsubscribe();
      }

      // Spend is logged per CALL and never accumulated on disk, so there is no
      // watermark to get wrong: each call is a fresh one-shot session, and the
      // organizer's own `organizedThroughMs` is what stops the same span being
      // paid for twice.
      if (opts.memoryDir && usage.turns) {
        try {
          statsLog(
            { tokens: { input: usage.input, output: usage.output },
              cost: usage.totalUsd, model },
            label, opts.memoryDir, 'completed');
          if (usage.totalUsd > 0) {
            updateDailyCost(usage.totalUsd, opts.memoryDir).catch(() => {});
          }
        } catch (err) {
          // A ledger write must never lose the notes the user just paid for.
          console.warn(`[Captures] spend log failed: ${err.message}`);
        }
      }

      return text;
    },
  };
}
