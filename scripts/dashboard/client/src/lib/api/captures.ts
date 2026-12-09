/**
 * The Captures REST client.
 *
 * It does NOT use `fetchJSON` from `./base`, and that is the whole reason this
 * module has a fetch of its own. `fetchJSON` throws `new Error('409: {json}')`,
 * which flattens the server's refusal into English that a caller would have to
 * parse back apart. The captures API answers every refusal with a machine
 * `code` (`device_busy`, `roll-segment`, `capture_not_live`, ...) *because* the
 * client branches on it -- the upload queue rolls a segment on one code and
 * gives the track up on another. So a non-2xx becomes a `CaptureRefusal`
 * carrying the status, the code and the prose separately.
 *
 * Everything else follows the sibling modules: `BASE`/`JSON_HEADERS`/`idUrl`
 * from `./base`, one thin function per endpoint, no URL strings built by hand
 * outside this file.
 */
import { BASE, JSON_HEADERS, idUrl } from './base';
import type {
  Capture,
  CaptureAudioSettings,
  CaptureChunkAck,
  CaptureCreate,
  CaptureDevice,
  CaptureDigest,
  CaptureDigestFile,
  CaptureLane,
  CaptureNotes,
  CaptureOrganizeResult,
  CapturePatch,
  CaptureSummary,
  CaptureTranscriptRow,
  DeviceHeadsetSettings,
  DeviceSpeechSettings,
  DeviceWakeSettings,
} from '../types/capture';

/** A chunk body is opus bytes, not JSON. The server mounts express `raw` with a
 *  wildcard type on that one route, so the header is a statement of intent
 *  rather than a requirement -- but an accurate one keeps proxies from
 *  guessing, and keeps the blob's own type off the wire. */
const OCTET_STREAM_HEADERS = { 'Content-Type': 'application/octet-stream' } as const;

/**
 * A refusal from the captures API, with the server's `code` intact.
 *
 * `code` is typed as a plain string rather than `CaptureRefusalCode` because it
 * arrives over the wire: an unrecognised code (or none at all, from a proxy that
 * answered instead of the server) must still surface as this error rather than
 * being coerced into a member of a union it is not in. Compare it against
 * `CaptureRefusalCode` values at the branch point.
 */
export class CaptureRefusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'CaptureRefusal';
    this.status = status;
    this.code = code;
  }
}

async function refusalFrom(res: Response): Promise<CaptureRefusal> {
  const body = await res.text();
  let code = '';
  let message = body;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object') {
      const envelope = parsed as { code?: unknown; error?: unknown };
      if (typeof envelope.code === 'string') code = envelope.code;
      if (typeof envelope.error === 'string') message = envelope.error;
    }
  } catch {
    // Not JSON: a proxy page, or express's own 404/500 body. There is no code to
    // recover, but the status and the raw text are still the truth, and they are
    // already in `message`. The failure is still thrown -- nothing is swallowed.
  }
  return new CaptureRefusal(res.status, code, message || res.statusText);
}

async function captureFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await refusalFrom(res);
  return res.json() as Promise<T>;
}

const trackPath = (trackId: string) => `/tracks/${encodeURIComponent(trackId)}`;

// --- the device registry ---------------------------------------------------

export const listCaptureDevices = () =>
  captureFetch<CaptureDevice[]>(`${BASE}/captures/devices`);

/** Registering a name that already exists returns the SAME device, so this is
 *  also how a second origin on one machine finds its existing id. */
export const registerCaptureDevice = (name: string) =>
  captureFetch<CaptureDevice>(`${BASE}/captures/devices`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }),
  });

/** Keeps the id, so the captures already attached to this device stay attached.
 *  Refuses with `name_taken` rather than creating a second device of one name. */
export const renameCaptureDevice = (deviceId: string, name: string) =>
  captureFetch<CaptureDevice>(
    `${BASE}/captures/devices/${encodeURIComponent(deviceId)}`,
    { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ name }) });

/** A patch to one device's settings. Independent blocks: the recorder's
 *  `audio` chain, the `wake` pair, the `headset` button and `speech` (replies
 *  read aloud here). Sending one leaves the others alone, and `null` for a key
 *  clears that override so the device inherits again (`headset: null` /
 *  `speech: null` clear the whole block). */
export interface CaptureDeviceSettingsPatch {
  audio?: Partial<Record<keyof CaptureAudioSettings, number | boolean | null>>;
  wake?: Partial<Record<keyof DeviceWakeSettings, boolean | null>>;
  headset?: { [K in keyof DeviceHeadsetSettings]?: DeviceHeadsetSettings[K] | null } | null;
  speech?: { [K in keyof DeviceSpeechSettings]?: DeviceSpeechSettings[K] | null } | null;
}

/**
 * Tune ONE device.
 *
 * Per device because these are properties of the ROOM and the microphone rather
 * than of the account: gain, echo cancellation and noise suppression for the
 * recorder, and barge-in / quick re-arm for the wake word, which trade latency
 * against the app hearing its own voice. Send only what changed. The response
 * carries the resolved audio block, which is what the recorder applies; the wake
 * pair comes back raw and is resolved in `hooks/useWakeTuning.ts`.
 */
export const updateCaptureDeviceSettings = (
  deviceId: string, patch: CaptureDeviceSettingsPatch,
) =>
  captureFetch<CaptureDevice>(
    `${BASE}/captures/devices/${encodeURIComponent(deviceId)}/settings`,
    { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) });

// --- captures --------------------------------------------------------------

/**
 * The inbox list. SUMMARY rows, not full records -- the same payload the
 * `captures` stream topic pushes, so the two can share a cache key without one
 * shape overwriting the other.
 */
export const listCaptures = () => captureFetch<CaptureSummary[]>(`${BASE}/captures`);

export const fetchCapture = (id: string) => captureFetch<Capture>(idUrl('captures', id));

/** Refuses with `device_busy` / `lane_limit` / `disk_ceiling` rather than
 *  degrading; the caller shows the refusal, it does not retry it. */
export const createCapture = (body: CaptureCreate) =>
  captureFetch<Capture>(`${BASE}/captures`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
  });

export const stopCapture = (id: string) =>
  captureFetch<Capture>(idUrl('captures', id, '/stop'), { method: 'POST' });

export const patchCapture = (id: string, patch: CapturePatch) =>
  captureFetch<Capture>(idUrl('captures', id), {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch),
  });

export const deleteCapture = (id: string) =>
  captureFetch<{ ok: boolean; id: string }>(idUrl('captures', id), { method: 'DELETE' });

// --- audio -----------------------------------------------------------------

/** The recovery path for a device that came back after an interruption: a NEW
 *  track, because the interrupted one is terminal and reviving it would hide
 *  the gap. Returns the updated capture -- the new track is its last. */
export const addCaptureTrack = (id: string, lane: CaptureLane) =>
  captureFetch<Capture>(idUrl('captures', id, '/tracks'), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ lane }),
  });

export const rollCaptureSegment = (id: string, trackId: string) =>
  captureFetch<{ segId: string }>(
    idUrl('captures', id, `${trackPath(trackId)}/segments`), { method: 'POST' });

/**
 * Append one chunk. `seq` is the contract: only `lastSeq + 1` is written, a
 * replay of `lastSeq` answers 200 with `replayed: true` and writes nothing, and
 * a gap answers 409 `roll-segment`.
 *
 * `late` is the DRAIN -- audio this device held through an outage that outlasted
 * the server's liveness window. Same route and same seq contract: it appends to
 * a segment this client already owns and touches no liveness field, so the track
 * stays dead and the capture stays ended. The server refuses it on a closed
 * segment, on expired audio, on a segment that never received a chunk on time,
 * and more than a day after the capture ended.
 */
export const putCaptureChunk = (
  id: string, trackId: string, segId: string, seq: number, chunk: Blob,
  opts: { late?: boolean } = {},
) =>
  captureFetch<CaptureChunkAck>(
    idUrl('captures', id,
      `${trackPath(trackId)}/segments/${encodeURIComponent(segId)}/chunks/${seq}`
      + (opts.late ? '?late=1' : '')),
    { method: 'PUT', headers: OCTET_STREAM_HEADERS, body: chunk });

// --- transcript ------------------------------------------------------------

/**
 * Transcript rows sorted by `t0`. With no `trackId` this is the MERGED view --
 * every lane interleaved -- which is what `merged=1` asks the server for.
 */
export const fetchCaptureTranscript = (id: string, trackId?: string) =>
  captureFetch<CaptureTranscriptRow[]>(idUrl('captures', id,
    trackId
      ? `/transcript?track=${encodeURIComponent(trackId)}`
      : '/transcript?merged=1'));

/**
 * Where one segment's audio is served from.
 *
 * A URL rather than a fetch, because it is handed to an `<audio>` element: the
 * browser has to issue its own Range requests to seek, which it cannot do
 * against a blob this module downloaded. RELATIVE on purpose -- it resolves
 * against whatever origin the page is already on, so it works over localhost,
 * the LAN address and Tailscale alike (the 2026-07-27 downloads lesson).
 */
export const captureSegmentAudioUrl = (id: string, trackId: string, segId: string) =>
  idUrl('captures', id,
    `${trackPath(trackId)}/segments/${encodeURIComponent(segId)}/audio`);

/**
 * Transcribe this capture NOW instead of waiting out the background period.
 *
 * Runs inline and answers with what it did, so the button can report a result
 * rather than a hope. Refuses with `transcribe_running` when the background tick
 * already has this capture -- two passes would plan from the same watermark and
 * append both sets of rows.
 */
export const transcribeCaptureNow = (id: string) =>
  captureFetch<{ windows: number; failed: number; measured: number }>(
    idUrl('captures', id, '/transcribe'), { method: 'POST' });

/**
 * Throw the transcript away and read the audio again.
 *
 * The way back from a systemic failure. A failed window advances the watermark
 * (retrying forever would wedge the capture), so once a bad engine setting has
 * spoiled a recording, nothing will ever look at that audio again on its own.
 * Refuses with `audio_expired` when there is nothing left to read.
 */
export const retranscribeCapture = (id: string) =>
  captureFetch<Capture>(idUrl('captures', id, '/retranscribe'), { method: 'POST' });

// --- notes, organizing and the digest ---------------------------------------

export const fetchCaptureNotes = (id: string) =>
  captureFetch<CaptureNotes>(idUrl('captures', id, '/notes'));

/**
 * Bring the notes up to date. The default is CATCH UP; `fromScratch` archives
 * notes.md to notes-N.md and rebuilds from zero, and is the only destructive
 * variant.
 */
export const organizeCapture = (id: string, opts: { fromScratch?: boolean } = {}) =>
  captureFetch<CaptureOrganizeResult>(idUrl('captures', id, '/organize'), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(opts),
  });

/** Composes over notes only, never raw transcript, and names any that lag. */
export const buildCaptureDigest = (fromMs: number, toMs: number) =>
  captureFetch<CaptureDigest>(`${BASE}/captures/digest`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fromMs, toMs }),
  });

export const listCaptureDigests = () =>
  captureFetch<CaptureDigestFile[]>(`${BASE}/captures/digests`);

export const fetchCaptureDigestFile = (name: string) =>
  captureFetch<{ name: string; text: string }>(
    `${BASE}/captures/digests/${encodeURIComponent(name)}`);
