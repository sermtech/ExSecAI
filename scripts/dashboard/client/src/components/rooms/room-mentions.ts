/**
 * @-mention helpers for a room's composer. Pure. The server (core/room-store.js#parseMentions)
 * is the rule: `@<slug>` of a seated participant, an unknown one is refused. These only help type it.
 */

export interface MentionAt {
  /** Index of the `@`. */
  start: number;
  /** What was typed after it, up to the cursor. */
  query: string;
}

/** The `@word` the cursor sits in or right after; null elsewhere, and for an `@` inside a word (an email). */
export function mentionAt(text: string, cursor: number): MentionAt | null {
  const m = /(^|[^\w@.-])@([A-Za-z0-9._-]*)$/.exec(text.slice(0, cursor));
  if (!m) return null;
  return { start: cursor - m[2].length - 1, query: m[2] };
}

export interface MentionCandidate {
  slug: string;
  name: string;
}

/** Seated participants whose slug or display name starts with `query`, in seat order. */
export function mentionCandidates(
  query: string,
  participants: readonly string[],
  agents: Readonly<Record<string, { name: string }>>,
): MentionCandidate[] {
  const q = query.toLowerCase();
  return participants
    .map((slug) => ({ slug, name: agents[slug]?.name ?? slug }))
    .filter((c) => c.slug.toLowerCase().startsWith(q) || c.name.toLowerCase().startsWith(q));
}

/** Replace the typed `@query` with `@slug`, followed by one space (an existing one is reused); the cursor lands after it. */
export function applyMention(text: string, cursor: number, at: MentionAt, slug: string): { text: string; cursor: number } {
  const before = text.slice(0, at.start);
  const after = text.slice(cursor);
  const gap = /^\s/.test(after) ? '' : ' ';
  const inserted = `@${slug}${gap}`;
  return { text: before + inserted + after, cursor: before.length + inserted.length + (gap ? 0 : 1) };
}
