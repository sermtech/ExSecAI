import { describe, it, expect } from 'vitest';
import type { TerminalActivity, TerminalRow } from '../../lib/api/terminal';
import { projectTerminalRows } from './useProjectTerminalRows';

const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
const row = (id: string, workspaceId: string | null): TerminalRow => ({
  id, name: id, color: null, workspaceId, cwd: 'E:/x', createdAt: 0, alive: true, activity: idle,
});

describe('projectTerminalRows: one project out of the live list, read-only', () => {
  const feed = [row('a', 'ws-1'), row('b', 'ws-2'), row('c', 'ws-1'), row('g', null)];

  it('is null until the live list has spoken -- never an empty list it did not see', () => {
    expect(projectTerminalRows(null, 'ws-1', {})).toBeNull();
  });

  it("keeps only THIS project's terminals, in the server's order", () => {
    expect(projectTerminalRows(feed, 'ws-1', {})?.map((r) => r.id)).toEqual(['a', 'c']);
    expect(projectTerminalRows(feed, 'ws-2', {})?.map((r) => r.id)).toEqual(['b']);
  });

  it('General (no workspace) is the rows with no workspace', () => {
    expect(projectTerminalRows(feed, null, {})?.map((r) => r.id)).toEqual(['g']);
  });

  it('the live activity topic wins over the activity the row carried', () => {
    const running: TerminalActivity = { ...idle, status: 'running', commandStartedAt: 5 };
    const rows = projectTerminalRows(feed, 'ws-1', { c: running })!;
    expect(rows.find((r) => r.id === 'c')?.activity).toBe(running);
    expect(rows.find((r) => r.id === 'a')?.activity).toBe(idle);
  });
});
