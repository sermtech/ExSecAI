/**
 * Voice readback: notice when something the user started has finished, so the app can
 * SAY so instead of waiting to be asked.
 *
 * This exists because of a wrong conclusion I had to correct. "Nothing can make the
 * browser speak unprompted" is true of SERVER PUSH and irrelevant in practice: the
 * client speaks whatever it likes (`useSpeechOutput`), and it can already know, because
 * `councils` and `ralph-loops` are registered topics on the multiplexed
 * `/api/stream` hub. So the piece that looked architecturally missing is a subscriber
 * and a sentence -- no server code, no protocol change, and no agent turn, which is
 * what makes it cheap: an agent turn on this app costs 72-300 seconds.
 *
 * Pure on purpose. The hook (useVoiceWatch) owns the subscription and the speaking; the
 * decisions -- what counts as finished, what gets said -- are tested here.
 */

/** Topics worth announcing. Each must be registered server-side (see routes/AGENTS.md). */
export const WATCHED_TOPICS = ['councils', 'ralph-loops'] as const;
export type WatchedTopic = typeof WATCHED_TOPICS[number];

/** Statuses that mean "this is over", success or not. */
const TERMINAL = new Set(['done', 'completed', 'complete', 'finished', 'failed', 'error', 'stopped', 'cancelled']);

/** Statuses that mean "this is still going", i.e. worth announcing the end of. */
const ACTIVE = new Set(['running', 'deliberating', 'in_progress', 'starting']);

export interface WatchedRun {
  topic: string;
  id: string;
  name: string;
  status: string;
}

interface Row { id?: string; name?: string; status?: string }

function rows(snapshot: unknown): Row[] {
  return Array.isArray(snapshot) ? (snapshot as Row[]) : [];
}

/**
 * Runs that were ACTIVE in `before` and are TERMINAL in `after`.
 *
 * Two deliberate silences. A null `before` says nothing at all -- otherwise the first
 * snapshot after a page load announces every run that ever finished. And a run that
 * appears already-finished, never having been seen active, says nothing either: the
 * user was not waiting on it in this session.
 */
export function diffFinished(topic: string, before: unknown, after: unknown): WatchedRun[] {
  if (before === null || before === undefined) return [];
  const wasActive = new Set<string>();
  for (const r of rows(before)) {
    if (r.id && ACTIVE.has(String(r.status))) wasActive.add(r.id);
  }
  const finished: WatchedRun[] = [];
  for (const r of rows(after)) {
    if (!r.id || !wasActive.has(r.id)) continue;
    const status = String(r.status);
    if (!TERMINAL.has(status)) continue;
    finished.push({ topic, id: r.id, name: String(r.name || ''), status });
  }
  return finished;
}

const NOUN: Record<string, string> = {
  councils: 'council',
  'ralph-loops': 'loop',
};

const FAILED = new Set(['failed', 'error']);

/**
 * One short sentence, meant to be heard rather than read.
 *
 * No JSON, no ids unless there is nothing else to say, no paths -- a spoken result is
 * not a printed one, and this app's endpoints return plenty that is unspeakable.
 */
export function summarize(run: WatchedRun): string {
  const noun = NOUN[run.topic] || 'run';
  const label = run.name.trim() || run.id;
  if (FAILED.has(run.status)) return `The ${noun} ${label} failed.`;
  if (run.status === 'stopped' || run.status === 'cancelled') return `The ${noun} ${label} was stopped.`;
  return `The ${noun} ${label} has finished.`;
}
