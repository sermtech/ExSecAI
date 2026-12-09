import { describe, it, expect } from 'vitest';
import { threadStatusMeta } from './thread-status';

describe('threadStatusMeta', () => {
  it('names every status as a sentence-case word with a status tone (never colour alone)', () => {
    expect(threadStatusMeta('needs_review')).toMatchObject({ label: 'Needs review', tone: 'text-warn' });
    expect(threadStatusMeta('awaiting_approval')).toMatchObject({ label: 'Awaiting approval', tone: 'text-info', live: true });
    expect(threadStatusMeta('running')).toMatchObject({ label: 'Running', live: true });
    expect(threadStatusMeta('merged')).toMatchObject({ label: 'Merged', tone: 'text-ok', live: false });
    expect(threadStatusMeta('conflict')).toMatchObject({ label: 'Conflict', tone: 'text-err' });
    expect(threadStatusMeta('failed')).toMatchObject({ label: 'Failed', tone: 'text-err' });
    expect(threadStatusMeta(undefined)).toMatchObject({ label: 'Queued', live: true });
  });

  it('gives every status an icon', () => {
    for (const s of ['draft', 'queued', 'planning', 'awaiting_approval', 'running', 'needs_review', 'merged', 'done', 'failed', 'stopped', 'conflict']) {
      expect(threadStatusMeta(s).icon).toBeTruthy();
    }
  });
});
