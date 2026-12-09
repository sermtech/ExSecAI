/**
 * The Captures wire types -- a mirror of the server's `capture.json` record and
 * the REST envelopes around it (`server/lib/capture-store.js`,
 * `server/routes/content/captures.js`).
 *
 * A capture is SERVER-owned. A browser tab owns at most a track FEED, never the
 * capture, so everything here describes something read back from the server
 * rather than anything the client holds. Where a field is nullable on disk it is
 * nullable here: `null` is the server's own "not yet", and collapsing it to
 * `undefined` would hide the difference between "never set" and "absent from
 * this response".
 */

/** A capture's lifecycle. `ended` is terminal, and nothing leaves it. */
export type CaptureStatus = 'recording' | 'ending' | 'ended';

/**
 * A track's lifecycle. BOTH end states are terminal on purpose: a device that
 * comes back after an interruption opens a NEW track (`addCaptureTrack`) rather
 * than resurrecting this one, so the gap in the audio stays visible.
 */
export type TrackStatus = 'recording' | 'stopped' | 'interrupted';

/** One audio lane. A capture opens one track per lane at create time. */
export type CaptureLane = 'mic' | 'system';

/**
 * What a transcript line can be attributed to.
 *
 * `phoenix` is not a lane and never has a track: it is a MARKER written by the
 * live voice path (`events.jsonl`), carrying what the assistant exchange sounded
 * like at the microphone rather than as far-field room audio. It appears only in
 * the merged view -- a lane filter is asking what THAT microphone heard.
 */
export type CaptureTranscriptLane = CaptureLane | 'phoenix';

/** What the user asked to record. `both` opens two lanes, and costs two. */
export type CaptureSources = 'mic' | 'system' | 'both';

/**
 * Why a capture ended. Two producers only: `POST /stop` writes `user`, and the
 * liveness sweep (`capture-sweeper.js`) writes `interrupted`.
 */
export type CaptureEndReason = 'user' | 'interrupted';

/**
 * The refusal codes a client BRANCHES on. The server puts `code` in the 409 body
 * precisely so no one has to parse its prose, and the prose is free to change.
 *
 * Three refuse a capture at create time (`device_busy`, `lane_limit`,
 * `disk_ceiling`) and three refuse an audio write (`roll-segment` asks for a new
 * segment and is RECOVERABLE; the other two mean this track is over).
 *
 * Not exhaustive of every `code` the server can emit -- `bad_request`, `bad_id`,
 * `not_found` and `bad_transition` also exist, but they describe a caller bug
 * rather than a state the UI reacts to, which is why they are absent: a client
 * that "handled" them would be papering over its own defect.
 */
export type CaptureRefusalCode =
  | 'device_busy'
  | 'lane_limit'
  | 'disk_ceiling'
  | 'roll-segment'
  | 'capture_not_live'
  | 'track_not_recording';

/**
 * One continuous run of MediaRecorder output. Every discontinuity -- a crash, a
 * sleep, a lost chunk, a server restart -- starts a new segment rather than
 * appending a suspect byte to this one.
 */
export interface CaptureSegment {
  segId: string;
  /** File name inside `audio/<trackId>/`, e.g. `seg-0001.webm`. */
  file: string;
  /** Offset into the capture's timeline, stamped by the transcriber. */
  anchorMs: number | null;
  /** Measured by the transcriber after ffmpeg decodes the segment; 0 until then. */
  durMs: number;
  /**
   * Bytes this segment held when `durMs` was probed, and bytes it holds now.
   *
   * They differ exactly while audio has arrived since the last measurement,
   * which is how an OPEN segment is known to have outgrown its measured length
   * -- a capture is transcribed while it records, so its open segment is
   * routinely measured at five minutes and then runs for an hour. Optional
   * because records written before this existed carry neither.
   */
  durBytes?: number;
  bytes?: number;
  /** Highest chunk sequence accepted. -1 on a freshly rolled segment. */
  lastSeq: number;
  audioDeletedAt: string | null;
}

export interface CaptureTrack {
  trackId: string;
  lane: CaptureLane;
  status: TrackStatus;
  /**
   * Wall-clock ms this lane was opened, present ONLY on a track added mid-capture
   * (`addCaptureTrack`, the recovery path). Absent means the lane opened with the
   * capture and its audio starts at the top of the timeline; present is what
   * stops a lane that resumed forty minutes in from interleaving over the
   * beginning.
   */
  addedAtMs?: number;
  /** Wall-clock ms of the last chunk accepted. Chunk uploads ARE the heartbeat. */
  lastChunkAt: number | null;
  /** How far into the CAPTURE's timeline this lane's audio reaches. */
  endedAtMs: number | null;
  /** Wall-clock ms the track reached a terminal status. A different number from
   *  `endedAtMs`, and both are needed. */
  terminalAtMs: number | null;
  transcribedThroughMs: number;
  segments: CaptureSegment[];
}

export interface Capture {
  id: string;
  deviceId: string;
  deviceName: string;
  /** Links captures the user declared to be one event across devices. */
  groupId: string | null;
  sources: CaptureSources;
  status: CaptureStatus;
  startedAt: string;
  startedAtMs: number;
  endedAt: string | null;
  /** Wall-clock ms, stamped alongside `endedAt`; absent until the capture ends. */
  endedAtMs?: number;
  endReason: CaptureEndReason | null;
  /** Exempts the capture from the retention sweep. */
  keep: boolean;
  title: string | null;
  /** The transcription model at create time, not the one running now. */
  engine: string | null;
  language: string | null;
  tracks: CaptureTrack[];
  transcribedThroughMs: number;
  organizedThroughMs: number;
  organizedAt: string | null;
}

/**
 * The FLAT view of a capture: what the `captures` stream topic carries and what
 * the inbox lists (server: `lib/capture-summary.js`).
 *
 * It deliberately has no `tracks` and no `segments`. The topic is recomputed on
 * the chunk heartbeat and rides the ONE multiplexed SSE connection the whole app
 * shares, so streaming full records would put every segment of every capture on
 * the wire every few seconds. Open a capture to get the record.
 */
export interface CaptureSummary {
  id: string;
  deviceId: string;
  deviceName: string;
  groupId: string | null;
  sources: CaptureSources;
  status: CaptureStatus;
  endReason: CaptureEndReason | null;
  keep: boolean;
  title: string | null;
  engine: string | null;
  language: string | null;
  startedAt: string;
  startedAtMs: number;
  endedAtMs: number | null;

  live: boolean;
  /** The distinct lanes this capture opened, in the order it opened them. */
  lanes: CaptureLane[];
  recordingLanes: number;
  /** Any lane died mid-recording, so the audio has a hole in it. */
  interrupted: boolean;

  /** Live: how long it has been running. Ended: how much audio there is. */
  durationMs: number;
  transcribedThroughMs: number;
  lagMs: number;
  /**
   * Windows the model refused.
   *
   * A capture can be fully "transcribed" and completely blank, because a failed
   * window still advances the watermark -- so this is the only thing that
   * distinguishes a silent room from a broken engine. It was the difference
   * between the two on 2026-07-30 and nothing on screen said so.
   */
  failedWindows: number;

  organizedThroughMs: number;
  organizedAt: string | null;
  /** How far organizing MAY go -- the point past which some lane is untranscribed. */
  organizeCeilingMs: number;
  hasNotes: boolean;
  /** True only once every segment that held bytes has actually been swept. */
  audioExpired: boolean;
}

/** `GET /api/captures/:id/notes`. Empty text is the ordinary pre-organize state. */
export interface CaptureNotes {
  text: string;
  /** Earlier passes, moved aside by "Re-organize from scratch". Oldest first. */
  archives: string[];
  organizedThroughMs: number;
  organizedAt: string | null;
}

/** What one organize pass did. `archived` is non-null only for a from-scratch run. */
export interface CaptureOrganizeResult {
  calls: number;
  organizedThroughMs: number;
  archived: string | null;
}

/** `POST /api/captures/digest`. `incomplete` names captures whose notes lag. */
export interface CaptureDigest {
  text: string;
  incomplete: string[];
  captures: string[];
}

/** One digest file written by the scheduled pass. */
export interface CaptureDigestFile {
  name: string;
  mtimeMs: number;
}

/**
 * A user-declared device. Identity has to be declared: this app is reachable on
 * four origins, browser device ids are per-origin randomized, and source IP
 * diverges by route on one machine -- so without the registry one laptop
 * presents as four devices and can run four captures of the same room.
 */
export interface CaptureDevice {
  deviceId: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
  /**
   * ONLY the keys this device overrides. Absent keys inherit the shared floor,
   * so a change to a default still reaches a device that has been tuned.
   */
  audio?: Partial<CaptureAudioSettings>;
  /** What this device will actually record with: its overrides over the floor.
   *  Resolved by the SERVER so the rule has one implementation -- a second copy
   *  is how a `false` starts being treated as an absence. */
  audioResolved?: CaptureAudioSettings;
  /**
   * ONLY the wake keys this device overrides. Absent keys inherit `wake.*` from
   * voice.json.
   *
   * No resolved twin, unlike `audio`, and deliberately: the shared half of this
   * pair arrives in the browser on the `voice` SSE topic and changes live, so a
   * value resolved on the server would be stale the moment the shared default
   * moved. `hooks/useWakeTuning.ts` is the one place the pair is resolved.
   */
  wake?: Partial<DeviceWakeSettings>;
  /**
   * The headset button on THIS browser (docs/plans/2026-10-21-headset-button.md):
   * only the device the headset is plugged into should react to Media Session
   * play/pause. Absent keys mean off / `composer`; resolved in
   * `hooks/useDeviceHeadsetSettings.ts`.
   */
  headset?: Partial<DeviceHeadsetSettings>;
  /**
   * Whether THIS browser reads replies aloud by itself
   * (docs/plans/2026-10-27-tts-per-device-spec.md D2). Absent = off: a new
   * device stays silent until the owner switches it on. Resolved in
   * `hooks/useDeviceSpeech.ts`.
   */
  speech?: Partial<DeviceSpeechSettings>;
}

/** "Speak replies on this device". `validateDeviceSpeech` on the server. */
export interface DeviceSpeechSettings {
  autoplay: boolean;
}

/** What a device's headset button does. `HEADSET_BROWSER_OUTPUTS` on the server. */
export interface DeviceHeadsetSettings {
  enabled: boolean;
  /** Insert into the composer, or insert and send. */
  output: 'composer' | 'composer_send';
}

/**
 * The wake settings a declared device may hold its own answer for.
 *
 * Both trade latency against the app waking on its OWN voice, which is a
 * property of the ROOM -- speaker volume, mic distance, and how good this
 * platform's echo canceller is -- so several devices may legitimately disagree.
 * `wake.listener` is NOT one of these: it is a lease naming the one device that
 * listens, and exactly one may hold it.
 */
export interface DeviceWakeSettings {
  /** The wake word may interrupt a reply being read aloud. */
  bargeIn: boolean;
  /** Listen again ~2s after a reply instead of ~5s. */
  quickRearm: boolean;
}

/**
 * The background recorder's audio chain, per declared device.
 *
 * Defaults are tuned for a ROOM rather than a close-talking microphone, and the
 * server (`core/voice-config.js#CAPTURE_AUDIO_DEFAULTS`) is the single source of
 * them -- nothing here restates a value.
 */
export interface CaptureAudioSettings {
  /** A speaker across a table is quiet. */
  autoGainControl: boolean;
  /** Assumes a reference signal a room recorder does not have; off by default. */
  echoCancellation: boolean;
  /** Tuned for a near mic; treats far-field speech as the noise. */
  noiseSuppression: boolean;
  /** The browser picks ~211 kbps unasked. 32 kbps opus is transparent for ASR. */
  bitsPerSecond: number;
  /** A software stage before the encoder. 1 builds no gain node at all. */
  gain: number;
  levelMeter: boolean;
}

export interface CaptureCreate {
  deviceId: string;
  deviceName: string;
  sources: CaptureSources;
  groupId?: string;
}

/** The only fields `PATCH /api/captures/:id` accepts. Anything else is a 400 --
 *  the lifecycle moves through /stop and the sweeper, never through a patch. */
export interface CapturePatch {
  keep?: boolean;
  title?: string;
  groupId?: string;
}

/** The answer to a chunk PUT. `replayed` means the server already had this seq
 *  and wrote NOTHING -- the upload is complete, not pending. */
export interface CaptureChunkAck {
  seq: number;
  bytes: number;
  replayed: boolean;
}

/** One transcript line, tagged with the lane and track it came from. The
 *  interleaved (`merged=1`) view is computed per request, never stored. */
export interface CaptureTranscriptRow {
  t0: number;
  /** Equal to `t0` on a Phoenix marker: it is an instant, not a span. */
  t1: number;
  text: string;
  lane: CaptureTranscriptLane;
  /** The marker's own type (`phoenix_user_turn` / `phoenix_reply`) on a marker. */
  trackId: string;
}
