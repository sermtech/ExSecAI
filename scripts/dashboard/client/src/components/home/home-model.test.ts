import { describe, it, expect } from 'vitest';
import {
  collectNeedsYou, greeting, dayTime, whenPhrase, summarySentence, runningThreads, taskTitles, titleFor,
  sourceState, fromQuery, homeConnection, updatedAgo,
  type WorkspaceThread,
} from './home-model';
import type { TaskSummary } from '../../lib/types';
import type { Thread } from '../../lib/types/thread';
import type { AutomationSummary } from '../../lib/types';

const task = (over: Partial<TaskSummary>): TaskSummary => ({
  name: 'GENERAL/x.md', project: 'GENERAL', status: 'Pending', priority: 'Medium', ...over,
});
const thread = (status: Thread['status'], over: Partial<Thread> = {}): Thread =>
  ({ id: `t-${status}`, title: `Thread ${status}`, status, ...over } as Thread);
const ws = (t: Thread): WorkspaceThread => ({ workspaceId: 'fw-1', workspaceName: 'CHURCH work', thread: t });
const auto = (name: string, problem: string | null): AutomationSummary =>
  ({ name, problem, form: 'split', file: '', label: null, uses: null, effectiveUses: null, nodeCount: null, mtimeMs: 0 } as AutomationSummary);

describe('collectNeedsYou -- only things the owner must act on, from data the client has', () => {
  it('takes failed tasks, pending High one-off tasks, threads waiting on review/approval/conflict, and broken automations', () => {
    const items = collectNeedsYou({
      tasks: [
        task({ name: 'GENERAL/failed.md', status: 'Failed', title: 'It broke' }),
        task({ name: 'ORG/site-down.md', project: 'ORG', priority: 'High', title: 'Site down' }),
      ],
      threads: [ws(thread('needs_review')), ws(thread('awaiting_approval')), ws(thread('conflict'))],
      automations: [auto('priority-inbox', 'graph.json does not parse')],
    });
    expect(items.map(i => i.title)).toEqual([
      'It broke', 'Thread needs_review', 'Thread awaiting_approval', 'Thread conflict', 'priority-inbox', 'Site down',
    ]);
    expect(items[0]).toMatchObject({ kind: 'failed-task', to: '/tasks/by-name/GENERAL/failed.md', context: ['Task', 'GENERAL', 'Failed'] });
    expect(items[1]).toMatchObject({ kind: 'thread', to: '/workspaces/fw-1', context: ['Thread', 'CHURCH work', 'Needs review'] });
    expect(items[2].context[2]).toBe('Plan awaiting approval');
    expect(items[3].context[2]).toBe('Merge conflict');
    expect(items[4]).toMatchObject({ kind: 'automation', to: '/automations/priority-inbox', context: ['Automation', 'graph.json does not parse'] });
    expect(items[5]).toMatchObject({ kind: 'high-task', context: ['Task', 'ORG', 'High'] });
  });

  it('never invents: ordinary, scheduled, prompt, running, paused and disabled-project tasks are not listed', () => {
    const items = collectNeedsYou({
      tasks: [
        task({ priority: 'Medium' }),
        task({ priority: 'High', schedule: 'daily 07:00' }),
        task({ priority: 'High', type: 'prompt' }),
        task({ status: 'Failed', type: 'prompt' }),
        task({ priority: 'High', status: 'In Progress' }),
        task({ priority: 'High', status: 'Paused' }),
        task({ priority: 'High', projectEnabled: false }),
      ],
      threads: [ws(thread('running')), ws(thread('done')), ws(thread('failed'))],
      automations: [auto('fine', null)],
    });
    expect(items).toEqual([]);
  });

  it('lists a Paused automation arming task: it does nothing until the owner acts on it', () => {
    const items = collectNeedsYou({
      tasks: [
        task({ name: 'Personal/priority-inbox.md', project: 'Personal', type: 'automation', status: 'Paused', title: 'Priority inbox (personal account)' }),
        task({ name: 'Off/inbox.md', project: 'Off', type: 'automation', status: 'Paused', projectEnabled: false }),
        task({ name: 'Personal/running.md', type: 'automation', status: 'Pending' }),
      ],
      threads: [],
      automations: [],
    });
    expect(items).toEqual([expect.objectContaining({
      kind: 'paused-automation', title: 'Priority inbox (personal account)',
      context: ['Automation', 'Personal', 'Paused'], to: '/tasks/by-name/Personal/priority-inbox.md',
    })]);
  });

  it('keeps breakage before backlog, and inside a group puts the longest-waiting first, then by priority', () => {
    const items = collectNeedsYou({
      tasks: [
        task({ name: 'G/new-high.md', priority: 'High', title: 'new high', createdAt: '2026-10-26T00:00:00Z' }),
        task({ name: 'G/old-high.md', priority: 'High', title: 'old high', createdAt: '2026-09-13T00:00:00Z' }),
        task({ name: 'G/no-date.md', priority: 'High', title: 'no date' }),
        task({ name: 'G/f-low.md', status: 'Failed', priority: 'Low', title: 'failed low', createdAt: '2026-10-01T00:00:00Z' }),
        task({ name: 'G/f-high.md', status: 'Failed', priority: 'High', title: 'failed high', createdAt: '2026-10-01T00:00:00Z' }),
        task({ name: 'G/f-old.md', status: 'Failed', priority: 'Low', title: 'failed old', createdAt: '2026-09-01T00:00:00Z' }),
        task({ name: 'G/paused.md', type: 'automation', status: 'Paused', title: 'paused auto' }),
      ],
      threads: [ws(thread('needs_review'))],
      automations: [auto('broken', 'bad graph')],
    });
    expect(items.map(i => i.title)).toEqual([
      'failed old', 'failed high', 'failed low',
      'Thread needs_review', 'broken', 'paused auto',
      'old high', 'new high', 'no date',
    ]);
  });

  it('falls back to the file name when a task has no title', () => {
    const [item] = collectNeedsYou({ tasks: [task({ name: 'Work/fix-it.md', project: 'Work', priority: 'High' })], threads: [], automations: [] });
    expect(item.title).toBe('fix-it');
  });
});

describe('runningThreads', () => {
  it('counts queued, planning and running threads, nothing parked', () => {
    const list = ['queued', 'planning', 'running', 'needs_review', 'done', 'draft'].map(s => ws(thread(s as Thread['status'])));
    expect(runningThreads(list).map(t => t.thread.status)).toEqual(['queued', 'planning', 'running']);
  });
});

describe('time words', () => {
  const now = new Date(2026, 9, 26, 19, 30); // Mon Oct 26 2026, 19:30 local
  it('greets by the hour', () => {
    expect(greeting(new Date(2026, 9, 26, 6))).toBe('Good morning');
    expect(greeting(new Date(2026, 9, 26, 13))).toBe('Good afternoon');
    expect(greeting(now)).toBe('Good evening');
    expect(greeting(new Date(2026, 9, 26, 2))).toBe('Good evening');
  });
  it('dayTime says Today, a weekday within a week, else a date', () => {
    expect(dayTime(new Date(2026, 9, 26, 7, 4).toISOString(), now)).toBe('Today 7:04');
    expect(dayTime(new Date(2026, 9, 27, 7, 0).toISOString(), now)).toBe('Tue 7:00');
    expect(dayTime(new Date(2026, 9, 25, 10, 28).toISOString(), now)).toBe('Sun 10:28');
    expect(dayTime(new Date(2026, 10, 9, 9, 0).toISOString(), now)).toBe('Nov 9 9:00');
  });
  it('whenPhrase reads as a sentence', () => {
    expect(whenPhrase(new Date(2026, 9, 26, 21, 0).toISOString(), now)).toBe('today at 21:00');
    expect(whenPhrase(new Date(2026, 9, 27, 7, 0).toISOString(), now)).toBe('tomorrow at 7:00');
    expect(whenPhrase(new Date(2026, 9, 29, 9, 0).toISOString(), now)).toBe('Thu at 9:00');
  });
});

describe('summarySentence', () => {
  const now = new Date(2026, 9, 26, 19, 30);
  const next = { name: 'Daily Morning Briefing', at: new Date(2026, 9, 27, 7, 0).toISOString() };
  it('says the three facts the bench is about', () => {
    expect(summarySentence({ needs: 3, running: 0, next, now })).toEqual({
      lead: '3 things need you.', rest: 'Nothing is running. Next: Daily Morning Briefing tomorrow at 7:00.',
    });
  });
  it('handles one, none and no schedule', () => {
    expect(summarySentence({ needs: 1, running: 1, next: null, now })).toEqual({
      lead: '1 thing needs you.', rest: '1 thing is running. Nothing is scheduled.',
    });
    expect(summarySentence({ needs: 0, running: 4, next, now }).lead).toBe('Nothing needs you.');
    expect(summarySentence({ needs: 0, running: 4, next, now }).rest).toMatch(/^4 things are running\./);
  });
});

describe('titleFor', () => {
  it('says a task by its title when the task list has one, else by its file name', () => {
    const titles = taskTitles([
      task({ name: 'PROMPTS/prompt-daily-briefing.md', title: 'Daily Morning Briefing', type: 'prompt' }),
      task({ name: 'GENERAL/untitled.md' }),
    ]);
    expect(titleFor('PROMPTS/prompt-daily-briefing.md', titles)).toBe('Daily Morning Briefing');
    expect(titleFor('GENERAL/untitled.md', titles)).toBe('untitled');
    expect(titleFor('SELF/unknown.md', titles)).toBe('unknown');
  });
});

describe('source states -- a section never states an empty fact it does not know', () => {
  it('fromQuery: data is loaded; an error with no data is failed; an error over old data is still loaded', () => {
    expect(fromQuery({ data: undefined })).toEqual({ loaded: false, failed: false });
    expect(fromQuery({ data: [], isError: false })).toEqual({ loaded: true, failed: false });
    expect(fromQuery({ data: undefined, isError: true })).toEqual({ loaded: false, failed: true });
    expect(fromQuery({ data: [1], isError: true })).toEqual({ loaded: true, failed: false });
  });
  it('sourceState: any failed source fails the section, else any loading one keeps it loading', () => {
    const ok = { loaded: true, failed: false };
    const wait = { loaded: false, failed: false };
    const bad = { loaded: false, failed: true };
    expect(sourceState(ok, ok)).toBe('ready');
    expect(sourceState(ok, wait)).toBe('loading');
    expect(sourceState(wait, bad)).toBe('failed');
  });
});

describe('homeConnection -- driven by the 5s status poll', () => {
  const sources = [{ name: 'tasks', loaded: true, failed: false }];
  it('live while the last status poll succeeded', () => {
    expect(homeConnection({ hasData: true, isError: false, updatedAt: 1 }, sources)).toEqual({ kind: 'live' });
  });
  it('down when the server has never answered and the last try failed', () => {
    expect(homeConnection({ hasData: false, isError: true, updatedAt: 0 }, sources)).toEqual({ kind: 'down' });
  });
  it('still loading (live) before the first answer, without an error', () => {
    expect(homeConnection({ hasData: false, isError: false, updatedAt: 0 }, sources)).toEqual({ kind: 'live' });
  });
  it('stale when it answered before and the latest poll failed', () => {
    expect(homeConnection({ hasData: true, isError: true, updatedAt: 1234 }, sources)).toEqual({ kind: 'stale', since: 1234 });
  });
  it('partial when the server answers but a source failed with nothing loaded', () => {
    expect(homeConnection({ hasData: true, isError: false, updatedAt: 1 }, [
      { name: 'tasks', loaded: false, failed: true }, { name: 'schedule', loaded: true, failed: false }, { name: 'activity', loaded: false, failed: true },
    ])).toEqual({ kind: 'partial', failed: ['tasks', 'activity'] });
  });
});

describe('updatedAgo', () => {
  it('says seconds under a minute, then minutes, then hours', () => {
    expect(updatedAgo(0)).toBe('Updated just now');
    expect(updatedAgo(40_000)).toBe('Updated 40s ago');
    expect(updatedAgo(150_000)).toBe('Updated 2m ago');
    expect(updatedAgo(2 * 3_600_000 + 5)).toBe('Updated 2h ago');
  });
});
