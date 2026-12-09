/**
 * RED phase: the Captures page's pure logic.
 *
 * Everything here decides what a user is TOLD, and each rule exists because the
 * obvious version says something false: a group card that reports one device's
 * elapsed time, an "expires in 7 days" on audio that is being kept forever, or a
 * "2h behind" on a capture that is 40 seconds behind because the tick has not
 * run yet.
 */
import { describe, it, expect } from 'vitest';
import {
  groupCaptures, formatDuration, formatTimecode, describeLag, audioStatus, captureLabel,
  describeGaps, resolveDeviceName,
} from './capture-view';
import type { CaptureSummary } from './types/capture';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

function row(over: Partial<CaptureSummary> = {}): CaptureSummary {
  return {
    id: 'capture-2026-07-30_09-00-00-aaaaaa',
    deviceId: 'dev-1',
    deviceName: 'Desk PC',
    groupId: null,
    sources: 'mic',
    status: 'ended',
    endReason: 'user',
    keep: false,
    title: null,
    engine: null,
    language: null,
    startedAt: new Date(T0).toISOString(),
    startedAtMs: T0,
    endedAtMs: T0 + 600_000,
    live: false,
    lanes: ['mic'],
    recordingLanes: 0,
    interrupted: false,
    durationMs: 600_000,
    transcribedThroughMs: 600_000,
    lagMs: 0,
    failedWindows: 0,
    organizedThroughMs: 0,
    organizedAt: null,
    organizeCeilingMs: 600_000,
    hasNotes: false,
    audioExpired: false,
    ...over,
  };
}

describe('formatDuration', () => {
  it('reads as a person would say it', () => {
    expect(formatDuration(18_000)).toBe('18s');
    expect(formatDuration(42 * 60_000)).toBe('42m');
    expect(formatDuration(64 * 60_000)).toBe('1h 04m');
    expect(formatDuration(0)).toBe('0s');
  });

  it('never renders a negative span', () => {
    // Clock skew between the browser and the server is ordinary; "-3s elapsed"
    // is not.
    expect(formatDuration(-5000)).toBe('0s');
  });
});

describe('describeLag', () => {
  it('says nothing while transcription is within one tick', () => {
    // The tick runs every few minutes by design, so a small lag is the system
    // working. Reporting it would make "behind" the permanent normal state and
    // the word would stop meaning anything.
    expect(describeLag(row({ lagMs: 90_000 }))).toBeNull();
  });

  it('names the gap once it is real', () => {
    expect(describeLag(row({ lagMs: 2 * 3600_000 + 10 * 60_000 }))).toBe('2h 10m behind');
  });
});

describe('audioStatus', () => {
  it('reports kept audio as kept, not as expiring', () => {
    expect(audioStatus(row({ keep: true }), 7, T0 + DAY)).toEqual({ kind: 'kept' });
  });

  it('counts the days left from when the capture ended', () => {
    expect(audioStatus(row(), 7, T0 + 600_000 + 2 * DAY)).toEqual({ kind: 'expires', days: 5 });
  });

  it('never counts below zero while the sweep has not run yet', () => {
    // Retention runs hourly, so audio can be past its window and still present.
    expect(audioStatus(row(), 7, T0 + 600_000 + 9 * DAY)).toEqual({ kind: 'expires', days: 0 });
  });

  it('reports expired audio as expired', () => {
    expect(audioStatus(row({ audioExpired: true }), 7, T0)).toEqual({ kind: 'expired' });
  });

  it('says nothing about expiry while it is still recording', () => {
    expect(audioStatus(row({ live: true, endedAtMs: null }), 7, T0)).toEqual({ kind: 'recording' });
  });
});

describe('captureLabel', () => {
  it('prefers the title the organizer suggested or the user typed', () => {
    expect(captureLabel(row({ title: 'Zoom review' }))).toBe('Zoom review');
  });

  it('falls back to the device, so a row is never blank', () => {
    expect(captureLabel(row({ title: null, deviceName: 'Phone' }))).toBe('Phone');
  });
});

describe('resolveDeviceName', () => {
  it('shows the current name, not the one the capture was recorded under', () => {
    expect(resolveDeviceName(row({ deviceId: 'dev-1', deviceName: 'Desk PC' }),
      [{ deviceId: 'dev-1', name: 'Studio' }])).toBe('Studio');
  });

  it('falls back to the recorded name when the device is gone from the registry', () => {
    expect(resolveDeviceName(row({ deviceName: 'Old Laptop' }), [])).toBe('Old Laptop');
    expect(resolveDeviceName(row({ deviceName: 'Old Laptop' }), undefined)).toBe('Old Laptop');
  });
});

describe('groupCaptures', () => {
  it('leaves solo captures alone', () => {
    const a = row({ id: 'a', startedAtMs: T0 });
    const b = row({ id: 'b', startedAtMs: T0 + 1000 });
    const groups = groupCaptures([b, a]);
    expect(groups.map(g => g.captures.map(c => c.id))).toEqual([['b'], ['a']]);
    expect(groups[0].groupId).toBeNull();
  });

  it('collapses captures sharing a groupId into one card', () => {
    const desk = row({ id: 'desk', groupId: 'g1', deviceName: 'Desk PC', startedAtMs: T0 });
    const phone = row({ id: 'phone', groupId: 'g1', deviceName: 'Phone', startedAtMs: T0 + 5000 });
    const solo = row({ id: 'solo', startedAtMs: T0 + 1000 });

    const groups = groupCaptures([phone, solo, desk]);
    expect(groups.length).toBe(2);
    expect(groups[0].groupId).toBe('g1');
    expect(groups[0].deviceNames).toEqual(['Desk PC', 'Phone']);
    expect(groups[0].captures.map(c => c.id)).toEqual(['desk', 'phone']);
  });

  it('orders a group by its EARLIEST member but places it by its latest', () => {
    // The card reads as one event, so its members run in the order they were
    // recorded; the card itself sits where the event most recently was.
    const old = row({ id: 'old', startedAtMs: T0 });
    const groupEarly = row({ id: 'g-early', groupId: 'g1', startedAtMs: T0 - 10_000 });
    const groupLate = row({ id: 'g-late', groupId: 'g1', startedAtMs: T0 + 10_000 });

    const groups = groupCaptures([old, groupEarly, groupLate]);
    expect(groups[0].groupId).toBe('g1');
    expect(groups[0].captures.map(c => c.id)).toEqual(['g-early', 'g-late']);
    expect(groups[1].captures.map(c => c.id)).toEqual(['old']);
  });

  it('a group is live when any member is, and spans the whole event', () => {
    const a = row({ id: 'a', groupId: 'g1', live: false, durationMs: 600_000, lagMs: 0 });
    const b = row({ id: 'b', groupId: 'g1', live: true, durationMs: 900_000, lagMs: 300_000 });
    const [group] = groupCaptures([a, b]);
    expect(group.live).toBe(true);
    expect(group.durationMs).toBe(900_000);
    expect(group.lagMs).toBe(300_000);
  });
});

describe('formatTimecode', () => {
  it('is a position in the recording, not a duration', () => {
    expect(formatTimecode(0)).toBe('0:00');
    expect(formatTimecode(125_000)).toBe('2:05');
    expect(formatTimecode(3_725_000)).toBe('1:02:05');
  });
});

describe('describeGaps', () => {
  it('says nothing when every lane ran to the end', () => {
    expect(describeGaps([
      { trackId: 'mic-1', lane: 'mic', status: 'stopped', endedAtMs: 600_000 },
    ])).toEqual([]);
  });

  it('names the lane and where its audio stops', () => {
    // The gap is the point of a terminal track: a resumed device opens a NEW
    // track precisely so this stays visible instead of being papered over.
    expect(describeGaps([
      { trackId: 'mic-1', lane: 'mic', status: 'interrupted', endedAtMs: 125_000 },
      { trackId: 'mic-2', lane: 'mic', status: 'stopped', endedAtMs: 600_000 },
    ])).toEqual(['The mic lane was interrupted at 2:05 -- audio is missing from there.']);
  });

  it('reports a track that died before its first chunk without a false timecode', () => {
    expect(describeGaps([
      { trackId: 'system-1', lane: 'system', status: 'interrupted', endedAtMs: 0 },
    ])).toEqual(['The system lane was interrupted before it recorded anything.']);
  });
});
