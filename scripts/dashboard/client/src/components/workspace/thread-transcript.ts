import type { ThreadEvent } from '../../lib/types/thread';

/**
 * A thread's conversation as the review pane shows it (CODE-03, 2026-10-27):
 * the prompt, then events.jsonl in append order. Before this the thread's own
 * replies ("Created hello.txt...") were shown nowhere in the UI.
 *
 * The mapping follows the server's `thread-store.js#buildTranscript` (the one
 * a "continue" seeds a new session from) -- assistant_message is the agent,
 * steer and plan_rejected feedback are the user -- plus errors, which the
 * person reviewing must see and a model seed does not need. Keep the two in
 * step if a message-bearing event type is added.
 */
export interface TranscriptEntry {
  role: 'user' | 'assistant' | 'error';
  text: string;
  ts: string | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function threadTranscript(prompt: string, events: readonly ThreadEvent[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  if (prompt.trim()) out.push({ role: 'user', text: prompt, ts: null });
  for (const e of events) {
    let role: TranscriptEntry['role'] | null = null;
    let text = '';
    if (e.type === 'assistant_message') { role = 'assistant'; text = str(e.text); }
    else if (e.type === 'steer') { role = 'user'; text = str(e.text); }
    else if (e.type === 'plan_rejected') { role = 'user'; text = str(e.feedback); }
    else if (e.type === 'error') { role = 'error'; text = str(e.error); }
    if (role && text.trim()) out.push({ role, text, ts: e.ts });
  }
  return out;
}
