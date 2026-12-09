/**
 * The mic-liveness signal the SSE provider consults before pausing on a hidden
 * tab. See micLiveness.ts for the incident that produced it; the properties
 * pinned here are the ones the provider's correctness rests on.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { acquireMicLiveness, isMicLive, subscribeMicLiveness } from './micLiveness';

// Module-scoped state survives between tests; every test releases what it took.
const releases: Array<() => void> = [];
const take = () => { const r = acquireMicLiveness(); releases.push(r); return r; };
afterEach(() => { while (releases.length) releases.pop()!(); });

describe('micLiveness', () => {
  it('reports live while held and quiet once released', () => {
    expect(isMicLive()).toBe(false);
    const release = take();
    expect(isMicLive()).toBe(true);
    release();
    expect(isMicLive()).toBe(false);
  });

  it('stays live until the LAST holder releases -- two mics can overlap', () => {
    const a = take();
    const b = take();
    a();
    expect(isMicLive()).toBe(true);   // the composer mic closing must not read as "room quiet"
    b();
    expect(isMicLive()).toBe(false);
  });

  it('release is idempotent -- destroySession runs on every teardown path', () => {
    const a = take();
    const b = take();
    a();
    a();                              // double release of the same token
    expect(isMicLive()).toBe(true);   // must not have consumed b's hold
    b();
    expect(isMicLive()).toBe(false);
  });

  it('notifies on the EDGES only, with the new value', () => {
    const seen: boolean[] = [];
    const unsub = subscribeMicLiveness((live) => seen.push(live));
    const a = take();
    const b = take();                 // 1 -> 2 holders: no edge, no event
    b();                              // 2 -> 1: no edge
    a();                              // 1 -> 0: edge
    unsub();
    take();                           // after unsubscribe: silent
    expect(seen).toEqual([true, false]);
  });

  void vi;
});
