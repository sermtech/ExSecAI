import { describe, it, expect } from 'vitest';

import { newFilePath, newFileProblem } from './automation-file-name';

/**
 * The client half of `scripts/dashboard/server/lib/automation-files.js`'s path
 * rule (`segmentsOf` + `authoredProblem`), so a bad name is refused before the
 * request. The server stays the authority; each case below is one it refuses.
 */
describe('newFileProblem', () => {
  it.each(['voice.md', 'notes.txt', 'clients.csv', 'a.tsv', 'x.json', 'y.yaml', 'y.yml', 'p.html', 'p.htm', 's.css', 'd.xml', 'sub/deep.md', 'UPPER.MD'])(
    'accepts %s', (name) => expect(newFileProblem(name)).toBeNull(),
  );

  it.each([
    ['', /Name the file/],
    ['   ', /Name the file/],
    ['/abs.md', /relative/],
    ['C:x.md', /relative/],
    ['a\\b.md', /backslash/],
    ['a\tb.md', /control/],
    ['../up.md', /"\.\."/],
    ['a//b.md', /empty/],
    ['./a.md', /"\."/],
    ['.hidden.md', /"\."/],
    ['ab:c.md', /portable/],
    ['GRAPH~1.md', /portable/],
    ['trail.md.', /portable/],
    ['con.md', /portable/],
    ['aux', /portable/],
    ['LPT1.txt', /portable/],
    ['graph.json', /wiring/],
    ['sub/Layout.JSON', /wiring/],
    ['code.ts', /Code tab/],
    ['pic.png', /text files/],
    ['noext', /text files/],
    [`${'a'.repeat(300)}.md`, /300/],
  ])('refuses %j', (name, why) => {
    expect(newFileProblem(name)).toMatch(why);
  });
});

describe('newFilePath', () => {
  it('puts the name under the folder, trimmed', () => {
    expect(newFilePath('rules', '  voice.md ')).toBe('rules/voice.md');
    expect(newFilePath('data', 'sub/x.csv')).toBe('data/sub/x.csv');
  });

  it('the path is judged as a whole: the folder plus a long name can exceed the server limit', () => {
    expect(newFileProblem(`${'a'.repeat(295)}.md`, 'templates')).toMatch(/300/);
  });
});
