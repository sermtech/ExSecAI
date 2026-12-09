/**
 * The agent co-builder's one route. Its answer is shape-checked like every read
 * in `automations.around.ts`: a draft loaded from a guessed shape would put a
 * graph on the canvas that the engine's own loader would refuse.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { draftAutomation } from './automations.around';
import { ApiError, fetchJSON } from './base';

vi.mock('./base', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./base')>()),
  fetchJSON: vi.fn(),
}));

const fj = vi.mocked(fetchJSON);
beforeEach(() => { fj.mockReset(); });

/** The three fields every draft answer carries (item 8). */
const EXTRA = { effectiveUses: ['notify'], when: null, whenProblem: null };

const GRAPH = {
  nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'say', kind: 'step', label: 'say' }],
  edges: [{ from: 'wake', to: 'say', kind: 'main', port: 0, inputPort: 0 }],
};

describe('draftAutomation', () => {
  it('POSTs the description (and the model when given) to /:name/draft', async () => {
    fj.mockResolvedValue({ graph: GRAPH, problems: [], costUsd: 0.0123, valid: true, ...EXTRA });
    await draftAutomation('inbox', { description: 'check mail', model: 'p/m' });
    const [url, init] = fj.mock.calls[0];
    expect(url).toMatch(/\/automations\/inbox\/draft$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ description: 'check mail', model: 'p/m' });
  });

  it('omits the model when none was chosen', async () => {
    fj.mockResolvedValue({ graph: GRAPH, problems: [], costUsd: 0, valid: true, ...EXTRA });
    await draftAutomation('inbox', { description: 'check mail' });
    expect(JSON.parse(fj.mock.calls[0][1]?.body as string)).toEqual({ description: 'check mail' });
  });

  it('returns a valid draft as is', async () => {
    fj.mockResolvedValue({ graph: GRAPH, problems: [], costUsd: 0.0123, valid: true, ...EXTRA });
    await expect(draftAutomation('inbox', { description: 'x' })).resolves.toEqual({
      graph: GRAPH, problems: [], costUsd: 0.0123, valid: true, ...EXTRA,
    });
  });

  it('keeps an invalid draft AND its problems, turning problem objects into sentences', async () => {
    fj.mockResolvedValue({
      graph: GRAPH, costUsd: 0.05, valid: false, ...EXTRA,
      problems: ['plain text', { kind: 'load', line: 4, column: 2, message: 'unknown type "zap"' }, { kind: 'schema', line: null, message: 'no trigger' }],
    });
    const r = await draftAutomation('inbox', { description: 'x' });
    expect(r.valid).toBe(false);
    expect(r.graph).toEqual(GRAPH);
    expect(r.problems).toEqual(['plain text', 'line 4: unknown type "zap"', 'no trigger']);
  });

  it('accepts a null graph only when the draft is invalid', async () => {
    fj.mockResolvedValue({ graph: null, problems: ['not JSON'], costUsd: 0.02, valid: false, effectiveUses: null, when: null, whenProblem: null });
    await expect(draftAutomation('inbox', { description: 'x' })).resolves.toMatchObject({ graph: null, valid: false });
  });

  it('passes effectiveUses, a validated schedule/email/manual when, and whenProblem through', async () => {
    for (const when of [
      { kind: 'schedule', schedule: 'daily at 9:00' },
      { kind: 'email', poll: '5m', match: 'is:unread' },
      { kind: 'manual' },
    ]) {
      fj.mockResolvedValue({ graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: ['notify', 'google:gmail-search'], when, whenProblem: null });
      const r = await draftAutomation('inbox', { description: 'x' });
      expect(r.effectiveUses).toEqual(['notify', 'google:gmail-search']);
      expect(r.when).toEqual(when);
    }
    fj.mockResolvedValue({ graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: null, when: null, whenProblem: 'the trigger suggestion was dropped: x' });
    await expect(draftAutomation('inbox', { description: 'x' })).resolves.toMatchObject({ effectiveUses: null, when: null, whenProblem: 'the trigger suggestion was dropped: x' });
  });

  it.each([
    ['not an object', 'nope'],
    ['no effectiveUses field', { graph: GRAPH, problems: [], costUsd: 0, valid: true, when: null, whenProblem: null }],
    ['effectiveUses that is not a string list', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [1], when: null, whenProblem: null }],
    ['no when field', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [], whenProblem: null }],
    ['a when of an unknown kind', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [], when: { kind: 'webhook' }, whenProblem: null }],
    ['a schedule when without a schedule', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [], when: { kind: 'schedule' }, whenProblem: null }],
    ['an email when without match', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [], when: { kind: 'email', poll: '5m' }, whenProblem: null }],
    ['a whenProblem that is not text', { graph: GRAPH, problems: [], costUsd: 0, valid: true, effectiveUses: [], when: null, whenProblem: 4 }],
    ['no costUsd', { graph: GRAPH, problems: [], valid: true }],
    ['a NaN cost', { graph: GRAPH, problems: [], costUsd: Number.NaN, valid: true }],
    ['valid without a graph', { graph: null, problems: [], costUsd: 0, valid: true }],
    ['valid with problems', { graph: GRAPH, problems: ['x'], costUsd: 0, valid: true }],
    ['problems that are not strings or objects with a message', { graph: GRAPH, problems: [7], costUsd: 0, valid: false }],
    ['a graph with no nodes array', { graph: { edges: [] }, problems: [], costUsd: 0, valid: true }],
    ['a raw graph.json document (edges have no port)', {
      graph: { nodes: [{ id: 'a', kind: 'trigger' }], edges: [{ from: 'a', to: 'b' }] }, problems: [], costUsd: 0, valid: true,
    }],
  ])('throws on a malformed answer: %s', async (_why, body) => {
    fj.mockResolvedValue(body);
    await expect(draftAutomation('inbox', { description: 'x' })).rejects.toThrow(/POST \/automations\/inbox\/draft did not answer/);
  });

  it('lets the server refusal through untouched so the caller can tell 409 from 422', async () => {
    fj.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'a draft for "inbox" is already running' })));
    await expect(draftAutomation('inbox', { description: 'x' })).rejects.toMatchObject({ status: 409 });
  });
});
