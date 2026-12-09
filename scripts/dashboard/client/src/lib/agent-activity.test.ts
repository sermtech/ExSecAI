import { describe, it, expect } from 'vitest';
import { reduceActivity, isActivityEvent, attachActivityToRun, activitySeed } from './agent-activity';
import type { ActivityRecord, ReduceContext, ActivityEvent } from './agent-activity-types';

/**
 * DRIFT GUARD: the exact same normalized fixtures the server test
 * (`test/agent-activity.test.js`) asserts against `scripts/core/agent-activity.js`
 * are asserted here against this file's `reduceActivity`. If the two ever
 * disagree on the structural rule, one of the two test files goes red.
 *
 * Read through Vite's own glob rather than `node:fs`, because the client
 * tsconfig deliberately carries no node types (see the same pattern in
 * markdown-renderer-single-source.test.ts / style-contract.test.ts).
 */
interface NormalizedFixture {
  name: string;
  ctx: ReduceContext;
  events: ActivityEvent[];
  expected: ActivityRecord;
}

const FIXTURE_MODULES = import.meta.glob('../../../../../test/fixtures/agent-activity/normalized/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, NormalizedFixture>;

const FIXTURES = Object.values(FIXTURE_MODULES);

describe('agent-activity reduceActivity -- shared normalized fixtures (drift guard)', () => {
  it('found the fixture directory and it is not empty', () => {
    expect(FIXTURES.length).toBeGreaterThan(0);
  });

  for (const fixture of FIXTURES) {
    it(`fixture: ${fixture.name}`, () => {
      const record = fixture.events.reduce<ActivityRecord | null>(
        (rec, ev) => reduceActivity(rec, ev, fixture.ctx),
        null,
      );
      expect(record).toEqual(fixture.expected);
    });
  }
});

describe('isActivityEvent', () => {
  it('recognizes the six activity event types and nothing else', () => {
    for (const type of ['thinking_start', 'thinking_delta', 'thinking_end', 'tool_start', 'tool_update', 'tool_end']) {
      expect(isActivityEvent({ type })).toBe(true);
    }
    for (const type of ['text_delta', 'turn_end', 'agent_end', 'error']) {
      expect(isActivityEvent({ type })).toBe(false);
    }
    expect(isActivityEvent(null)).toBe(false);
  });
});

describe('reduceActivity purity', () => {
  const ctx: ReduceContext = {
    harness: 'pi',
    reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true },
    now: 1,
  };

  it('never mutates its input record', () => {
    const before = reduceActivity(null, { type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' }, ctx);
    expect(before).not.toBeNull();
    deepFreeze(before);
    const after = reduceActivity(before, { type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'done' }, { ...ctx, now: 2 });
    expect(after).not.toBe(before);
    expect(before!.items[0]).toMatchObject({ status: 'running' });
    expect(after!.items[0]).toMatchObject({ status: 'done' });
  });

  it('returns the record unchanged (same reference) for an unknown stepId', () => {
    const record = reduceActivity(null, { type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' }, ctx);
    const unchanged = reduceActivity(record, { type: 'tool_update', stepId: 'nope', output: 'x' }, ctx);
    expect(unchanged).toBe(record);
  });
});

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const key of Object.keys(obj as object)) {
      deepFreeze((obj as Record<string, unknown>)[key]);
    }
  }
  return obj;
}

/**
 * DRIFT GUARD for the save levels: the client's CHAT_ACTIVITY_SAVE_LEVELS and
 * default mirror scripts/core/agent-activity.js SAVE_LEVELS / DEFAULT_SAVE_LEVEL
 * (the server validator reads core's). Read as raw text through Vite's glob, the
 * same no-node-types pattern the fixtures above use.
 */
const CORE_SOURCE = Object.values(import.meta.glob('../../../../core/agent-activity.js', {
  eager: true, query: '?raw', import: 'default',
}) as Record<string, string>)[0];

describe('save levels mirror scripts/core/agent-activity.js', () => {
  it('lists the same levels in the same order, with the same default', async () => {
    const { CHAT_ACTIVITY_SAVE_LEVELS, DEFAULT_CHAT_ACTIVITY_SAVE } = await import('./agent-activity-types');
    expect(CORE_SOURCE, 'core source must be found').toBeTruthy();
    const levels = /SAVE_LEVELS = Object\.freeze\(\[([^\]]*)\]\)/.exec(CORE_SOURCE)?.[1];
    const coreLevels = (levels ?? '').split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
    expect(coreLevels).toEqual([...CHAT_ACTIVITY_SAVE_LEVELS]);
    const def = /DEFAULT_SAVE_LEVEL = '([^']+)'/.exec(CORE_SOURCE)?.[1];
    expect(def).toBe(DEFAULT_CHAT_ACTIVITY_SAVE);
  });
});

describe('attachActivityToRun (client-only)', () => {
  const record: ActivityRecord = {
    v: 1, harness: 'pi',
    reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true },
    items: [{ kind: 'tool', stepId: 't1', tool: 'bash', input: 'ls', status: 'done', startedAt: 1, endedAt: 2 }],
  };
  type M = { id: string; role: string; activity?: ActivityRecord };

  it('attaches to the LAST assistant message after the last user message, skipping system rows', () => {
    const msgs: M[] = [
      { id: 'u0', role: 'user' }, { id: 'a0', role: 'assistant' },
      { id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' }, { id: 'a2', role: 'assistant' },
      { id: 'e', role: 'system' },
    ];
    const out = attachActivityToRun(msgs, record);
    expect(out.find((m) => m.id === 'a2')?.activity).toBe(record);
    expect(out.find((m) => m.id === 'a1')?.activity).toBeUndefined();
    expect(out.find((m) => m.id === 'a0')?.activity).toBeUndefined();
    expect(msgs[4].activity, 'input not mutated').toBeUndefined();
  });

  it('returns the same array when the run has no assistant message, or the record is empty', () => {
    const msgs: M[] = [{ id: 'a0', role: 'assistant' }, { id: 'u1', role: 'user' }];
    expect(attachActivityToRun(msgs, record)).toBe(msgs);
    expect(attachActivityToRun([{ id: 'a', role: 'assistant' }] as M[], null)).toHaveLength(1);
    const one: M[] = [{ id: 'a', role: 'assistant' }];
    expect(attachActivityToRun(one, { ...record, items: [] })).toBe(one);
  });

  it('activitySeed accepts a record and turns anything else into null', () => {
    expect(activitySeed(record)).toBe(record);
    expect(activitySeed(null)).toBeNull();
    expect(activitySeed(undefined)).toBeNull();
    expect(activitySeed({ items: 'x' })).toBeNull();
  });
});
