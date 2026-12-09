import { describe, it, expect } from 'vitest';
import { parsePatch } from './diff-line-numbers';

const nums = (patch: string) => parsePatch(patch).map((l) => l.num);
const kinds = (patch: string) => parsePatch(patch).map((l) => l.kind);

describe('parsePatch', () => {
  it('numbers context and added lines on the NEW side, removed lines on the OLD side', () => {
    const patch = [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -2,3 +2,4 @@ node_modules',
      ' dist',
      '-old',
      '+new one',
      '+new two',
      ' tail',
    ].join('\n');
    expect(nums(patch)).toEqual([null, null, null, null, 2, 3, 3, 4, 5]);
  });

  it('restarts at every hunk and leaves "no newline" markers unnumbered', () => {
    const patch = ['@@ -1 +1 @@', '-a', '+b', '\\ No newline at end of file', '@@ -10,2 +10,2 @@', ' c'].join('\n');
    expect(nums(patch)).toEqual([null, 1, 1, null, null, 10]);
    expect(kinds(patch)).toEqual(['hunk', 'del', 'add', 'note', 'hunk', 'ctx']);
  });

  it('numbers nothing in a patch that has no hunk header', () => {
    expect(nums(['+x', ' y'].join('\n'))).toEqual([null, null]);
  });

  // CODE-14: "new file mode 100644" rendered as "ew file mode 100644" (a
  // context line with its first character cut) and the patch's final newline
  // drew a phantom numbered row "2".
  it('treats every line before the first hunk as a header, mode lines included', () => {
    const patch = [
      'diff --git a/hello.txt b/hello.txt',
      'new file mode 100644',
      'index 0000000..45b983b',
      '--- /dev/null',
      '+++ b/hello.txt',
      '@@ -0,0 +1 @@',
      '+hi',
      '',
    ].join('\n');
    const lines = parsePatch(patch);
    expect(lines.map((l) => l.kind)).toEqual(['header', 'header', 'header', 'header', 'header', 'hunk', 'add']);
    expect(lines[1].text).toBe('new file mode 100644');
    expect(lines.map((l) => l.num)).toEqual([null, null, null, null, null, null, 1]);
  });

  it('a rename or similarity line after a second file header is a header too', () => {
    const patch = [
      '@@ -1 +1 @@', ' a',
      'diff --git a/old b/new', 'similarity index 90%', 'rename from old', 'rename to new',
      '@@ -3 +3 @@', '-b', '+c',
    ].join('\n');
    expect(kinds(patch)).toEqual(['hunk', 'ctx', 'header', 'header', 'header', 'header', 'hunk', 'del', 'add']);
  });

  it('drops only the empty string a final newline leaves behind', () => {
    expect(parsePatch('@@ -1,2 +1,2 @@\n a\n \n').map((l) => l.num)).toEqual([null, 1, 2]);
  });
});
