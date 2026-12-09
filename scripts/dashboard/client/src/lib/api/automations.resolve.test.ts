/**
 * `POST /:name/resolve`: the request carries the draft graph only when asked, and an
 * answer of a shape the server was not promised throws instead of rendering a guess.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { resolveTemplateText } from './automations.around';
import { fetchJSON } from './base';

vi.mock('./base', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./base')>()),
  fetchJSON: vi.fn(),
}));

const fj = vi.mocked(fetchJSON);
beforeEach(() => { fj.mockReset(); });

const OK = { ok: true, value: 3, rendered: '3', approximate: false, refs: [], source: 'live', runId: 'r1' };
const REQ = { runId: 'r1', nodeId: 'n', text: '{{ a }}' };

describe('resolveTemplateText', () => {
  it('POSTs the body to the automation resolve route, with the abort signal', async () => {
    fj.mockResolvedValue(OK);
    const signal = new AbortController().signal;
    await expect(resolveTemplateText('inbox box', REQ, signal)).resolves.toEqual(OK);
    const [url, init] = fj.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/automations\/inbox%20box\/resolve$/);
    expect(init.method).toBe('POST');
    expect(init.signal).toBe(signal);
    expect(JSON.parse(init.body as string)).toEqual(REQ);
  });

  it('sends the draft graph when given one, and no graph key otherwise', async () => {
    fj.mockResolvedValue(OK);
    const graph = { nodes: [{ id: 'x', kind: 'step', label: 'x' }], edges: [] };
    await resolveTemplateText('a', { ...REQ, graph } as never);
    expect(JSON.parse((fj.mock.calls[0][1] as RequestInit).body as string).graph).toEqual(graph);
    await resolveTemplateText('a', REQ);
    expect('graph' in JSON.parse((fj.mock.calls[1][1] as RequestInit).body as string)).toBe(false);
  });

  it('passes an unresolvable template through as an answer, not an error', async () => {
    const bad = { ok: false, error: { kind: 'no-data', message: 'blocked' }, refs: [], source: 'preview', runId: 'r1' };
    fj.mockResolvedValue(bad);
    await expect(resolveTemplateText('a', REQ)).resolves.toEqual(bad);
  });

  it.each([
    ['not an object', 'nope'],
    ['no source', { ...OK, source: 'x' }],
    ['ok without rendered', { ...OK, rendered: 5 }],
    ['error with an unknown kind', { ok: false, error: { kind: 'weird', message: 'm' }, refs: [], source: 'live', runId: 'r1' }],
    ['neither ok nor error', { ok: 'maybe', refs: [], source: 'live', runId: 'r1' }],
  ])('throws on a shape it was not promised: %s', async (_n, body) => {
    fj.mockResolvedValue(body);
    await expect(resolveTemplateText('a', REQ)).rejects.toThrow(/did not answer/);
  });
});
