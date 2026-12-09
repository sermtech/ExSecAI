import { describe, it, expect } from 'vitest';
import { ACTION_META, ACTION_ORDER, describeJob, downloadJobView, removalNotice, summarizeJobs } from './youtube-ui';

describe('ACTION_META', () => {
  it('covers all four actions in a stable order', () => {
    expect(ACTION_ORDER).toEqual(['transcript', 'summarize', 'watch', 'kb']);
    for (const a of ACTION_ORDER) {
      expect(ACTION_META[a].label).toBeTruthy();
    }
  });
});

describe('describeJob', () => {
  it('is idle when there is no job', () => {
    expect(describeJob(undefined)).toEqual({ label: 'Ready', tone: 'idle' });
  });

  it('reports running', () => {
    const d = describeJob({ status: 'running', result: null, error: null });
    expect(d.tone).toBe('running');
  });

  it('reports failure with the error detail', () => {
    const d = describeJob({ status: 'failed', result: null, error: 'yti exploded' });
    expect(d.tone).toBe('error');
    expect(d.detail).toBe('yti exploded');
  });

  it('reports done with the result path', () => {
    const d = describeJob({ status: 'done', result: { resultPath: 'C:/x/out.txt', servedUrl: null }, error: null });
    expect(d.tone).toBe('done');
    expect(d.detail).toBe('C:/x/out.txt');
  });

  it('surfaces a served watch URL when present', () => {
    const d = describeJob({ status: 'done', result: { resultPath: 'C:/x/v.json', servedUrl: 'http://localhost:8767/v.html' }, error: null });
    expect(d.tone).toBe('done');
    expect(d.servedUrl).toBe('http://localhost:8767/v.html');
  });
});

describe('downloadJobView', () => {
  it('is idle with no job', () => {
    expect(downloadJobView(undefined)).toMatchObject({ tone: 'idle', label: 'Download' });
  });

  it('shows downloading while running', () => {
    expect(downloadJobView({ status: 'running', result: null, error: null }).tone).toBe('running');
  });

  it('exposes the saved link, kept relative so it resolves against any origin', () => {
    const v = downloadJobView({ status: 'done', error: null, result: { resultPath: null, servedUrl: null, downloadUrl: '/dl/x.mp4', servedName: 'x.mp4' } });
    expect(v.tone).toBe('done');
    expect(v.downloadUrl).toBe('/dl/x.mp4');
    expect(v.label).toBe('Downloaded');
  });

  // Every resolution now downloads to disk, so there is no "temporary CDN link"
  // state left to flag - the view model must not carry one.
  it('has no ephemeral concept: a finished download is always Downloaded', () => {
    const v = downloadJobView({ status: 'done', error: null, result: { resultPath: null, servedUrl: null, downloadUrl: '/dl/360p.mp4' } });
    expect(v.label).toBe('Downloaded');
    expect(Object.keys(v)).not.toContain('ephemeral');
  });

  it('reports failure', () => {
    expect(downloadJobView({ status: 'failed', result: null, error: 'boom' }).tone).toBe('error');
  });
});

describe('removalNotice', () => {
  it('says nothing while the owned lookup is still in flight', () => {
    expect(removalNotice(undefined, 'PL1')).toBeNull();
  });

  it('says nothing when the playlist is owned, because Remove works', () => {
    expect(removalNotice({ ids: ['PL1'] }, 'PL1')).toBeNull();
  });

  it('says nothing when another playlist is owned and nothing went wrong', () => {
    expect(removalNotice({ ids: ['PL2'] }, 'PL1')).toBeNull();
  });

  it('explains itself when the owned lookup came back with an error', () => {
    const n = removalNotice({ ids: [], error: '<HttpError 403 ... Insufficient Permission>' }, 'PL1');
    expect(n).not.toBeNull();
    expect(n!.message).toMatch(/removal unavailable/i);
    expect(n!.reason).toBe('<HttpError 403 ... Insufficient Permission>');
  });

  it('stays silent on an error if the playlist is owned anyway', () => {
    expect(removalNotice({ ids: ['PL1'], error: 'stale' }, 'PL1')).toBeNull();
  });
});

describe('summarizeJobs', () => {
  it('counts states and parses action/videoId from the key', () => {
    const s = summarizeJobs({
      'dQw4w9WgXcQ:transcript': { status: 'running', createdAt: 100 },
      'dQw4w9WgXcQ:download': { status: 'done', createdAt: 200, result: { resultPath: null, servedUrl: null, downloadUrl: 'x' } },
      'abc:kb': { status: 'failed', createdAt: 50, error: 'boom' },
    });
    expect(s.running).toBe(1);
    expect(s.done).toBe(1);
    expect(s.failed).toBe(1);
    // newest first by createdAt
    expect(s.entries[0].key).toBe('dQw4w9WgXcQ:download');
    const t = s.entries.find((e) => e.action === 'transcript')!;
    expect(t.videoId).toBe('dQw4w9WgXcQ');
    expect(t.action).toBe('transcript');
  });

  it('is empty for no jobs', () => {
    const s = summarizeJobs({});
    expect(s.running).toBe(0);
    expect(s.entries).toEqual([]);
  });
});
