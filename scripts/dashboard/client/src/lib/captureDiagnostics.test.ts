// TEMPORARY Phase 0 diagnostic -- delete with captureDiagnostics.ts.
/**
 * The pure half of the Phase 0 capture readout: tick lateness, blob cadence,
 * queue peaks, the event ring, and the "previous page ended unexpectedly"
 * verdict that tells a discarded tab from a clean stop.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyRecord, applyTick, applyBlob, applyQueue, pushEvent, previousEnd,
  parseRecord, buildReport, startRecording, stopRecording,
  type DiagRecord,
} from './captureDiagnostics';

const T0 = Date.UTC(2026, 9, 20, 10, 0, 0);
const PUMP = 250;
const SLEEP = 30_000;

function ticks(rec: DiagRecord, times: number[]): DiagRecord {
  let prev = 0;
  for (const t of times) {
    rec = applyTick(rec, t, prev, PUMP, SLEEP);
    prev = t;
  }
  return rec;
}

describe('applyTick -- how late the pump ran', () => {
  it('ignores the first tick (no previous) and bins lateness = gap - 250 ms', () => {
    const rec = ticks(emptyRecord(T0), [
      T0, // first: no previous, not binned
      T0 + 250, // on time: late 0 -> under 1 s
      T0 + 250 + 1250, // late 1000 -> 1-5 s
      T0 + 1500 + 10_250, // late 10 000 -> 5-30 s
      T0 + 11_750 + 60_250, // late 60 000 -> over 30 s, and the sleep detector fires
    ]);
    expect(rec.ticks.count).toBe(5);
    expect(rec.ticks.hist).toEqual({ under1s: 1, s1to5: 1, s5to30: 1, over30s: 1 });
    expect(rec.ticks.maxLateMs).toBe(60_000);
    expect(rec.ticks.sleepFires).toBe(1);
  });

  it('fires the sleep count with the hook\'s own rule: gap strictly over 30 s', () => {
    const exactly = ticks(emptyRecord(T0), [T0, T0 + 30_000]);
    expect(exactly.ticks.sleepFires).toBe(0);
    const over = ticks(emptyRecord(T0), [T0, T0 + 30_001]);
    expect(over.ticks.sleepFires).toBe(1);
  });

  it('a tick EARLIER than the interval (a drain pass) counts as zero lateness', () => {
    const rec = ticks(emptyRecord(T0), [T0, T0 + 10]);
    expect(rec.ticks.hist.under1s).toBe(1);
    expect(rec.ticks.maxLateMs).toBe(0);
  });
});

describe('applyBlob -- MediaRecorder cadence per stream', () => {
  it('counts sizes, gaps, the max gap and gaps over 15 s', () => {
    let rec = emptyRecord(T0);
    rec = applyBlob(rec, 's1', T0, 40_000);
    rec = applyBlob(rec, 's1', T0 + 10_000, 41_000);
    rec = applyBlob(rec, 's1', T0 + 30_000, 39_000); // 20 s gap
    rec = applyBlob(rec, 's1', T0 + 40_000, 0); // an empty event still counts as a gap
    const b = rec.blobs.s1;
    expect(b.count).toBe(4);
    expect(b.empty).toBe(1);
    expect(b.totalBytes).toBe(120_000);
    expect(b.minBytes).toBe(39_000);
    expect(b.maxBytes).toBe(41_000);
    expect(b.firstAt).toBe(T0);
    expect(b.lastAt).toBe(T0 + 40_000);
    expect(b.maxGapMs).toBe(20_000);
    expect(b.gapsOver15s).toBe(1);
    expect(b.lastGapMs).toBe(10_000);
  });

  it('keeps two streams apart, so one lane never fakes the other\'s gap', () => {
    let rec = emptyRecord(T0);
    rec = applyBlob(rec, 'a', T0, 1);
    rec = applyBlob(rec, 'b', T0 + 9_000, 1);
    rec = applyBlob(rec, 'a', T0 + 10_000, 1);
    expect(rec.blobs.a.maxGapMs).toBe(10_000);
    expect(rec.blobs.b.maxGapMs).toBe(0);
  });
});

describe('applyQueue -- uploader state and the peak backlog', () => {
  it('remembers the max queued across passes', () => {
    let rec = emptyRecord(T0);
    const base = { droppedChunks: 0, restartOwed: false, stopped: null };
    rec = applyQueue(rec, 'mic', { ...base, queued: 5 }, T0);
    rec = applyQueue(rec, 'mic', { ...base, queued: 90 }, T0 + 1);
    rec = applyQueue(rec, 'mic', { ...base, queued: 3, droppedChunks: 2, restartOwed: true,
      stopped: { code: 'capture-ended' } }, T0 + 2);
    expect(rec.queues.mic).toMatchObject({
      queued: 3, maxQueued: 90, droppedChunks: 2, restartOwed: true, stopped: 'capture-ended',
    });
  });
});

describe('pushEvent -- a bounded ring', () => {
  it('keeps only the last N events', () => {
    let rec = emptyRecord(T0);
    for (let i = 0; i < 205; i++) rec = pushEvent(rec, { t: T0 + i, type: `e${i}` }, 200);
    expect(rec.events).toHaveLength(200);
    expect(rec.events[0].type).toBe('e5');
    expect(rec.events[199].type).toBe('e204');
  });
});

describe('previousEnd -- was the last page torn away mid-recording?', () => {
  it('a recording that was started and never stopped ended unexpectedly', () => {
    let rec = startRecording(emptyRecord(T0), T0, 'cap-1');
    rec = { ...rec, heartbeatAt: T0 + 37 * 60_000 };
    rec = pushEvent(rec, { t: T0 + 36 * 60_000, type: 'visibilitychange', detail: 'hidden' });
    const end = previousEnd(rec);
    expect(end).not.toBeNull();
    expect(end!.lastHeartbeatAt).toBe(T0 + 37 * 60_000);
    expect(end!.minutesAfterStart).toBe(37);
    expect(end!.lastEvent?.type).toBe('visibilitychange');
  });

  it('a clean stop, or no recording at all, is not unexpected', () => {
    const stopped = stopRecording(startRecording(emptyRecord(T0), T0, 'c'), T0 + 1000);
    expect(previousEnd(stopped)).toBeNull();
    expect(previousEnd(emptyRecord(T0))).toBeNull();
    expect(previousEnd(null)).toBeNull();
  });
});

describe('parseRecord -- trusts only its own shape', () => {
  it('round-trips a record and refuses anything else', () => {
    const rec = startRecording(emptyRecord(T0), T0, 'c');
    expect(parseRecord(JSON.stringify(rec))).toEqual(rec);
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord('not json')).toBeNull();
    expect(parseRecord('{"v":99}')).toBeNull();
  });
});

describe('buildReport -- plain ASCII text the owner pastes back', () => {
  it('names all four questions and the previous page verdict', () => {
    let rec = startRecording(emptyRecord(T0), T0, 'cap-1');
    rec = applyBlob(rec, 's1', T0 + 10_000, 40_000);
    rec = ticks(rec, [T0, T0 + 250, T0 + 60_500]);
    let prev = startRecording(emptyRecord(T0 - 3_600_000), T0 - 3_600_000, 'cap-0');
    prev = { ...prev, heartbeatAt: T0 - 3_600_000 + 12 * 60_000 };
    const text = buildReport({
      current: rec, previous: prev, storage: ['indexedDB open: ok'], now: T0 + 61_000, ua: 'test-ua',
    });
    expect(text).toContain('(a) blobs');
    expect(text).toContain('(b) pump ticks');
    expect(text).toContain('sleep detector fired 1');
    expect(text).toContain('previous page ended unexpectedly');
    expect(text).toContain('12.0 min after recording started');
    expect(text).toContain('(d) storage');
    expect(text).toContain('indexedDB open: ok');
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true);
  });

  it('says plainly when nothing has been measured yet', () => {
    const text = buildReport({ current: emptyRecord(T0), previous: null, storage: null, now: T0, ua: 'u' });
    expect(text).toContain('no recording started');
    expect(text).toContain('previous page: none');
    expect(text).toContain('not run');
  });
});
