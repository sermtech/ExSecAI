/**
 * GitHub alerts (`> [!NOTE]` ... `> [!CAUTION]`), the one colored markdown
 * construct that GitHub itself renders, so a callout written here stays
 * meaningful outside the app. The editor colors the blockquote from this; the
 * read side renders it with `remark-github-blockquote-alert` in MarkdownView.
 */
export const CALLOUT_TYPES = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const;
export type CalloutType = typeof CALLOUT_TYPES[number];

const FIRST_LINE = /^\s*>\s*\[!(note|tip|important|warning|caution)\]\s*$/i;

/** The alert type a blockquote's FIRST line declares, or null for a plain quote. */
export function calloutType(firstLine: string): CalloutType | null {
  const m = FIRST_LINE.exec(firstLine);
  return m ? (m[1].toUpperCase() as CalloutType) : null;
}
