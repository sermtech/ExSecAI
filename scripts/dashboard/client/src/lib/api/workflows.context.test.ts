import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchWorkflowContext,
  uploadWorkflowContext,
  workflowContextDownloadUrl,
  deleteWorkflowContext,
} from './workflows';

// The context helpers are the only place the client encodes the workflow
// context contract (route shape, `files` multipart field, `?branch=`), so the
// URL each one builds is the thing worth pinning.

type FetchMock = ReturnType<typeof vi.fn>;

function mockFetch(body: unknown, init?: { ok?: boolean; status?: number; text?: string }): FetchMock {
  const fn = vi.fn(async () => ({
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
    text: async () => init?.text ?? JSON.stringify(body),
  }));
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

function lastCall(fn: FetchMock): [string, RequestInit | undefined] {
  return fn.mock.calls[fn.mock.calls.length - 1] as [string, RequestInit | undefined];
}

const realFetch = globalThis.fetch;

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { globalThis.fetch = realFetch; });

describe('fetchWorkflowContext', () => {
  it('lists the workflow root context when no branch is given', async () => {
    const fn = mockFetch([{ name: 'brief.txt', path: 'brief.txt', size: 12 }]);
    const files = await fetchWorkflowContext('wf 1');
    expect(lastCall(fn)[0]).toBe('/api/workflows/wf%201/context');
    expect(files).toHaveLength(1);
  });

  it('targets a branch when one is given', async () => {
    const fn = mockFetch([]);
    await fetchWorkflowContext('wf1', 'b 2');
    expect(lastCall(fn)[0]).toBe('/api/workflows/wf1/context?branch=b+2');
  });
});

describe('uploadWorkflowContext', () => {
  it('posts every file under the `files` field and returns the server list', async () => {
    const fn = mockFetch({ ok: true, uploaded: [{ ok: true, path: 'a.txt', name: 'a.txt' }] });
    const res = await uploadWorkflowContext('wf1', [
      new File(['a'], 'a.txt'),
      new File(['b'], 'b.txt'),
    ]);

    const [url, init] = lastCall(fn);
    expect(url).toBe('/api/workflows/wf1/context/upload');
    expect(init?.method).toBe('POST');
    const body = init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.getAll('files')).toHaveLength(2);
    // No Content-Type header: the browser must set the multipart boundary.
    expect(init?.headers).toBeUndefined();
    expect(res.uploaded).toHaveLength(1);
  });

  it('threads the branch through as a query parameter', async () => {
    const fn = mockFetch({ ok: true, uploaded: [] });
    await uploadWorkflowContext('wf1', [new File(['a'], 'a.txt')], 'b2');
    expect(lastCall(fn)[0]).toBe('/api/workflows/wf1/context/upload?branch=b2');
  });

  it('throws with the server status and body when the upload is refused', async () => {
    mockFetch(null, { ok: false, status: 413, text: '{"error":"File too large"}' });
    await expect(uploadWorkflowContext('wf1', [new File(['a'], 'a.txt')]))
      .rejects.toThrow('413: {"error":"File too large"}');
  });
});

describe('workflowContextDownloadUrl', () => {
  it('encodes the path so a nested name survives', () => {
    expect(workflowContextDownloadUrl('wf1', 'sub dir/a&b.txt'))
      .toBe('/api/workflows/wf1/context/download?path=sub+dir%2Fa%26b.txt');
  });

  it('appends the branch', () => {
    expect(workflowContextDownloadUrl('wf1', 'a.txt', 'b 2'))
      .toBe('/api/workflows/wf1/context/download?path=a.txt&branch=b+2');
  });
});

describe('deleteWorkflowContext', () => {
  it('sends DELETE with the path query parameter', async () => {
    const fn = mockFetch({ ok: true });
    await deleteWorkflowContext('wf1', 'a.txt');
    const [url, init] = lastCall(fn);
    expect(url).toBe('/api/workflows/wf1/context?path=a.txt');
    expect(init?.method).toBe('DELETE');
  });

  it('appends the branch', async () => {
    const fn = mockFetch({ ok: true });
    await deleteWorkflowContext('wf1', 'a.txt', 'b2');
    expect(lastCall(fn)[0]).toBe('/api/workflows/wf1/context?path=a.txt&branch=b2');
  });
});
