// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  geoAvailability, getReading, isFresh, describeAccuracy, describeLocationNote,
  GEO_MAX_AGE_MS, GEO_FAILURE_TEXT, type GeoFailure,
} from './geolocation';

function withGeo(impl: Partial<Geolocation>, secure = true) {
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
  Object.defineProperty(navigator, 'geolocation', { value: impl, configurable: true });
}

function withoutGeo(secure = true) {
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
  Object.defineProperty(navigator, 'geolocation', { value: undefined, configurable: true });
}

afterEach(() => { vi.restoreAllMocks(); });

describe('geoAvailability', () => {
  // The one people trip over: over plain http the API is not refused, it is
  // ABSENT, so without this the feature reads as broken rather than as needing
  // the https address.
  it('names an insecure origin as the reason, not "unsupported"', () => {
    withoutGeo(false);
    expect(geoAvailability()).toBe('insecure');
  });

  it('reports an unsupported browser separately', () => {
    withoutGeo(true);
    expect(geoAvailability()).toBe('unsupported');
  });

  it('is ok when the API is there on a secure origin', () => {
    withGeo({ getCurrentPosition: () => {} } as Partial<Geolocation>);
    expect(geoAvailability()).toBe('ok');
  });

  it('has advice for every failure it can report', () => {
    for (const reason of ['insecure', 'unsupported', 'denied', 'unavailable', 'timeout'] as const) {
      expect(GEO_FAILURE_TEXT[reason].length).toBeGreaterThan(10);
    }
  });
});

describe('getReading', () => {
  it('returns the reading the browser gave', async () => {
    withGeo({
      getCurrentPosition: (ok) => ok({
        coords: { latitude: 42.36, longitude: -71.06, accuracy: 12 },
        timestamp: 1000,
      } as GeolocationPosition),
    } as Partial<Geolocation>);

    const result = await getReading();
    expect(result).toEqual({
      ok: true,
      reading: { latitude: 42.36, longitude: -71.06, accuracy: 12, at: 1000 },
    });
  });

  // It is called from the send path. A rejection there costs the user a message.
  it('resolves a REASON rather than throwing when permission is refused', async () => {
    withGeo({
      getCurrentPosition: (_ok, fail) => fail!({
        code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'no',
      } as GeolocationPositionError),
    } as Partial<Geolocation>);

    await expect(getReading()).resolves.toEqual({ ok: false, reason: 'denied' });
  });

  it('distinguishes a timeout from an unavailable fix', async () => {
    withGeo({
      getCurrentPosition: (_ok, fail) => fail!({
        code: 3, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'slow',
      } as GeolocationPositionError),
    } as Partial<Geolocation>);
    await expect(getReading()).resolves.toEqual({ ok: false, reason: 'timeout' });

    withGeo({
      getCurrentPosition: (_ok, fail) => fail!({
        code: 2, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'nope',
      } as GeolocationPositionError),
    } as Partial<Geolocation>);
    await expect(getReading()).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('does not even ask on an insecure origin', async () => {
    const ask = vi.fn();
    withGeo({ getCurrentPosition: ask } as Partial<Geolocation>, false);

    await expect(getReading()).resolves.toEqual({ ok: false, reason: 'insecure' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks for high accuracy and allows a cached fix', async () => {
    let opts: PositionOptions | undefined;
    withGeo({
      getCurrentPosition: (ok, _fail, o) => {
        opts = o;
        ok({ coords: { latitude: 0, longitude: 0, accuracy: 1 }, timestamp: 0 } as GeolocationPosition);
      },
    } as Partial<Geolocation>);

    await getReading();
    expect(opts?.enableHighAccuracy).toBe(true);
    // Without a cache allowance every message would pay for a fresh GPS lock.
    expect(opts?.maximumAge).toBeGreaterThan(0);
    expect(opts?.timeout).toBeGreaterThan(0);
  });
});

describe('isFresh', () => {
  const reading = { latitude: 1, longitude: 2, accuracy: 5, at: 1_000_000 };

  it('accepts a recent fix', () => {
    expect(isFresh(reading, 1_000_000 + 1000)).toBe(true);
  });

  // An hour-old position answers "what is near me" confidently and wrongly.
  it('retires a fix past the maximum age', () => {
    expect(isFresh(reading, 1_000_000 + GEO_MAX_AGE_MS + 1)).toBe(false);
  });

  it('treats no fix as not fresh', () => {
    expect(isFresh(null, 0)).toBe(false);
  });
});

describe('describeAccuracy', () => {
  it('says metres for a phone fix', () => {
    expect(describeAccuracy({ latitude: 0, longitude: 0, accuracy: 12.4, at: 0 })).toBe('within 12 m');
  });

  it('says kilometres for a network fix, without a trailing zero', () => {
    expect(describeAccuracy({ latitude: 0, longitude: 0, accuracy: 28000, at: 0 })).toBe('within 28 km');
  });

  it('says so when there is no fix', () => {
    expect(describeAccuracy(null)).toBe('no fix yet');
  });
});

/**
 * The chip under a sent message. Its whole job is that a turn which carried
 * NOTHING cannot be mistaken for one that carried a position -- the confusion
 * that hid this for months, because the header pill said ON either way.
 */
describe('describeLocationNote', () => {
  it('reports a delivered position with the radius it was sent at', () => {
    expect(describeLocationNote({ accuracyM: 14 }))
      .toEqual({ text: 'location sent, within 14 m', ok: true });
  });

  it('states plainly that nothing was sent, and why', () => {
    const { text, ok } = describeLocationNote({ failure: 'denied' });
    expect(ok).toBe(false);
    expect(text).toContain('NOT sent');
    expect(text).toContain('permission refused');
  });

  it('names the device setting for an unavailable fix -- the desktop case', () => {
    // Windows location consent set to Deny reaches the browser as a refusal with
    // no site permission involved, so "check the browser" would send the user
    // to the wrong settings page.
    expect(describeLocationNote({ failure: 'unavailable' }).text)
      .toContain('check its location setting');
  });

  it('covers every failure the browser can report', () => {
    const failures: GeoFailure[] = ['insecure', 'unsupported', 'denied', 'unavailable', 'timeout'];
    for (const failure of failures) {
      const { text } = describeLocationNote({ failure });
      expect(text, failure).not.toContain('undefined');
    }
  });
});
