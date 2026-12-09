import { describe, it, expect } from 'vitest';
import { assignmentsFor, cronsFor, roleLineOf, unattributedNote } from './expert-page';
import type { TaskSummary } from './types';

const task = (over: Partial<TaskSummary>): TaskSummary => ({
  name: 'GENERAL/t.md',
  project: 'GENERAL',
  status: 'Pending',
  priority: 'Medium',
  ...over,
});

const TASKS: TaskSummary[] = [
  task({ name: 'A.md', agent: 'admin-assistant' }),
  task({ name: 'B.md', agent: 'admin-assistant', schedule: 'daily 07:00' }),
  task({ name: 'C.md', agent: 'SELF', schedule: 'every 60 Minutes' }),
  task({ name: 'D.md' }),
  task({ name: 'E.md', agent: 'admin-assistant', schedule: '' }),
];

describe('assignmentsFor', () => {
  it('keeps only the tasks whose agent equals the expert', () => {
    expect(assignmentsFor(TASKS, 'admin-assistant').map(t => t.name)).toEqual(['A.md', 'B.md', 'E.md']);
  });

  it('never matches a task with no agent', () => {
    expect(assignmentsFor(TASKS, '').map(t => t.name)).toEqual([]);
  });

  it('returns empty while the tasks query has no data', () => {
    expect(assignmentsFor(undefined, 'admin-assistant')).toEqual([]);
  });
});

describe('cronsFor', () => {
  it('keeps only this expert schedule-bearing tasks', () => {
    expect(cronsFor(TASKS, 'admin-assistant').map(t => t.name)).toEqual(['B.md']);
  });

  it('does not leak another expert schedules', () => {
    expect(cronsFor(TASKS, 'SELF').map(t => t.name)).toEqual(['C.md']);
  });

  it('treats a blank schedule as no schedule', () => {
    expect(cronsFor([task({ name: 'E.md', agent: 'x', schedule: '' })], 'x')).toEqual([]);
  });
});

describe('roleLineOf', () => {
  it('reads the first real line of a CRLF body, skipping headings', () => {
    // The live shape: every agent file on disk is CRLF.
    const body = '# Agent: Admin\r\n\r\n## Role\r\nYou are an assistant.\r\n';
    expect(roleLineOf(body, '')).toBe('You are an assistant.');
  });

  it('ignores the server role field being empty, which it always is today', () => {
    // parseAgent matches `## Role\n` against CRLF files, so role is '' for
    // every agent. The body must carry the page.
    expect(roleLineOf('# H\r\n\r\nReal line.\r\n', '')).toBe('Real line.');
  });

  it('falls back to the role field when there is no profile body', () => {
    expect(roleLineOf(undefined, 'From role\nsecond')).toBe('From role');
  });

  it('returns empty string when neither source has content', () => {
    expect(roleLineOf('# Only a heading\r\n', undefined)).toBe('');
  });
});

describe('unattributedNote', () => {
  it('states the live day-one count in words', () => {
    expect(unattributedNote(334)).toBe('334 insights predate attribution');
  });

  it('stays grammatical at one', () => {
    expect(unattributedNote(1)).toBe('1 insight predates attribution');
  });

  it('says nothing when every insight is attributed', () => {
    expect(unattributedNote(0)).toBeNull();
  });
});
