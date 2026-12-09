/**
 * capture-view.ts -- what the Captures page SAYS, with no React in it.
 *
 * Kept pure and separate because every function here is a claim made to a user
 * about their recordings, and the obvious version of each one says something
 * false: "expires in 7 days" over audio marked keep, a group card reporting one
 * device's elapsed time, "2h behind" on a capture that is 40 seconds behind
 * because the tick has not run, a gap warning with a timecode for a track that
 * never recorded a byte.
 */
import type { CaptureSummary, CaptureLane, CaptureTrack } from './types/capture';

const MINUTE = 60_000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Lag below this is the system working, not a problem.
 *
 * Transcription runs on a tick (default every 5 minutes) over 60-second
 * windows, so a live capture is ALWAYS somewhat behind. Reporting that would
 * make "behind" the permanent normal state, and the word would stop carrying
 * information at the point a user needed it to.
 */
const LAG_FLOOR_MS = 3 * MINUTE;

/** A span, as a person would say it: "18s", "42m", "1h 04m". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

/** A POSITION in the recording, as a player shows it: "2:05", "1:02:05". */
export function formatTimecode(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** How far transcription is behind, or null while that is not worth saying. */
export function describeLag(row: { lagMs: number }): string | null {
  if (row.lagMs < LAG_FLOOR_MS) return null;
  return `${formatDuration(row.lagMs)} behind`;
}

/**
 * How long this capture has been going.
 *
 * A LIVE one is recomputed from its start against the caller's clock rather than
 * read off `durationMs`, so it ticks between snapshots instead of jumping every
 * time one lands. An ended one is the span the server measured from the AUDIO,
 * which is not the same as the wall clock for a capture whose device died before
 * the record was finalized.
 */
export function elapsedMs(
  row: Pick<CaptureSummary, 'live' | 'startedAtMs' | 'durationMs'>,
  nowMs: number,
): number {
  return row.live ? nowMs - row.startedAtMs : row.durationMs;
}

export type AudioStatus =
  | { kind: 'recording' }
  | { kind: 'kept' }
  | { kind: 'expired' }
  | { kind: 'expires'; days: number };

/**
 * What to say about this capture's audio.
 *
 * The day count is measured from when the capture ENDED, which is an
 * approximation: the sweep measures each segment's own age from its file mtime,
 * and the client has no mtimes. For a capture whose last segment closed when it
 * ended -- every capture that was stopped normally -- they are the same day.
 *
 * It can read 0 while the audio is still there, because retention runs hourly.
 * That is the honest direction to be wrong in: the alternative is saying
 * "expires in 1 day" about audio that is already gone.
 */
export function audioStatus(
  row: Pick<CaptureSummary, 'live' | 'keep' | 'audioExpired' | 'endedAtMs'>,
  retentionDays: number,
  nowMs: number,
): AudioStatus {
  if (row.audioExpired) return { kind: 'expired' };
  if (row.keep) return { kind: 'kept' };
  if (row.live || row.endedAtMs == null) return { kind: 'recording' };
  const left = (row.endedAtMs + retentionDays * DAY) - nowMs;
  return { kind: 'expires', days: Math.max(0, Math.ceil(left / DAY)) };
}

/** That status, in the words the page uses. */
export function describeAudio(status: AudioStatus): string {
  switch (status.kind) {
    case 'recording': return 'recording';
    case 'kept': return 'audio kept';
    case 'expired': return 'audio expired';
    // "expires in 0d" is a countdown that has run out and still says days; the
    // sweep runs hourly, so today is exactly what is left to say.
    case 'expires': return status.days === 0
      ? 'audio expires today'
      : `audio expires in ${status.days}d`;
  }
}

/** A row is never blank: the title if there is one, otherwise the device. */
export function captureLabel(row: Pick<CaptureSummary, 'title' | 'deviceName'>): string {
  return row.title?.trim() || row.deviceName;
}

/**
 * The device's CURRENT name.
 *
 * A capture stores the name it was recorded under and renaming a device does not
 * rewrite it -- the record says what was true at the time, which is the right
 * thing for a record to do. So the display name is resolved through the registry
 * by id, and falls back to the recorded one for a device that has since been
 * removed from the registry.
 */
export function resolveDeviceName(
  row: Pick<CaptureSummary, 'deviceId' | 'deviceName'>,
  devices: { deviceId: string; name: string }[] | undefined,
): string {
  return devices?.find(d => d.deviceId === row.deviceId)?.name ?? row.deviceName;
}

/**
 * One card on the page. A solo capture is a group of one, so the list has a
 * single shape rather than two branches that drift apart.
 */
export interface CaptureGroup {
  /** The key a card renders under. A solo capture uses its own id. */
  key: string;
  groupId: string | null;
  captures: CaptureSummary[];
  deviceNames: string[];
  lanes: CaptureLane[];
  live: boolean;
  /** The whole event: its longest member, not the first one. */
  durationMs: number;
  lagMs: number;
  startedAtMs: number;
  hasNotes: boolean;
  interrupted: boolean;
}

/**
 * Collapse captures the user declared to be one event into one card.
 *
 * Members run OLDEST first (the card reads as one event, in the order it
 * happened) while the cards themselves are newest first, ordered by the event's
 * most recent member -- so a group that is still being added to rises.
 */
export function groupCaptures(rows: CaptureSummary[]): CaptureGroup[] {
  const byKey = new Map<string, CaptureSummary[]>();
  for (const row of rows) {
    const key = row.groupId ?? `solo:${row.id}`;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(row);
    else byKey.set(key, [row]);
  }

  const groups: CaptureGroup[] = [];
  for (const [key, members] of byKey) {
    const captures = [...members].sort((a, b) => a.startedAtMs - b.startedAtMs);
    const lanes: CaptureLane[] = [];
    for (const c of captures) for (const l of c.lanes) if (!lanes.includes(l)) lanes.push(l);
    groups.push({
      key,
      groupId: captures[0].groupId,
      captures,
      deviceNames: [...new Set(captures.map(c => c.deviceName))],
      lanes,
      live: captures.some(c => c.live),
      durationMs: Math.max(...captures.map(c => c.durationMs)),
      lagMs: Math.max(...captures.map(c => c.lagMs)),
      startedAtMs: captures[0].startedAtMs,
      hasNotes: captures.some(c => c.hasNotes),
      interrupted: captures.some(c => c.interrupted),
    });
  }

  // Newest LAST member first: a group is as recent as the last thing added to it.
  const latest = (g: CaptureGroup) => Math.max(...g.captures.map(c => c.startedAtMs));
  return groups.sort((a, b) => latest(b) - latest(a));
}

/**
 * The holes in a capture's audio, in words.
 *
 * An interrupted track is the ONLY record that a device went away mid-recording
 * -- track statuses are terminal precisely so a returning device opens a new
 * track and the gap stays visible. Saying nothing here would restore exactly the
 * papering-over that design avoids.
 */
export function describeGaps(
  tracks: Pick<CaptureTrack, 'trackId' | 'lane' | 'status' | 'endedAtMs'>[],
): string[] {
  return tracks
    .filter(t => t.status === 'interrupted')
    .map(t => (t.endedAtMs
      ? `The ${t.lane} lane was interrupted at ${formatTimecode(t.endedAtMs)} ` +
        '-- audio is missing from there.'
      // endedAtMs is 0 when the track never took a chunk. A timecode of 0:00
      // would read as "it stopped at the start", which is a different fact.
      : `The ${t.lane} lane was interrupted before it recorded anything.`));
}
