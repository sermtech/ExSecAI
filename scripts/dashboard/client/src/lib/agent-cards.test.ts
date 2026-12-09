import { describe, it, expect } from 'vitest';
import { filterAgentCards, kindCounts, NO_AGENT_CHIPS, wakeTimes, type AgentFlags } from './agent-cards';
import type { AgentSummary, SchedulerStatus, WakeAgentState } from './types';

const agent = (name: string, role = 'does things'): AgentSummary =>
  ({ id: name, name, role, fileName: name, source: 'app', editable: true, external: false, findings: [] });
const A = [agent('ministry', 'Church work'), agent('builder', 'Shared builder'), agent('chief', 'General manager')];
const flags: Record<string, AgentFlags> = {
  ministry: { kind: 'owner', color: null, needsMe: true, running: false },
  builder: { kind: 'specialist', color: null, needsMe: false, running: true },
  chief: { kind: 'system', color: null, needsMe: false, running: false },
};
const wakes: Record<string, WakeAgentState> = {
  ministry: { slug: 'ministry', state: 'paused', tasks: [] },
  builder: { slug: 'builder', state: 'running', tasks: [] },
};
const names = (chips = NO_AGENT_CHIPS, query = '') =>
  filterAgentCards(A, (a) => flags[a.name], (a) => wakes[a.name], chips, query).map((a) => a.name);

describe('filterAgentCards', () => {
  it('keeps every agent with no chip and no search', () => expect(names()).toEqual(['ministry', 'builder', 'chief']));
  it('Kind keeps one kind', () => expect(names({ ...NO_AGENT_CHIPS, kind: 'specialist' })).toEqual(['builder']));
  it('Needs me keeps an agent whose chat is waiting', () => expect(names({ ...NO_AGENT_CHIPS, needs: true })).toEqual(['ministry']));
  it('Running keeps an agent with a running chat', () => expect(names({ ...NO_AGENT_CHIPS, state: 'running' })).toEqual(['builder']));
  it('Paused keeps an agent whose wake-ups are paused', () => expect(names({ ...NO_AGENT_CHIPS, state: 'paused' })).toEqual(['ministry']));
  it('chips combine (AND)', () => expect(names({ kind: 'owner', needs: true, state: 'running' })).toEqual([]));
  it('search matches the name or the description, any case', () => {
    expect(names(NO_AGENT_CHIPS, 'CHURCH')).toEqual(['ministry']);
    expect(names(NO_AGENT_CHIPS, 'build')).toEqual(['builder']);
  });
  it('an agent with no kind matches no Kind chip', () => {
    const none = filterAgentCards([agent('x')], () => ({ kind: null, color: null, needsMe: false, running: false }), () => undefined, { ...NO_AGENT_CHIPS, kind: 'owner' }, '');
    expect(none).toEqual([]);
  });
});

describe('kindCounts', () => {
  it('counts each kind', () => expect(kindCounts(A, (a) => flags[a.name])).toEqual({ owner: 1, specialist: 1, system: 1 }));
});

describe('wakeTimes', () => {
  const status = (jobs: Partial<SchedulerStatus['jobs'][number]>[]): SchedulerStatus =>
    ({ enabled: true, jobs: jobs.map((j) => ({ schedule: '', cronExpr: null, isRunning: false, taskName: '', ...j })) });
  const wake: WakeAgentState = { slug: 'a', state: 'running', tasks: [{ name: 'AGENTS/a-1.md', status: 'Pending' }, { name: 'AGENTS/a-2.md', status: 'Pending' }] };

  it('takes the last run from the agent\'s run record and the earliest nextRun of the agent\'s own tasks', () => {
    const t = wakeTimes(wake, status([
      { taskName: 'AGENTS/a-1.md', state: 'active', nextRun: '2026-11-20T10:00:00Z', lastFired: '2026-11-17T10:00:00Z' },
      { taskName: 'AGENTS/a-2.md', state: 'active', nextRun: '2026-11-19T10:00:00Z', lastFired: '2026-11-18T10:00:00Z' },
      { taskName: 'AGENTS/other.md', state: 'active', nextRun: '2026-11-18T12:00:00Z', lastFired: '2026-11-18T11:00:00Z' },
    ]));
    expect(t).toEqual({ nextRun: '2026-11-19T10:00:00Z' }); // lastFired is a task's Last Run: its creation or Play time, not a run
    const ran = { ...wake, lastRun: { at: '2026-11-12T07:00:01.000Z', kind: 'schedule', status: 'Completed' } };
    expect(wakeTimes(ran, status([{ taskName: 'AGENTS/a-1.md', state: 'active', nextRun: '2026-11-20T10:00:00Z', lastFired: '2026-11-18T10:00:00Z' }])))
      .toEqual({ lastRun: '2026-11-12T07:00:01.000Z', nextRun: '2026-11-20T10:00:00Z' });
  });
  it('an agent that never ran has no lastRun, whatever its tasks say; the run record needs no scheduler status', () => {
    expect(wakeTimes({ ...wake, lastRun: null }, status([{ taskName: 'AGENTS/a-1.md', state: 'active', lastFired: '2026-11-18T10:00:00Z' }]))).toEqual({});
    expect(wakeTimes({ ...wake, lastRun: { at: '2026-11-12T07:00:01.000Z', kind: 'manual', status: 'Failed' } }, undefined)).toEqual({ lastRun: '2026-11-12T07:00:01.000Z' });
    expect(wakeTimes({ ...wake, lastRun: { at: 'garbage', kind: 'schedule', status: 'Completed' } }, undefined)).toEqual({});
  });
  it('ignores a paused job\'s nextRun and an unreadable lastFired', () => {
    const t = wakeTimes(wake, status([{ taskName: 'AGENTS/a-1.md', state: 'paused', nextRun: '2026-11-20T10:00:00Z', lastFired: 'null' }]));
    expect(t).toEqual({});
  });
  it('is empty without wake tasks or without a status', () => {
    expect(wakeTimes(undefined, status([]))).toEqual({});
    expect(wakeTimes(wake, undefined)).toEqual({});
  });
});
