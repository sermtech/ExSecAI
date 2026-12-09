import { describe, it, expect } from 'vitest';
import { composeTaskFile } from './compose-task-file';

const base = { title: 'Do it', priority: 'Medium' as const, body: 'Steps' };

describe('composeTaskFile workspace and access', () => {
  it('writes Workspace and Access right after Status when both are set', () => {
    const text = composeTaskFile({ ...base, workspace: 'w1', access: 'read-only' });
    const lines = text.split('\n');
    const i = lines.indexOf('Status: Pending');
    expect(lines.slice(i, i + 3)).toEqual(['Status: Pending', 'Workspace: w1', 'Access: read-only']);
  });

  it('writes nothing when absent', () => {
    expect(composeTaskFile(base)).not.toMatch(/Workspace:|Access:/);
  });

  it('writes nothing when only one of the two is set', () => {
    expect(composeTaskFile({ ...base, workspace: 'w1' })).not.toMatch(/Workspace:|Access:/);
    expect(composeTaskFile({ ...base, access: 'full' })).not.toMatch(/Workspace:|Access:/);
  });

  it('works on a template body that keeps its own frontmatter', () => {
    const body = '# Task: X\nStatus: Pending\nPriority: Low\n\nGo\n';
    const text = composeTaskFile({ ...base, body, workspace: 'w1', access: 'full' });
    expect(text).toMatch(/^Status: Pending\nWorkspace: w1\nAccess: full$/m);
  });
});
