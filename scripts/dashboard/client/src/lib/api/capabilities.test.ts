/** `/api/capabilities` URLs, methods and bodies (contract 6.2), against a mocked fetch. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  listCapabilities, invokeCapability, getCard, confirmCard, cancelCard, cardStarted,
} from './capabilities';

let calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('lib/api/capabilities', () => {
  it('hits the frozen routes', async () => {
    await listCapabilities();
    await invokeCapability({ capability: 'council', action: 'stop', params: { id: 'c-1' } });
    await getCard('card-1');
    await confirmCard('card-1');
    await cancelCard('card-1');
    await cardStarted('card-1', 'cap-9');
    expect(calls).toEqual([
      { url: '/api/capabilities', method: 'GET', body: undefined },
      { url: '/api/capabilities/invoke', method: 'POST', body: { capability: 'council', action: 'stop', params: { id: 'c-1' } } },
      { url: '/api/capabilities/cards/card-1', method: 'GET', body: undefined },
      { url: '/api/capabilities/cards/card-1/confirm', method: 'POST', body: undefined },
      { url: '/api/capabilities/cards/card-1/cancel', method: 'POST', body: undefined },
      { url: '/api/capabilities/cards/card-1/started', method: 'POST', body: { jobId: 'cap-9' } },
    ]);
  });

  it('a 409 surfaces as an error carrying the status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"not pending"}', { status: 409 })));
    await expect(confirmCard('card-1')).rejects.toMatchObject({ status: 409 });
  });
});
