import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { fetchReferences } from './automations.references';

/** The real `fetchJSON` runs; only the network is faked, so the 422 path is the real `ApiError`. */
const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

const LINK = { from: 'a', to: 'b', setting: 'prompt', expr: 'a.x', root: 'node', upstream: true, problem: null };
const OK = { references: [LINK], problems: [], partial: false };

let fetchMock: ReturnType<typeof answer>;
const use = (status: number, body: unknown) => { fetchMock = answer(status, body); vi.stubGlobal('fetch', fetchMock); };

beforeEach(() => use(200, OK));
afterEach(() => vi.unstubAllGlobals());

describe('fetchReferences', () => {
  it('POSTs an empty body for the saved graph', async () => {
    await expect(fetchReferences('inbox triage')).resolves.toEqual(OK);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/automations\/inbox%20triage\/references$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it('sends only nodes and edges of the draft', async () => {
    await fetchReferences('a', { nodes: [], edges: [], id: 'x' } as never);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toEqual({ graph: { nodes: [], edges: [] } });
  });

  it('a 422 with partial:true is an answer, not a failure', async () => {
    use(422, { error: 'a template has a syntax error', references: [LINK], problems: ['bad'], partial: true });
    const out = await fetchReferences('a');
    expect(out.partial).toBe(true);
    expect(out.problems).toEqual(['bad']);
    expect(out.references).toHaveLength(1);
  });

  it('a 422 that is not a partial answer, and any other error, are thrown', async () => {
    use(500, { error: 'boom' });
    await expect(fetchReferences('a')).rejects.toThrow(/boom/);
    use(422, { error: 'graph must be an object' });
    await expect(fetchReferences('a')).rejects.toThrow(/graph must be/);
  });

  it.each([
    ['a bare array', [LINK]],
    ['no partial flag', { references: [LINK], problems: [] }],
    ['a link missing upstream', { references: [{ ...LINK, upstream: undefined }], problems: [], partial: false }],
    ['an unknown root', { references: [{ ...LINK, root: 'nope' }], problems: [], partial: false }],
  ])('throws on %s', async (_label, body) => {
    use(200, body);
    await expect(fetchReferences('a')).rejects.toThrow(/did not answer/);
  });
});
