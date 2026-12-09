/**
 * council-verdict.js -- synthesize a closing verdict from a finished
 * deliberation. One fresh agent session over the full transcript. Returns a
 * markdown summary that names the call, confidence, agreements, and the dissent.
 * Integration code (uses the real SDK); the service injects a fake in tests.
 */
import { bootstrapAgentSession } from '../agent-bootstrap.js';

/**
 * @param {string} projectRoot
 * @param {object} council
 * @param {Array<{label:string, content:string}>} transcript
 * @param {object} [deps]
 * @param {function} [deps.bootstrap] - session factory (injected in tests)
 * @returns {Promise<{ markdown: string }>}
 */
export async function synthesizeVerdict(projectRoot, council, transcript, { bootstrap = bootstrapAgentSession } = {}) {
  const convo = transcript.map((m) => `${m.label}: ${m.content}`).join('\n');
  const prompt = `A panel just deliberated this question:

"${council.question}"

Transcript:
${convo}

Write a concise closing verdict in Markdown with exactly these sections:
## The call
(one or two sentences -- the actual recommendation)
## Confidence
(low / medium / high, with a half-sentence why)
## Where they agree
(2-4 bullet points)
## Dissent
(name the panelist who most disagreed and their strongest point -- one sentence)

Do not add other sections. Be faithful to what was actually said.`;

  // ZERO tools on purpose. A judge reads the transcript and writes prose; with
  // the default coding tool set it can (and did once, on disk) wander off and
  // start doing the work the panel was only discussing.
  //
  // BOTH flags are required. `tools: []` replaces only the built-in coding set;
  // the SHARED tools (memory_write, create_task) were spread in regardless, so
  // this judge has been carrying them since it was written. That is not
  // theoretical -- the captures organizer, built from this same pattern, was
  // caught writing a commitment into the user's ledger out of a transcript
  // (2026-07-30), which is what surfaced the gap here. The commitment ledger
  // has since been removed; the writers that surfaced it have not.
  const { session } = await bootstrap(projectRoot, {
    sessionMode: 'create',
    logPrefix: '[CouncilVerdict]',
    tools: [],
    sharedTools: false,
  });

  let text = '';
  const unsub = session.subscribe((event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
      text += (event.assistantMessageEvent.textDelta || event.assistantMessageEvent.delta || '');
    }
  });
  try {
    await session.prompt(prompt);
  } finally {
    unsub();
    try { session.dispose?.(); } catch { /* best-effort */ }
  }

  const markdown = text.trim();
  if (!markdown) throw new Error('verdict synthesis produced no output');
  return { markdown };
}
