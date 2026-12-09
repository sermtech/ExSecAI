// ATDD (RED): the parent-side postMessage bridge that forwards widget
// window.exsecai requests to the server and posts responses back, correlated by
// id. Target: ./runtimeBridge.ts (does not exist yet).
import { describe, it, expect, vi } from 'vitest';
import { createBridge, EXSECAI_TAG } from './runtimeBridge';

function fakeEvent(data: unknown, source: { postMessage: (msg: unknown) => void } = { postMessage: vi.fn() }) {
  return { data, source } as unknown as MessageEvent;
}

describe('runtimeBridge', () => {
  it('ignores messages without the exsecai tag', async () => {
    const send = vi.fn();
    const bridge = createBridge({ send });
    await bridge.onMessage(fakeEvent({ hello: 'world' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('forwards a tagged request to send() and posts the reply back to the source, correlated by id', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, result: { content: 'data' } });
    const bridge = createBridge({ send });
    const source = { postMessage: vi.fn() };
    await bridge.onMessage(fakeEvent({ [EXSECAI_TAG]: true, id: 'req-9', method: 'files.read', params: { path: 'a.txt' } }, source));
    expect(send).toHaveBeenCalledWith({ id: 'req-9', method: 'files.read', params: { path: 'a.txt' } });
    const reply = source.postMessage.mock.calls[0][0];
    expect(reply[EXSECAI_TAG]).toBe(true);
    expect(reply.id).toBe('req-9');
    expect(reply.ok).toBe(true);
    expect(reply.result).toEqual({ content: 'data' });
  });

  it('reports a failed send as an error reply, not a throw', async () => {
    const send = vi.fn().mockRejectedValue(new Error('boom'));
    const bridge = createBridge({ send });
    const source = { postMessage: vi.fn() };
    await bridge.onMessage(fakeEvent({ [EXSECAI_TAG]: true, id: 'req-1', method: 'files.read', params: {} }, source));
    const reply = source.postMessage.mock.calls[0][0];
    expect(reply.ok).toBe(false);
    expect(String(reply.error)).toMatch(/boom/);
  });
});
