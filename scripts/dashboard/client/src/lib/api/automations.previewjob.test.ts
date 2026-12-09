import { describe, it, expect, vi, afterEach } from 'vitest';

import { fetchPreviewJob } from './automations';

/**
 * "No preview yet" is an ANSWER (200, JSON null), so polling for it never puts a
 * 404 in the console; a real 404 is a failure and must not read as "none".
 */
afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'application/json' } })));

describe('fetchPreviewJob', () => {
  it('reads a 200 null as no job', async () => {
    respond(200, 'null');
    expect(await fetchPreviewJob('inbox')).toBeNull();
  });

  it('returns the job when there is one', async () => {
    const job = { runId: 'r1', state: 'running', startedAt: 't', exitCode: null, logTail: '' };
    respond(200, JSON.stringify(job));
    expect(await fetchPreviewJob('inbox')).toEqual(job);
  });

  it('does NOT read a 404 as "none": that would hide a missing route', async () => {
    respond(404, JSON.stringify({ error: 'nope' }));
    await expect(fetchPreviewJob('inbox')).rejects.toThrow(/404/);
  });
});
