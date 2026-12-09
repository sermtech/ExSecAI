import { describe, it, expect } from 'vitest';

/**
 * Markdown rendering has ONE definition. Before this, seven surfaces each
 * imported react-markdown and wired their own plugins and wrapper class, and
 * two of them wired it wrong -- `prose prose-sm dark:prose-invert`, Tailwind
 * Typography classes for a plugin this project does not install, so capture
 * notes rendered with browser defaults for months and nothing said so.
 *
 * A second copy is how the copies start disagreeing, and a test is the only
 * thing that keeps the count at one.
 *
 * Sources are read through Vite's own glob rather than `node:fs`, because the
 * client tsconfig deliberately carries no node types -- widening it so a test
 * could read files would also let production code import node modules.
 */
const SOURCES = import.meta.glob('../../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/**
 * Everything except this folder, which is allowed to own the dependency.
 * Glob keys are relative to THIS file, so the owner's own files are the ones
 * that start with './' -- a substring match on the folder name never fires.
 */
const OTHERS = Object.entries(SOURCES).filter(([p]) => !p.startsWith('./'));

describe('markdown rendering has a single source', () => {
  it('sees the source tree at all', () => {
    // Without this the three checks below pass vacuously on an empty glob.
    expect(OTHERS.length).toBeGreaterThan(200);
  });

  it('nothing outside components/markdown imports react-markdown', () => {
    expect(OTHERS.filter(([, src]) => /from ['"]react-markdown['"]/.test(src)).map(([p]) => p))
      .toEqual([]);
  });

  it('nothing outside components/markdown imports remark-gfm', () => {
    expect(OTHERS.filter(([, src]) => /from ['"]remark-gfm['"]/.test(src)).map(([p]) => p))
      .toEqual([]);
  });

  // The two capture surfaces asked for a plugin that is not a dependency. If
  // it is ever added deliberately, change this test deliberately.
  it('nobody uses Tailwind Typography classes, which are not installed', () => {
    const offenders = OTHERS
      .filter(([, src]) => /\bprose(-sm|-lg|-invert)\b/.test(src.replace(/prose-markdown/g, 'x')))
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });
});
