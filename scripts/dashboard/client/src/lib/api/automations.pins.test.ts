import { describe, it, expect, vi, afterEach } from 'vitest';

import { deleteAutomationPin, fetchAutomationPins, putAutomationPin } from './automations.pins';

afterEach(() => vi.unstubAllGlobals());

function respond(body: unknown, status = 200) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('pin fetchers', () => {
  it('reads the pins map', async () => {
    const fn = respond({ pins: { make: { value: 1, source: null, pinnedAt: 't' } } });
    expect((await fetchAutomationPins('inbox')).pins.make.value).toBe(1);
    expect(String(fn.mock.calls[0]![0])).toMatch(/automations\/inbox\/pins$/);
  });

  it('PUTs a value, or a run id, to the node url', async () => {
    const fn = respond({ value: 2, source: null, pinnedAt: 't' });
    await putAutomationPin('inbox', 'make', { value: { a: 1 } });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/automations\/inbox\/pins\/make$/);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ value: { a: 1 } });
    await putAutomationPin('inbox', 'make', { runId: 'preview-1' });
    expect(JSON.parse((fn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ runId: 'preview-1' });
  });

  it('DELETEs, and a refusal is thrown rather than read as success', async () => {
    const fn = respond({ removed: 'make' });
    await deleteAutomationPin('inbox', 'make');
    expect((fn.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE');
    respond({ error: 'not pinned' }, 404);
    await expect(deleteAutomationPin('inbox', 'make')).rejects.toThrow(/404/);
  });
});
