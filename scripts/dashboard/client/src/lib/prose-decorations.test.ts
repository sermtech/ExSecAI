import { describe, it, expect } from 'vitest';
import { hiddenMarks, frontmatterRange, isRealLink, isUrlSyntax, type Span } from './prose-decorations';

/**
 * The rule that makes a markdown document readable while you edit it: hide the
 * syntax markers, EXCEPT on the line the caret is on, where you need to see
 * what you are editing.
 *
 * Positions here are document offsets, which is what CodeMirror deals in.
 */
const line = (from: number, to: number): Span => ({ from, to });
const at = (pos: number): Span => ({ from: pos, to: pos });

// "# Title\nsome **bold** text\n"
const LINES = [line(0, 7), line(8, 26)];
const TITLE_HASH = line(0, 2);      // "# "
const BOLD_OPEN = line(18, 20);
const BOLD_CLOSE = line(24, 26);
const MARKS = [TITLE_HASH, BOLD_OPEN, BOLD_CLOSE];

describe('hiddenMarks', () => {
  it('hides every marker when the caret is elsewhere', () => {
    expect(hiddenMarks(MARKS, LINES, [at(100)])).toEqual(MARKS);
  });

  it('reveals the markers on the line holding the caret, and only that line', () => {
    expect(hiddenMarks(MARKS, LINES, [at(3)])).toEqual([BOLD_OPEN, BOLD_CLOSE]);
    expect(hiddenMarks(MARKS, LINES, [at(12)])).toEqual([TITLE_HASH]);
  });

  it('counts the caret at either edge of a line as being on it', () => {
    expect(hiddenMarks(MARKS, LINES, [at(0)])).toEqual([BOLD_OPEN, BOLD_CLOSE]);
    expect(hiddenMarks(MARKS, LINES, [at(7)])).toEqual([BOLD_OPEN, BOLD_CLOSE]);
  });

  // A selection spanning lines is an edit in progress across all of them, so
  // the syntax has to be visible for every line it touches.
  it('reveals every line a selection spans', () => {
    expect(hiddenMarks(MARKS, LINES, [{ from: 3, to: 12 }])).toEqual([]);
  });

  it('handles multiple cursors', () => {
    expect(hiddenMarks(MARKS, LINES, [at(3), at(12)])).toEqual([]);
  });

  it('hides nothing when there is nothing to hide', () => {
    expect(hiddenMarks([], LINES, [at(3)])).toEqual([]);
  });

  // Without a selection there is no focus, and a document nobody is editing
  // should read as cleanly as possible.
  it('hides everything when there is no selection at all', () => {
    expect(hiddenMarks(MARKS, LINES, [])).toEqual(MARKS);
  });

  it('keeps the markers in document order', () => {
    const shuffled = [BOLD_CLOSE, TITLE_HASH, BOLD_OPEN];
    expect(hiddenMarks(shuffled, LINES, [at(100)])).toEqual(MARKS);
  });

  // A zero-length marker would produce an empty replacement decoration, which
  // CodeMirror rejects outright.
  it('drops empty marker ranges', () => {
    expect(hiddenMarks([at(3), TITLE_HASH], LINES, [at(100)])).toEqual([TITLE_HASH]);
  });
});

describe('frontmatterRange', () => {
  it('finds the block a task file opens with', () => {
    const doc = '---\nStatus: Pending\n---\n\n# Title\n';
    expect(frontmatterRange(doc)).toEqual({ from: 0, to: 23 });
    expect(doc.slice(0, 23)).toBe('---\nStatus: Pending\n---');
  });

  it('handles an empty block', () => {
    expect(frontmatterRange('---\n---\nbody')).toEqual({ from: 0, to: 7 });
  });

  it('answers null when the document does not open with one', () => {
    expect(frontmatterRange('# Title\n\n---\nnot frontmatter\n---\n')).toBeNull();
    expect(frontmatterRange('')).toBeNull();
    expect(frontmatterRange('---')).toBeNull();          // never closed
    expect(frontmatterRange('---\nStatus: Pending\n')).toBeNull();
  });

  // Markdown reads "---" after a paragraph as a setext H2 and the closing
  // fence as its underline, so without this the frontmatter of every task file
  // renders as a giant heading with the closing --- hidden entirely.
  it('does not mistake a horizontal rule further down for a block', () => {
    expect(frontmatterRange('text\n---\nmore\n---\n')).toBeNull();
  });

  it('tolerates trailing spaces on the fences, which editors leave behind', () => {
    const doc = '--- \nStatus: X\n--- \n';
    // The range stops at the fence itself, not its trailing whitespace.
    expect(frontmatterRange(doc)).toEqual({ from: 0, to: 18 });
    expect(doc.slice(0, 18)).toBe('--- \nStatus: X\n---');
  });
});

describe('isRealLink', () => {
  it('recognises an inline link', () => {
    expect(isRealLink('[docs](http://x)')).toBe(true);
  });

  it('recognises reference links', () => {
    expect(isRealLink('[docs][1]')).toBe(true);
    expect(isRealLink('[docs][]')).toBe(true);
  });

  /**
   * THE ONE THAT MATTERS. lezer parses any bracketed run as an optimistic
   * Link, so `### US-001: First story [Priority: 1]` -- the shape the blank
   * PRD template ships and gate remediation writes -- came out with its
   * brackets HIDDEN. prd-parser.js requires those brackets literally and
   * falls back to priority 99 without them, so a user editing the visible
   * text would silently send the story to last place.
   */
  it('does NOT treat a bare bracketed run as a link', () => {
    expect(isRealLink('[Priority: 1]')).toBe(false);
    expect(isRealLink('[ ]')).toBe(false);
    expect(isRealLink('[TODO]')).toBe(false);
  });

  it('is not fooled by a bracket run followed by unrelated parens', () => {
    expect(isRealLink('[note] (aside)')).toBe(false);
  });
});

/**
 * A URL is syntax only when it is the destination of a link or image whose
 * text is what you read. lezer also tags a bare `https://...` (GFM autolink),
 * the inside of `<https://...>` and a reference definition's target as `URL`,
 * and in all of those the URL IS the content: hiding it made bare links in
 * the owner's notes vanish, leaving a lone `-` on the line (2026-10-28).
 */
describe('isUrlSyntax', () => {
  // Arguments: the URL node's parent, and the text of the node just before it.
  it('hides the destination of a link or image: the URL right after `(`', () => {
    expect(isUrlSyntax('Link', '(')).toBe(true);
    expect(isUrlSyntax('Image', '(')).toBe(true);
  });

  // `[https://a](https://b)`: both URLs sit in the Link; the first is its text.
  it('keeps a URL in the link TEXT, which follows `[`', () => {
    expect(isUrlSyntax('Link', '[')).toBe(false);
    expect(isUrlSyntax('Image', '![')).toBe(false);
  });

  it('keeps a bare URL, which has no parent link at all', () => {
    expect(isUrlSyntax(undefined, undefined)).toBe(false);
    expect(isUrlSyntax('Paragraph', undefined)).toBe(false);
  });

  it('keeps the URL of an angle-bracket autolink and of a reference definition', () => {
    expect(isUrlSyntax('Autolink', '<')).toBe(false);
    expect(isUrlSyntax('LinkReference', ':')).toBe(false);
  });
});
