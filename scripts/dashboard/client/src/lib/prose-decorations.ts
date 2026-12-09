/** A half-open range of document offsets, as CodeMirror deals in. */
export interface Span {
  from: number;
  to: number;
}

/** True when `span` touches `l` at all, including at either edge. */
function touches(span: Span, l: Span): boolean {
  return span.from <= l.to && span.to >= l.from;
}

/**
 * Which markdown syntax markers to hide.
 *
 * This is the whole idea of editing prose rather than source: `##`, `**`, the
 * backticks and the link brackets are noise while you are reading, and
 * indispensable the moment you are editing that particular line. So they are
 * hidden everywhere EXCEPT on the lines the selection touches.
 *
 * Pure on purpose -- it is the one rule worth being able to test without a
 * DOM, an editor instance, or a syntax tree.
 *
 * @param marks  every syntax-marker range found in the document
 * @param lines  the document's line ranges
 * @param selection  the current selection ranges (a bare caret is from === to)
 */
/**
 * The YAML frontmatter block a document opens with, if it has one.
 *
 * Markdown has no idea what frontmatter is. It reads the opening `---` as a
 * horizontal rule, and then the fields plus the closing `---` as a SETEXT
 * HEADING with the fence as its underline -- so without special handling the
 * frontmatter of every task file in this app renders as a giant heading whose
 * closing delimiter has been hidden as syntax. Task files are the most common
 * markdown here and `Status:` is the field the supervisor reads, so this is
 * not a rare shape.
 *
 * Only a block at the very start counts. A `---` further down is a horizontal
 * rule and must stay one.
 */
export function frontmatterRange(doc: string): Span | null {
  const lines = doc.split('\n');
  if (lines.length < 2 || lines[0].trimEnd() !== '---') return null;

  let offset = lines[0].length + 1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === '---') {
      return { from: 0, to: offset + lines[i].trimEnd().length };
    }
    offset += lines[i].length + 1;
  }
  // Never closed: not frontmatter, just a document that starts with a rule.
  return null;
}

/**
 * Whether a `Link` node is really a link, given its source text.
 *
 * lezer-markdown parses ANY bracketed run as an optimistic Link, so
 * `### US-001: First story [Priority: 1]` -- the shape the blank PRD template
 * ships and gate remediation writes -- arrives as a Link with a `[` and `]`
 * marker. Hiding those made the brackets invisible while `prd-parser.js`
 * requires them literally and falls back to priority 99 without them: edit the
 * visible text and the story silently drops to last place.
 *
 * Only a link with a destination -- inline `(url)` or a reference `[label]` --
 * has markers worth hiding.
 */
export function isRealLink(text: string): boolean {
  return /\]\([^)]*\)$/.test(text) || /\]\[[^\]]*\]$/.test(text);
}

/**
 * Whether a `URL` node is syntax to hide, given its parent's name and the text
 * of the node just before it.
 *
 * Only the destination of a link or image is -- the URL right after its `(`:
 * `[docs](url)` reads as "docs". lezer also tags a BARE `https://...` or
 * `www....` (GFM autolink), the inside of `<https://...>`, a reference
 * definition's target and a URL in a link's own text (`[https://a](https://b)`)
 * as `URL`, and there the URL is the text itself -- hiding it left a lone `-`
 * where a link in a note had been.
 */
export function isUrlSyntax(parentName: string | undefined, before: string | undefined): boolean {
  return (parentName === 'Link' || parentName === 'Image') && before === '(';
}

export function hiddenMarks(marks: Span[], lines: Span[], selection: Span[]): Span[] {
  const activeLines = lines.filter(l => selection.some(sel => touches(sel, l)));
  return marks
    // An empty range would make an empty replacement decoration, which
    // CodeMirror rejects.
    .filter(m => m.to > m.from)
    .filter(m => !activeLines.some(l => touches(m, l)))
    .sort((a, b) => a.from - b.from);
}
