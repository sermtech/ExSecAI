import { describe, expect, it } from 'vitest';

import { breakDirectives, fenceFrontmatter } from '../../lib/icm-text';

describe('fenceFrontmatter', () => {
  it('fences a leading YAML block and keeps the body', () => {
    expect(fenceFrontmatter('---\nid: story/a\n---\n# Title\n')).toBe('```yaml\nid: story/a\n```\n\n# Title\n');
  });
  it('leaves text without frontmatter alone', () => {
    expect(fenceFrontmatter('# Title\n---\nx')).toBe('# Title\n---\nx');
  });
});

describe('breakDirectives', () => {
  it('puts each leading directive line on its own line (markdown hard break), body untouched', () => {
    const text = '---\nid: story/a\n---\n# De-slop\nPersona: technical-writer\nSkills: de-slop\n\nRemove the tells.\nNote: inline\nmore';
    expect(breakDirectives(text)).toBe('---\nid: story/a\n---\n# De-slop\nPersona: technical-writer\\\nSkills: de-slop\n\nRemove the tells.\nNote: inline\nmore');
  });
  it('handles a section that starts with directives and runs straight into prose', () => {
    expect(breakDirectives('Title: T\nOutputs: a.md\nChecks: check/x\nBody line')).toBe('Title: T\\\nOutputs: a.md\\\nChecks: check/x\\\nBody line');
  });
  it('leaves text with no leading directives alone', () => {
    expect(breakDirectives('# T\n\nJust prose.\nPersona: late')).toBe('# T\n\nJust prose.\nPersona: late');
  });
});
