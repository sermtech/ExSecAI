import { describe, it, expect } from 'vitest';

import { decideFollow, STALE_RUN_MS, type FollowInput } from './run-follow';
import type { AutomationRunSnapshot } from './types';

const NOW = Date.parse('2026-09-29T12:00:00Z');

const snap = (over: Partial<AutomationRunSnapshot> = {}): AutomationRunSnapshot => ({
  name: 'demo', runId: 'r1', source: 'preview', status: 'running',
  startedAt: '2026-09-29T11:59:00Z', updatedAt: '2026-09-29T11:59:50Z', nodes: {}, edges: {}, ...over,
});

const input = (over: Partial<FollowInput> = {}): FollowInput => ({
  snapshot: snap(), followed: null, dismissed: null, chosen: null, now: NOW, ...over,
});

describe('decideFollow', () => {
  it('follows a running PREVIEW automatically -- the owner started it', () => {
    expect(decideFollow(input())).toBe('following');
  });

  it('only OFFERS a running LIVE run -- the scheduler started it, not him', () => {
    expect(decideFollow(input({ snapshot: snap({ source: 'live' }) }))).toBe('prompt');
  });

  it('follows a live run once he said yes', () => {
    expect(decideFollow(input({ snapshot: snap({ source: 'live' }), followed: 'r1' }))).toBe('following');
  });

  it('keeps following a followed run after it ends, until the page has switched to the recorded run', () => {
    expect(decideFollow(input({ snapshot: snap({ status: 'complete' }), followed: 'r1' }))).toBe('following');
    expect(decideFollow(input({ snapshot: snap({ status: 'complete' }), followed: 'r1', chosen: 'r1' }))).toBe('none');
  });

  it('never follows or offers a run that is not running, or an idle automation', () => {
    expect(decideFollow(input({ snapshot: snap({ status: 'complete' }) }))).toBe('none');
    expect(decideFollow(input({ snapshot: snap({ source: 'live', status: 'failed' }) }))).toBe('none');
    expect(decideFollow(input({ snapshot: snap({ runId: null, source: null, status: null }) }))).toBe('none');
    expect(decideFollow(input({ snapshot: undefined }))).toBe('none');
  });

  it('a dismissed run is never followed or offered again', () => {
    expect(decideFollow(input({ dismissed: 'r1' }))).toBe('none');
    expect(decideFollow(input({ snapshot: snap({ source: 'live' }), dismissed: 'r1' }))).toBe('none');
    expect(decideFollow(input({ dismissed: 'r1', followed: 'r1' }))).toBe('none');
  });

  it('choosing a run in the toolbar wins over following', () => {
    expect(decideFollow(input({ chosen: 'r1' }))).toBe('none');
  });

  it('a "running" record nobody has touched for 15 minutes is a dead run, not a live one', () => {
    const old = new Date(NOW - STALE_RUN_MS - 1000).toISOString();
    expect(decideFollow(input({ snapshot: snap({ updatedAt: old }) }))).toBe('none');
    expect(decideFollow(input({ snapshot: snap({ source: 'live', updatedAt: old }) }))).toBe('none');
    const fresh = new Date(NOW - STALE_RUN_MS + 1000).toISOString();
    expect(decideFollow(input({ snapshot: snap({ updatedAt: fresh }) }))).toBe('following');
  });

  it('a running snapshot with no readable stamp is not trusted', () => {
    expect(decideFollow(input({ snapshot: snap({ updatedAt: null, startedAt: null }) }))).toBe('none');
  });
});
