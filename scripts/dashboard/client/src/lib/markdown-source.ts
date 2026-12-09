/**
 * Getting a markdown file into an editor and back out BYTE-IDENTICAL.
 *
 * This is the whole safety argument for editing markdown as prose rather than
 * as raw text: the file the supervisor parses must be exactly the file it was.
 *
 * The trap it exists for is line endings. CodeMirror holds its document as
 * lines and joins them with "\n" whatever it was handed, so a CRLF file loaded
 * and read back comes out LF -- every line ending in the file rewritten on the
 * first save, silently, in a diff nobody asked for. 231 of this repo's 1128
 * markdown files are CRLF.
 */
export type LineEnding = '\n' | '\r\n';

/**
 * The document's line ending, or 'mixed' when it uses more than one.
 * A document with no line break at all answers '\n': there is no evidence
 * either way, and appending to it cannot corrupt an ending that is not there.
 */
export function detectLineEnding(text: string): LineEnding | 'mixed' {
  const crlf = (text.match(/\r\n/g) || []).length;
  // Any \n not preceded by \r, plus any \r not followed by \n (old-Mac style).
  const lf = (text.match(/(^|[^\r])\n/g) || []).length;
  const cr = (text.match(/\r(?!\n)/g) || []).length;

  const kinds = (crlf > 0 ? 1 : 0) + (lf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0);
  if (kinds > 1) return 'mixed';
  if (cr > 0) return 'mixed';   // a lone CR is not something to guess about
  if (crlf > 0) return '\r\n';
  return '\n';
}

/**
 * The text to hand the editor, plus what is needed to put it back.
 * The editor always gets LF-only text, because that is what it will hold
 * regardless; the original ending travels alongside it.
 */
export function toEditorDoc(text: string): { doc: string; lineEnding: LineEnding } {
  const ending = detectLineEnding(text);
  if (ending === '\r\n') return { doc: text.replace(/\r\n/g, '\n'), lineEnding: '\r\n' };
  // 'mixed' documents are never given to the prose editor (see roundTrips),
  // so this branch only ever sees genuinely LF-only text.
  return { doc: text, lineEnding: '\n' };
}

/** The bytes to write back to disk. */
export function fromEditorDoc(doc: string, lineEnding: LineEnding): string {
  return lineEnding === '\r\n' ? doc.replace(/\n/g, '\r\n') : doc;
}

/**
 * Whether this document survives the trip unchanged.
 *
 * Fails CLOSED: a file with more than one kind of line ending cannot be
 * rebuilt from LF-only text plus a single separator, so prose mode declines it
 * and leaves the user in the source editor, which preserves bytes exactly.
 */
export function roundTrips(text: string): boolean {
  return detectLineEnding(text) !== 'mixed';
}
