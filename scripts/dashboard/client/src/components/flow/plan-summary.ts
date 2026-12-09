/**
 * THE PLAN AT A GLANCE (BUILD-21): how many reads, writes, sends... the plan lists,
 * counted from the plan printer's own "WILL DO OUTSIDE THIS APP" block
 * (`scripts/supervisor/automation-plan.js`: one action per line, its verb in column
 * 5, continuations indented further). It only COUNTS; the full text is still shown
 * under it, so nothing the printer wrote can be softened or left out. A plan without
 * that block yields no summary rather than a guess.
 */
export interface PlanCount { verb: string; label: string; count: number; loud: boolean }

const SECTION = 'WILL DO OUTSIDE THIS APP';
/** Singular and plural, so the line reads "2 writes, 1 send". */
const LABEL: Record<string, [string, string]> = {
  read: ['read', 'reads'], write: ['write', 'writes'], send: ['send', 'sends'], ask: ['ask', 'asks'],
  download: ['download', 'downloads'], state: ['state file', 'state files'],
};
/** The printer shouts the verbs that change something outside the app. */
const ORDER = ['write', 'send', 'ask', 'download', 'read', 'state'];

export function planSummary(text: string): { nothing: boolean; counts: PlanCount[] } | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === SECTION);
  if (start < 0) return null;
  const counts = new Map<string, { count: number; loud: boolean }>();
  let nothing = false;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break;
    const m = /^ {4}([A-Za-z]+)\b/.exec(line);
    if (!m) continue;
    const verb = m[1].toLowerCase();
    if (verb === 'nothing') { nothing = true; continue; }
    const cur = counts.get(verb) ?? { count: 0, loud: false };
    counts.set(verb, { count: cur.count + 1, loud: cur.loud || m[1] === m[1].toUpperCase() });
  }
  const rank = (v: string) => (ORDER.includes(v) ? ORDER.indexOf(v) : ORDER.length);
  return {
    nothing,
    counts: [...counts.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .map(([verb, c]) => ({ verb, label: (LABEL[verb] ?? [verb, verb])[c.count === 1 ? 0 : 1], count: c.count, loud: c.loud })),
  };
}
