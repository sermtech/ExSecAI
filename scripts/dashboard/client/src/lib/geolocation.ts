/**
 * The browser's position, and the honest reasons it might not be available.
 *
 * Kept apart from React so the awkward parts are testable: the API is callback
 * based, it can hang forever with no error, and -- the one that surprises people
 * -- it is simply ABSENT outside a secure context. Over plain http on a LAN
 * address `navigator.geolocation` does not exist at all, so the app has to say
 * why rather than appear broken.
 */

export type GeoFailure = 'insecure' | 'unsupported' | 'denied' | 'unavailable' | 'timeout';

export interface GeoReading {
  latitude: number;
  longitude: number;
  /** Radius of the 95% confidence circle, in metres. Always present per spec. */
  accuracy: number;
  /** When the browser took the fix. */
  at: number;
}

/** How long to wait for a fix before giving up. A cold GPS can take a while. */
export const GEO_TIMEOUT_MS = 15000;

/**
 * How long a reading may be reused. Attaching a fix from an hour ago to "what is
 * near me" is worse than attaching nothing, because it is confidently wrong.
 */
export const GEO_MAX_AGE_MS = 120000;

/** Why location cannot be used here, in words a person can act on. */
export const GEO_FAILURE_TEXT: Record<GeoFailure, string> = {
  insecure:
    'Location needs the secure (https) address -- browsers hide it on plain http. '
    + 'Open the app on its https address and try again.',
  unsupported: 'This browser does not support location.',
  denied: 'Location permission was refused. Re-allow it in the browser site settings.',
  unavailable: 'The device could not get a position fix.',
  timeout: 'The device took too long to get a position fix.',
};

/**
 * Is the Geolocation API even reachable here? Split out because "the browser
 * refuses to ask" and "the user said no" look the same to a caller but need
 * completely different advice.
 */
export function geoAvailability(): 'ok' | GeoFailure {
  // isSecureContext is true for https AND for localhost, which is exactly the
  // set of origins where the API is exposed.
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure';
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'unsupported';
  return 'ok';
}

/** Map the callback API's numeric codes onto the reasons above. */
function failureFor(err: GeolocationPositionError): GeoFailure {
  if (err.code === err.PERMISSION_DENIED) return 'denied';
  if (err.code === err.TIMEOUT) return 'timeout';
  return 'unavailable';
}

export type GeoResult =
  | { ok: true; reading: GeoReading }
  | { ok: false; reason: GeoFailure };

/**
 * What a single chat turn should do about location -- the three outcomes the
 * send path must tell apart.
 *
 * `off` and `failed` both meant "null" before, and that conflation is why a
 * device that could not deliver looked exactly like one that had been asked not
 * to: nothing was sent and nothing said why.
 */
export type TurnLocation =
  | { status: 'off' }
  | { status: 'ok'; reading: GeoReading }
  | { status: 'failed'; reason: GeoFailure };

/**
 * What a sent message records about its own position, so a person on a phone can
 * see whether the turn they just sent actually carried one. Absent while sharing
 * is off, because there is nothing to report.
 */
export type LocationNote = { accuracyM: number } | { failure: GeoFailure };

/**
 * One position fix. Never throws: every outcome is a value, because the caller
 * is a chat turn and a rejected promise there would cost the user their message.
 */
export function getReading(
  opts: { timeoutMs?: number; maximumAge?: number } = {},
): Promise<GeoResult> {
  const availability = geoAvailability();
  if (availability !== 'ok') return Promise.resolve({ ok: false, reason: availability });

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        ok: true,
        reading: {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          at: pos.timestamp,
        },
      }),
      (err) => resolve({ ok: false, reason: failureFor(err) }),
      {
        enableHighAccuracy: true,
        timeout: opts.timeoutMs ?? GEO_TIMEOUT_MS,
        // The browser may serve a cached fix, which is what makes the common
        // case instant instead of costing a GPS lock per message.
        maximumAge: opts.maximumAge ?? GEO_MAX_AGE_MS,
      },
    );
  });
}

/** Is a stored reading still worth sending? */
export function isFresh(reading: GeoReading | null, now: number): boolean {
  return !!reading && now - reading.at <= GEO_MAX_AGE_MS;
}

/** How precisely a position is known, in words. */
export function describeRadius(accuracyM: number): string {
  const m = Math.round(accuracyM);
  return m >= 1000 ? `within ${(m / 1000).toFixed(1).replace(/\.0$/, '')} km` : `within ${m} m`;
}

/** What the mic-style status pill should say. */
export function describeAccuracy(reading: GeoReading | null): string {
  if (!reading) return 'no fix yet';
  return describeRadius(reading.accuracy);
}

/**
 * Short enough for a chip under a sent message, and specific enough to act on.
 * The long form in GEO_FAILURE_TEXT is for the header tooltip, where there is
 * room to name the fix.
 */
const GEO_FAILURE_SHORT: Record<GeoFailure, string> = {
  insecure: 'needs the https address',
  unsupported: 'this browser cannot',
  denied: 'permission refused',
  unavailable: 'the device has no position (check its location setting)',
  timeout: 'the fix timed out',
};

/**
 * What a sent message should say about its own position.
 *
 * `ok: false` is the case that matters: a turn sent while sharing was ON and
 * carrying nothing used to look exactly like one carrying a fix, which is how
 * this went unnoticed across months of spoken questions.
 */
export function describeLocationNote(note: LocationNote): { text: string; ok: boolean } {
  if ('accuracyM' in note) {
    return { text: `location sent, ${describeRadius(note.accuracyM)}`, ok: true };
  }
  return { text: `location NOT sent -- ${GEO_FAILURE_SHORT[note.failure]}`, ok: false };
}
