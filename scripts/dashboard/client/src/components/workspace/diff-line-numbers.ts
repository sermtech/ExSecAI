/**
 * One pass over a unified patch for every diff view (calm redesign 2026-10-27;
 * CODE-02 / CODE-14 fixes the same day). Each line gets its KIND and its
 * gutter number, decided here once so the renderer (DiffLine) and the inline
 * comment anchor (DiffReview) cannot disagree:
 *
 * - `header`: anything before a file's first hunk -- `diff --git`, `index`,
 *   `---` / `+++`, and the mode / rename / similarity lines. A line is a
 *   header by POSITION, not by guessing its prefix: "new file mode 100644"
 *   used to be read as a context line and drawn with its first letter cut off.
 * - `hunk`: an `@@ ... @@` header.
 * - `add` / `del` / `ctx`: a context or added line gets its NEW-file number,
 *   a removed line its OLD-file number.
 * - `note`: "\ No newline at end of file".
 *
 * The number is the FILE line the user sees in the gutter, and it is what an
 * inline comment sends to the agent (never the index in the patch text).
 * The empty string a patch's final newline leaves after `split` is dropped,
 * so no phantom numbered row follows the last line.
 */
export type PatchLineKind = 'header' | 'hunk' | 'add' | 'del' | 'ctx' | 'note';

export interface PatchLine {
  text: string;
  kind: PatchLineKind;
  num: number | null;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parsePatch(patch: string): PatchLine[] {
  const raw = patch.split('\n');
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  return raw.map((text): PatchLine => {
    const hunk = HUNK.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      return { text, kind: 'hunk', num: null };
    }
    // A new file section in a combined patch starts its own header block.
    if (text.startsWith('diff --git ')) inHunk = false;
    if (!inHunk) return { text, kind: 'header', num: null };
    if (text.startsWith('\\')) return { text, kind: 'note', num: null };
    if (text.startsWith('+')) return { text, kind: 'add', num: newLine++ };
    if (text.startsWith('-')) return { text, kind: 'del', num: oldLine++ };
    oldLine++;
    return { text, kind: 'ctx', num: newLine++ };
  });
}
