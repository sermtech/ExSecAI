import { describe, it, expect } from 'vitest';

const SOURCES = import.meta.glob('../../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Glob keys are relative to this file, so the owner's own files start './'. */
const OTHERS = Object.entries(SOURCES).filter(([p]) => !p.startsWith('./'));

/**
 * Editing markdown has ONE experience.
 *
 * Before this the same `.md` file behaved three different ways depending on
 * which door you came through: a preview/source toggle on most surfaces, a
 * hand-rolled copy of that toggle inside FilePreviewModal with its own state,
 * and a bare Monaco with NO preview at all on six ralph surfaces -- roughly a
 * third of markdown editing in the app.
 */
describe('markdown editing has a single source', () => {
  it('sees the source tree at all', () => {
    expect(OTHERS.length).toBeGreaterThan(200);
  });

  it('the component it replaced is gone, not left beside it', () => {
    expect(Object.keys(SOURCES).filter(p => p.includes('ToggleMarkdownEditor'))).toEqual([]);
  });

  // SimpleMonacoEditor is still the right tool for a .ts, a .json or a file
  // whose type is only known at runtime. It is the wrong tool for something
  // the code KNOWS is markdown, because that surface then has no preview.
  it('nothing hands SimpleMonacoEditor a literal .md path', () => {
    // Scoped to the ELEMENT, not the file. MemoryFilesView legitimately does
    // both -- MarkdownEditor for a .md tab, SimpleMonacoEditor for a .json one
    // -- and a file-level match called that a violation.
    const element = /<SimpleMonacoEditor\b[\s\S]*?\/>/g;
    const offenders = OTHERS
      .filter(([p]) => !p.endsWith('.test.ts') && !p.endsWith('.test.tsx'))
      .filter(([, src]) => (src.match(element) ?? [])
        .some(tag => /filePath=["'][^"']*\.md["']/.test(tag)))
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });
});
