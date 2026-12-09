// TEMPORARY Phase 0 diagnostic -- delete this file, its test, the panel and every
// line marked "TEMPORARY Phase 0 diagnostic" once Phase 0 is recorded in
// docs/decisions/2026-10.md (spec: docs/plans/2026-10-19-captures-60-minute-offline-spec.md).
/**
 * A READ-ONLY readout of how the CURRENT recorder behaves through a long outage.
 *
 * It answers the four Phase 0 questions on the owner's phone: (a) does
 * MediaRecorder keep emitting in the background, (b) how late do the pump timers
 * run, (c) does the tab survive, (d) can IndexedDB hold a 40 KB Blob here.
 *
 * INERT UNTIL ENABLED. The recorder calls into this module on every tick and
 * blob, but nothing is recorded, no listener is installed and nothing is
 * written until the panel (`/captures?diag=1`) calls `enableCaptureDiagnostics`.
 * Every entry point the recorder calls is wrapped so that it can never throw
 * into the recorder, never awaits, and never touches the network.
 */

export const DIAG_STORAGE_KEY = 'exsecai:capture-diag';
export const DIAG_PREVIOUS_KEY = 'exsecai:capture-diag:previous';
const HEARTBEAT_MS = 5_000;
const EVENT_RING = 200;
const BIG_GAP_MS = 15_000;

// --- the record (pure) ------------------------------------------------------

export interface TickStats {
  count: number;
  maxLateMs: number;
  hist: { under1s: number; s1to5: number; s5to30: number; over30s: number };
  sleepFires: number;
  lastTickAt: number | null;
}

export interface BlobStats {
  count: number;
  empty: number;
  totalBytes: number;
  minBytes: number | null;
  maxBytes: number | null;
  firstAt: number | null;
  lastAt: number | null;
  lastGapMs: number | null;
  maxGapMs: number;
  gapsOver15s: number;
}

export interface QueueStat {
  queued: number;
  maxQueued: number;
  droppedChunks: number;
  restartOwed: boolean;
  stopped: string | null;
  at: number;
}

export interface DiagEvent { t: number; type: string; detail?: string }

export interface DiagRecord {
  v: 1;
  pageLoadedAt: number;
  startedAt: number | null;
  stoppedAt: number | null;
  captureId: string | null;
  heartbeatAt: number;
  ticks: TickStats;
  blobs: Record<string, BlobStats>;
  queues: Record<string, QueueStat>;
  events: DiagEvent[];
}

export function emptyRecord(now: number): DiagRecord {
  return {
    v: 1,
    pageLoadedAt: now,
    startedAt: null,
    stoppedAt: null,
    captureId: null,
    heartbeatAt: now,
    ticks: {
      count: 0, maxLateMs: 0, hist: { under1s: 0, s1to5: 0, s5to30: 0, over30s: 0 },
      sleepFires: 0, lastTickAt: null,
    },
    blobs: {},
    queues: {},
    events: [],
  };
}

/** A new recording: fresh stats, the event ring kept (it spans the page). */
export function startRecording(rec: DiagRecord, now: number, captureId: string): DiagRecord {
  const fresh = emptyRecord(rec.pageLoadedAt);
  return { ...fresh, events: rec.events, startedAt: now, captureId, heartbeatAt: now };
}

export function stopRecording(rec: DiagRecord, now: number): DiagRecord {
  return { ...rec, stoppedAt: now, heartbeatAt: now };
}

/**
 * One pump tick. `prevTick` is the hook's own `lastTickRef` before it is
 * overwritten (0 = none), so the sleep count mirrors the hook's rule exactly.
 */
export function applyTick(
  rec: DiagRecord, now: number, prevTick: number, pumpMs: number, sleepGapMs: number,
): DiagRecord {
  const t = rec.ticks;
  const next: TickStats = { ...t, hist: { ...t.hist }, count: t.count + 1, lastTickAt: now };
  if (prevTick) {
    const gap = now - prevTick;
    const late = Math.max(0, gap - pumpMs);
    if (late < 1_000) next.hist.under1s++;
    else if (late < 5_000) next.hist.s1to5++;
    else if (late < 30_000) next.hist.s5to30++;
    else next.hist.over30s++;
    if (late > next.maxLateMs) next.maxLateMs = late;
    if (gap > sleepGapMs) next.sleepFires++;
  }
  return { ...rec, ticks: next };
}

export function applyBlob(rec: DiagRecord, key: string, now: number, size: number): DiagRecord {
  const b: BlobStats = rec.blobs[key] ?? {
    count: 0, empty: 0, totalBytes: 0, minBytes: null, maxBytes: null,
    firstAt: null, lastAt: null, lastGapMs: null, maxGapMs: 0, gapsOver15s: 0,
  };
  const next: BlobStats = { ...b, count: b.count + 1, lastAt: now, firstAt: b.firstAt ?? now };
  if (b.lastAt !== null) {
    const gap = now - b.lastAt;
    next.lastGapMs = gap;
    if (gap > next.maxGapMs) next.maxGapMs = gap;
    if (gap > BIG_GAP_MS) next.gapsOver15s++;
  }
  if (size === 0) {
    next.empty++;
  } else {
    next.totalBytes += size;
    next.minBytes = b.minBytes === null ? size : Math.min(b.minBytes, size);
    next.maxBytes = b.maxBytes === null ? size : Math.max(b.maxBytes, size);
  }
  return { ...rec, blobs: { ...rec.blobs, [key]: next } };
}

/** The subset of `UploaderStats` this reads -- structural, so no import cycle. */
export interface QueueInput {
  queued: number;
  droppedChunks: number;
  restartOwed: boolean;
  stopped: { code: string } | null;
}

export function applyQueue(rec: DiagRecord, lane: string, s: QueueInput, now: number): DiagRecord {
  const prev = rec.queues[lane];
  const q: QueueStat = {
    queued: s.queued,
    maxQueued: Math.max(prev?.maxQueued ?? 0, s.queued),
    droppedChunks: s.droppedChunks,
    restartOwed: s.restartOwed,
    stopped: s.stopped ? s.stopped.code : null,
    at: now,
  };
  return { ...rec, queues: { ...rec.queues, [lane]: q } };
}

export function pushEvent(rec: DiagRecord, ev: DiagEvent, max = EVENT_RING): DiagRecord {
  const events = [...rec.events, ev];
  return { ...rec, events: events.length > max ? events.slice(events.length - max) : events };
}

export interface PreviousEnd {
  startedAt: number;
  lastHeartbeatAt: number;
  minutesAfterStart: number;
  lastEvent: DiagEvent | null;
}

/** A recording that started and never stopped: the page was discarded or reloaded. */
export function previousEnd(rec: DiagRecord | null): PreviousEnd | null {
  if (!rec || rec.startedAt === null || rec.stoppedAt !== null) return null;
  return {
    startedAt: rec.startedAt,
    lastHeartbeatAt: rec.heartbeatAt,
    minutesAfterStart: (rec.heartbeatAt - rec.startedAt) / 60_000,
    lastEvent: rec.events.length ? rec.events[rec.events.length - 1] : null,
  };
}

export function parseRecord(raw: string | null): DiagRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<DiagRecord>;
    if (v && v.v === 1 && v.ticks && v.blobs && v.queues && Array.isArray(v.events)) {
      return v as DiagRecord;
    }
  } catch { /* not ours */ }
  return null;
}

// --- the report (pure) ------------------------------------------------------

function iso(t: number | null): string {
  return t === null ? '-' : new Date(t).toISOString();
}

function secs(ms: number | null): string {
  return ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`;
}

function section(rec: DiagRecord, now: number, title: string): string[] {
  const out: string[] = [`== ${title} ==`];
  if (rec.startedAt === null) {
    out.push('no recording started on this page (open ?diag=1 FIRST, then press Rec)');
  } else {
    const end = rec.stoppedAt ?? now;
    out.push(`recording: capture ${rec.captureId ?? '-'}, started ${iso(rec.startedAt)}, `
      + `${rec.stoppedAt === null ? 'not stopped' : `stopped ${iso(rec.stoppedAt)}`}, `
      + `${((end - rec.startedAt) / 60_000).toFixed(1)} min`);
  }
  out.push(`last heartbeat: ${iso(rec.heartbeatAt)}`);

  const keys = Object.keys(rec.blobs);
  if (keys.length === 0) out.push('(a) blobs: none');
  keys.forEach((k, i) => {
    const b = rec.blobs[k];
    out.push(`(a) blobs [stream ${i + 1}]: count ${b.count} (empty ${b.empty}), `
      + `bytes total ${b.totalBytes} min ${b.minBytes ?? '-'} max ${b.maxBytes ?? '-'}`);
    out.push(`    first ${iso(b.firstAt)} last ${iso(b.lastAt)}; gap last ${secs(b.lastGapMs)} `
      + `max ${secs(b.maxGapMs)}; gaps >15s: ${b.gapsOver15s}`);
  });

  const t = rec.ticks;
  out.push(`(b) pump ticks: ${t.count}, last ${iso(t.lastTickAt)}, max late ${secs(t.maxLateMs)}; `
    + `late <1s ${t.hist.under1s}, 1-5s ${t.hist.s1to5}, 5-30s ${t.hist.s5to30}, `
    + `>30s ${t.hist.over30s}; sleep detector fired ${t.sleepFires}`);

  for (const [lane, q] of Object.entries(rec.queues)) {
    out.push(`queue [${lane}]: queued ${q.queued} (max ${q.maxQueued}), dropped ${q.droppedChunks}, `
      + `restartOwed ${q.restartOwed}, stopped ${q.stopped ?? '-'} (at ${iso(q.at)})`);
  }

  out.push(`events (last ${rec.events.length}):`);
  for (const e of rec.events) out.push(`  ${iso(e.t)} ${e.type}${e.detail ? ` ${e.detail}` : ''}`);
  return out;
}

export function buildReport(opts: {
  current: DiagRecord; previous: DiagRecord | null; storage: string[] | null; now: number; ua: string;
}): string {
  const { current, previous, storage, now, ua } = opts;
  const lines: string[] = [
    'ExSecAI capture diagnostics (Phase 0)',
    `generated ${iso(now)}`,
    `ua ${ua}`,
  ];
  const end = previousEnd(previous);
  if (end) {
    lines.push(`(c) previous page ended unexpectedly; last heartbeat at ${iso(end.lastHeartbeatAt)}, `
      + `${end.minutesAfterStart.toFixed(1)} min after recording started`
      + (end.lastEvent ? `; last event ${end.lastEvent.type}${end.lastEvent.detail ? ` ${end.lastEvent.detail}` : ''} `
        + `at ${iso(end.lastEvent.t)}` : '; no events logged'));
  } else {
    lines.push('(c) previous page: none ended unexpectedly');
  }
  lines.push('(d) storage test:');
  if (storage) for (const s of storage) lines.push(`  ${s}`);
  else lines.push('  not run');
  lines.push(...section(current, now, 'this page'));
  if (previous && end) lines.push(...section(previous, end.lastHeartbeatAt, 'previous page (ended unexpectedly)'));
  // ASCII only: the owner pastes this back, and a phone may substitute characters.
  return lines.join('\n').replace(/[^\t\n\x20-\x7e]/g, '?');
}

// --- the store (impure, inert until enabled) ---------------------------------

let enabled = false;
let rec: DiagRecord = emptyRecord(Date.now());
let previous: DiagRecord | null = null;
let storage: string[] | null = null;
let lastPersist = 0;
const streamKeys = new WeakMap<object, string>();
let streamCounter = 0;

function persist(now: number, force = false): void {
  if (!force && now - lastPersist < HEARTBEAT_MS) return;
  lastPersist = now;
  rec = { ...rec, heartbeatAt: now };
  try { localStorage.setItem(DIAG_STORAGE_KEY, JSON.stringify(rec)); } catch { /* quota or private mode */ }
}

/** Never let a diagnostic failure reach the recorder. */
function guard(fn: () => void): void {
  if (!enabled) return;
  try { fn(); } catch { /* diagnostics must never affect recording */ }
}

function log(type: string, detail?: string, force = false): void {
  guard(() => {
    const now = Date.now();
    rec = pushEvent(rec, { t: now, type, detail });
    persist(now, force);
  });
}

/** Called by the panel. Idempotent per page load. */
export function enableCaptureDiagnostics(): void {
  if (enabled) return;
  try {
    const stored = parseRecord(localStorage.getItem(DIAG_STORAGE_KEY));
    if (previousEnd(stored)) {
      previous = stored;
      localStorage.setItem(DIAG_PREVIOUS_KEY, JSON.stringify(stored));
    } else {
      previous = parseRecord(localStorage.getItem(DIAG_PREVIOUS_KEY));
    }
  } catch { previous = null; }
  enabled = true;
  rec = emptyRecord(Date.now());
  log('diag-enabled', undefined, true);
  document.addEventListener('visibilitychange', () => log('visibilitychange', document.visibilityState,
    document.visibilityState === 'hidden'));
  window.addEventListener('pagehide', (e) => log('pagehide', `persisted=${e.persisted}`, true));
  window.addEventListener('pageshow', (e) => log('pageshow', `persisted=${e.persisted}`, true));
  window.addEventListener('online', () => log('online', undefined, true));
  window.addEventListener('offline', () => log('offline', undefined, true));
  document.addEventListener('freeze', () => log('freeze', undefined, true));
  document.addEventListener('resume', () => log('resume', undefined, true));
}

export function isCaptureDiagnosticsEnabled(): boolean { return enabled; }

export function diagSessionStart(captureId: string): void {
  guard(() => {
    const now = Date.now();
    rec = pushEvent(startRecording(rec, now, captureId), { t: now, type: 'recording-start', detail: captureId });
    persist(now, true);
  });
}

export function diagSessionStop(): void {
  guard(() => {
    const now = Date.now();
    rec = pushEvent(stopRecording(rec, now), { t: now, type: 'recording-stop' });
    persist(now, true);
  });
}

export function diagTick(now: number, prevTick: number, pumpMs: number, sleepGapMs: number): void {
  guard(() => {
    rec = applyTick(rec, now, prevTick, pumpMs, sleepGapMs);
    persist(now);
  });
}

/** `stream` identifies the lane's recorder input; restarts on it share one key. */
export function diagBlob(stream: object, size: number): void {
  guard(() => {
    let key = streamKeys.get(stream);
    if (!key) {
      key = `s${++streamCounter}`;
      streamKeys.set(stream, key);
    }
    const now = Date.now();
    rec = applyBlob(rec, key, now, size);
    persist(now);
  });
}

/** Takes the uploader itself, so a disabled readout does not even read its stats. */
export function diagQueue(lane: string, uploader: { stats(): QueueInput }): void {
  guard(() => { rec = applyQueue(rec, lane, uploader.stats(), Date.now()); });
}

export function captureDiagnosticsReport(now: number): string {
  return buildReport({
    current: rec, previous, storage, now,
    ua: typeof navigator !== 'undefined' ? navigator.userAgent : '-',
  });
}

export function hasUnexpectedPrevious(): PreviousEnd | null { return previousEnd(previous); }

export function clearCaptureDiagnostics(): void {
  previous = null;
  storage = null;
  rec = emptyRecord(Date.now());
  try {
    localStorage.removeItem(DIAG_STORAGE_KEY);
    localStorage.removeItem(DIAG_PREVIOUS_KEY);
  } catch { /* nothing to clear */ }
}

// --- (d) the storage test ---------------------------------------------------

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function errText(err: unknown): string {
  if (err instanceof Error || (err && typeof err === 'object' && 'name' in err)) {
    const e = err as { name?: string; message?: string };
    return `FAILED ${e.name ?? 'Error'}: ${e.message ?? ''}`;
  }
  return `FAILED ${String(err)}`;
}

/**
 * Put a 40 KB Blob (and the same bytes as an ArrayBuffer) into a THROWAWAY
 * database, read each back, compare, delete the database. Every step reports its own outcome, so a failure names the step.
 */
export async function runCaptureStorageTest(): Promise<string[]> {
  const out: string[] = [];
  const DB = 'exsecai-diag';
  const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  try { out.push(`storage.persisted(): ${sm?.persisted ? await sm.persisted() : 'unsupported'}`); }
  catch (e) { out.push(`storage.persisted(): ${errText(e)}`); }
  try { out.push(`storage.persist(): ${sm?.persist ? await sm.persist() : 'unsupported'}`); }
  catch (e) { out.push(`storage.persist(): ${errText(e)}`); }
  try {
    const est = sm?.estimate ? await sm.estimate() : null;
    out.push(`storage.estimate(): ${est ? `usage ${est.usage} quota ${est.quota}` : 'unsupported'}`);
  } catch (e) { out.push(`storage.estimate(): ${errText(e)}`); }

  if (typeof indexedDB === 'undefined') {
    out.push('indexedDB: unsupported');
    storage = out;
    return out;
  }
  const bytes = new Uint8Array(40 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
  const blob = new Blob([bytes], { type: 'audio/webm' });
  const sample = (b: Uint8Array) => b.length === bytes.length
    && [0, 1, 1000, 20_000, bytes.length - 1].every((i) => b[i] === bytes[i]);
  let db: IDBDatabase | null = null;
  try {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('b'); };
    db = await req(open);
    out.push('indexedDB open: ok');
    const store = (mode: IDBTransactionMode) => db!.transaction('b', mode).objectStore('b');
    try {
      await req(store('readwrite').put(blob, 'blob'));
      out.push(`put 40 KB Blob (${blob.size} bytes): ok`);
      const got = await req(store('readonly').get('blob')) as Blob | undefined;
      out.push(got
        ? `get Blob: ${got.size} bytes, type ${got.type || '-'}, bytes match: ${sample(new Uint8Array(await got.arrayBuffer()))}`
        : 'get Blob: FAILED nothing came back');
    } catch (e) {
      out.push(`put/get Blob: ${errText(e)}`);
    }
    // The same bytes as an ArrayBuffer: if the Blob step fails, this says
    // whether a journal could still store the audio by converting it first.
    try {
      await req(store('readwrite').put(bytes.buffer, 'buf'));
      const got = await req(store('readonly').get('buf')) as ArrayBuffer | undefined;
      out.push(got
        ? `put/get ArrayBuffer: ${got.byteLength} bytes, bytes match: ${sample(new Uint8Array(got))}`
        : 'get ArrayBuffer: FAILED nothing came back');
    } catch (e) {
      out.push(`put/get ArrayBuffer: ${errText(e)}`);
    }
  } catch (e) {
    out.push(`indexedDB open: ${errText(e)}`);
  } finally {
    db?.close();
    try {
      await req(indexedDB.deleteDatabase(DB));
      out.push('deleteDatabase: ok');
    } catch (e) { out.push(`deleteDatabase: ${errText(e)}`); }
  }
  storage = out;
  return out;
}
