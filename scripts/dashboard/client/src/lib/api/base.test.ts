// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchJSON, ApiError } from './base';

afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: string, ok = false) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok, status,
    text: async () => body,
    json: async () => JSON.parse(body),
  }));
};

describe('fetchJSON error shape', () => {
  it('returns the parsed body on success', async () => {
    respond(200, '{"a":1}', true);
    await expect(fetchJSON('/x')).resolves.toEqual({ a: 1 });
  });

  // Every existing caller reads err.message and must keep working.
  it('keeps the message format it always had', async () => {
    respond(500, 'boom');
    await expect(fetchJSON('/x')).rejects.toThrow('500: boom');
  });

  it('exposes the status so a caller can branch on it', async () => {
    respond(409, '{"error":"changed"}');
    await expect(fetchJSON('/x')).rejects.toBeInstanceOf(ApiError);
    respond(409, '{"error":"changed"}');
    await fetchJSON('/x').catch(err => expect(err.status).toBe(409));
  });

  it('exposes the parsed body, so a 409 need not be scraped out of a string', async () => {
    respond(409, '{"error":"changed","current":{"content":"theirs","modified":"t1"}}');
    await fetchJSON('/x').catch((err: ApiError) => {
      expect(err.body?.current).toEqual({ content: 'theirs', modified: 't1' });
    });
  });

  it('survives a non-JSON error body', async () => {
    respond(502, '<html>gateway</html>');
    await fetchJSON('/x').catch((err: ApiError) => {
      expect(err.body).toBeUndefined();
      expect(err.message).toContain('gateway');
    });
  });
});
