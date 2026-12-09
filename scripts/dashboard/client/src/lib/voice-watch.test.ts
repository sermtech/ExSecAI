import { describe, it, expect } from 'vitest';
import { WATCHED_TOPICS, diffFinished, summarize } from './voice-watch';

const run = (id: string, name: string) => ({ id, name, status: 'running' });
const done = (id: string, name: string, status = 'done') => ({ id, name, status });

describe('diffFinished', () => {
  it('reports a run that has just reached a terminal status', () => {
    const before = [run('c1', 'Pricing council')];
    const after = [done('c1', 'Pricing council')];
    expect(diffFinished('councils', before, after).map((f) => f.id)).toEqual(['c1']);
  });

  it('says nothing on the first snapshot, when there is no previous state', () => {
    // Otherwise every page load announces every finished run ever, out loud.
    expect(diffFinished('councils', null, [done('c1', 'Old council')])).toEqual([]);
  });

  it('says nothing when a run was already terminal before', () => {
    const s = [done('c1', 'Pricing council')];
    expect(diffFinished('councils', s, s)).toEqual([]);
  });

  it('says nothing for a run that is still going', () => {
    expect(diffFinished('councils', [run('c1', 'x')], [run('c1', 'x')])).toEqual([]);
  });

  it('ignores a run that appears already-finished, never having been seen running', () => {
    // A council created and completed between two snapshots is not something the user
    // was waiting on in this session; announcing it is noise.
    expect(diffFinished('councils', [], [done('c9', 'Imported')])).toEqual([]);
  });

  it('treats failed and stopped as finished too, not just success', () => {
    const ids = (s: string) => diffFinished('councils', [run('c1', 'x')], [done('c1', 'x', s)]).map((f) => f.id);
    expect(ids('failed')).toEqual(['c1']);
    expect(ids('stopped')).toEqual(['c1']);
    expect(ids('completed')).toEqual(['c1']);
  });

  it('works for ralph loops, which carry the same id/name/status shape', () => {
    const finished = diffFinished('ralph-loops', [run('l1', 'refactor loop')], [done('l1', 'refactor loop')]);
    expect(finished).toHaveLength(1);
    expect(finished[0].topic).toBe('ralph-loops');
  });

  it('tolerates a snapshot that is not an array rather than throwing at the user', () => {
    expect(diffFinished('councils', [run('c1', 'x')], null)).toEqual([]);
    expect(diffFinished('councils', [run('c1', 'x')], { oops: true })).toEqual([]);
  });
});

describe('summarize', () => {
  it('is one short spoken sentence naming the thing and its outcome', () => {
    const line = summarize({ topic: 'councils', id: 'c1', name: 'Pricing council', status: 'done' });
    expect(line).toMatch(/Pricing council/);
    expect(line).toMatch(/council/i);
    expect(line.length).toBeLessThan(120);
    expect(line).not.toMatch(/[{}[\]"]/); // never read JSON or ids aloud
  });

  it('says plainly when a run failed', () => {
    expect(summarize({ topic: 'councils', id: 'c1', name: 'Pricing', status: 'failed' })).toMatch(/fail/i);
  });

  it('falls back to the id only when there is no name, and still reads cleanly', () => {
    const line = summarize({ topic: 'ralph-loops', id: 'l1', name: '', status: 'done' });
    expect(line).toMatch(/l1/);
    expect(line).not.toMatch(/undefined|null/);
  });
});

describe('WATCHED_TOPICS', () => {
  it('are topics the server actually registers', () => {
    // Registered per server/routes/AGENTS.md: tasks, schedule, scheduler-status,
    // commands, ralph-loops, ralph-loops-grouped, ralph-loop-state, councils.
    const registered = ['tasks', 'schedule', 'scheduler-status', 'commands', 'ralph-loops',
      'ralph-loops-grouped', 'ralph-loop-state', 'councils'];
    for (const t of WATCHED_TOPICS) expect(registered).toContain(t);
  });
});
