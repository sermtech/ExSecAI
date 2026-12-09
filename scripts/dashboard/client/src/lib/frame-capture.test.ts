import { describe, it, expect } from 'vitest';
import {
  fitTo, hashFrame, hasChanged, shouldFireProactive, isBlankFrame,
  DEFAULT_LONG_EDGE, HASH_GRID,
} from './frame-capture';

/** An all-grey RGBA buffer, with an optional rectangle painted into it. */
function screen(
  w: number,
  h: number,
  rect?: { x: number; y: number; w: number; h: number; v: number },
): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    // A gradient rather than flat grey: a perfectly uniform frame hashes to all
    // zeroes and would make every comparison trivially equal.
    const v = 40 + ((i % w) % 64);
    px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255;
  }
  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const i = (y * w + x) * 4;
        px[i] = rect.v; px[i + 1] = rect.v; px[i + 2] = rect.v;
      }
    }
  }
  return px;
}

describe('fitTo', () => {
  it('scales a big screen down to the long edge, keeping aspect', () => {
    expect(fitTo(1920, 1200)).toEqual({ width: 1280, height: 800 });
    expect(fitTo(1200, 1920)).toEqual({ width: 800, height: 1280 });
  });

  it('never scales UP -- a small window stays its own size', () => {
    expect(fitTo(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it('honours a custom long edge and survives a zero-size source', () => {
    expect(fitTo(1000, 500, 100)).toEqual({ width: 100, height: 50 });
    expect(fitTo(0, 0)).toEqual({ width: 0, height: 0 });
  });

  it('defaults to the measured 1280 long edge', () => {
    expect(DEFAULT_LONG_EDGE).toBe(1280);
    expect(Math.max(...Object.values(fitTo(4000, 2000)))).toBe(1280);
  });
});

describe('hashFrame', () => {
  it('produces one hash per tile of the grid', () => {
    const h = hashFrame(screen(128, 128), 128, 128);
    expect(h.length).toBe(HASH_GRID * HASH_GRID);   // one entry per tile
    expect(h[0].length).toBe(2);                    // 64 bits as two 32-bit words
  });

  it('is stable for an identical frame', () => {
    const a = hashFrame(screen(128, 128), 128, 128);
    const b = hashFrame(screen(128, 128), 128, 128);
    expect(a).toEqual(b);
  });

  it('reads LUMINANCE, not the red channel', () => {
    // The widely copied browser dHash snippet compares raw red. On a screen,
    // syntax highlighting changes hue at near-constant brightness, so a
    // red-channel hash reports edits that are not there and misses ones that
    // are. Two frames with the SAME red and different green must differ.
    const w = 64, h = 64;
    const redOnly = new Uint8ClampedArray(w * h * 4);
    const greenDiff = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const x = i % w;
      // The green stripe alternates INSIDE each tile; a stripe on a tile
      // boundary would be uniform within every tile and hash the same either way.
      redOnly[i * 4] = 100; redOnly[i * 4 + 1] = 0; redOnly[i * 4 + 2] = 0; redOnly[i * 4 + 3] = 255;
      greenDiff[i * 4] = 100; greenDiff[i * 4 + 1] = (x % 8) < 4 ? 0 : 255; greenDiff[i * 4 + 2] = 0; greenDiff[i * 4 + 3] = 255;
    }
    expect(hashFrame(redOnly, w, h)).not.toEqual(hashFrame(greenDiff, w, h));
  });
});

describe('hasChanged', () => {
  it('the first frame is always new', () => {
    expect(hasChanged(null, hashFrame(screen(128, 128), 128, 128))).toBe(true);
  });

  it('an identical screen is not a change', () => {
    const a = hashFrame(screen(128, 128), 128, 128);
    const b = hashFrame(screen(128, 128), 128, 128);
    expect(hasChanged(a, b)).toBe(false);
  });

  it('a change confined to ONE tile still counts', () => {
    // The reason for the grid. A single whole-frame hash averages a localised
    // edit away -- an editor scrolling one line, one changed cell -- which is
    // precisely the change someone is about to ask about.
    const before = hashFrame(screen(128, 128), 128, 128);
    const after = hashFrame(
      screen(128, 128, { x: 4, y: 4, w: 24, h: 24, v: 250 }),
      128, 128,
    );
    expect(hasChanged(before, after)).toBe(true);
  });

  it('treats a differently shaped hash as changed rather than comparing garbage', () => {
    const a = hashFrame(screen(128, 128), 128, 128, 2);
    const b = hashFrame(screen(128, 128), 128, 128, 4);
    expect(hasChanged(a, b)).toBe(true);
  });
});

describe('shouldFireProactive', () => {
  const base = {
    mode: 'proactive' as const,
    changed: true,
    speaking: false,
    turnInFlight: false,
    lastFireAt: null,
    now: 1_000_000,
  };

  it('fires on a change when nothing is in the way', () => {
    expect(shouldFireProactive(base)).toBe(true);
  });

  it('never fires in off or on-ask mode', () => {
    expect(shouldFireProactive({ ...base, mode: 'off' })).toBe(false);
    expect(shouldFireProactive({ ...base, mode: 'on-ask' })).toBe(false);
  });

  it('does not fire without a change', () => {
    expect(shouldFireProactive({ ...base, changed: false })).toBe(false);
  });

  it('stays quiet while the person is speaking', () => {
    // Their own turn will carry this screen, and cutting in to describe what
    // they are already talking about is worse than silence.
    expect(shouldFireProactive({ ...base, speaking: true })).toBe(false);
  });

  it('does not stack on top of a turn already running', () => {
    expect(shouldFireProactive({ ...base, turnInFlight: true })).toBe(false);
  });

  it('respects the floor between proactive turns', () => {
    expect(shouldFireProactive({ ...base, lastFireAt: 1_000_000 - 5_000 })).toBe(false);
    expect(shouldFireProactive({ ...base, lastFireAt: 1_000_000 - 25_000 })).toBe(true);
  });

  it('takes a custom floor, since 20s is a guess nobody has validated', () => {
    expect(shouldFireProactive({ ...base, lastFireAt: 1_000_000 - 5_000, floorMs: 1_000 })).toBe(true);
  });
});

describe('blank-frame detection', () => {
  const uniform = (v: number, w = 32, h = 20) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
    return px;
  };

  it('calls an all-black frame blank', () => {
    // What a screen capture delivers before the compositor has attached: the
    // canvas is drawn, the JPEG encodes, and the picture is nothing.
    expect(isBlankFrame(uniform(0))).toBe(true);
  });

  it('calls an all-white and an all-grey frame blank too', () => {
    // Not every empty frame is black -- a freshly composited surface can come
    // back white, and a blank white screenshot is just as useless to a model.
    expect(isBlankFrame(uniform(255))).toBe(true);
    expect(isBlankFrame(uniform(128))).toBe(true);
  });

  it('does NOT refuse a SPARSE but real screen', () => {
    // MEASURED through the real capture path, full-screen, on this machine:
    //   empty dark editor          0.00   (genuinely nothing -- blank is right)
    //   dark editor, one line      2.34
    //   white document, one line   2.81
    //   dark gradient wallpaper    3.95
    //   a real desktop           107
    // The threshold shipped at 6, which would have REFUSED all three of the
    // sparse-but-real cases -- a worse failure than the one it fixes, because
    // the person can see content on their screen and is told there is none.
    // These fixtures reproduce those spreads directly.
    const atSpread = (target: number) => {
      // Two-level image: a fraction p of bright pixels over a dark field gives
      // spread = (hi-lo)*sqrt(p(1-p)); solve for the fraction.
      const lo = 20, hi = 230, n = 4096;
      const p = 0.5 - Math.sqrt(Math.max(0, 0.25 - (target / (hi - lo)) ** 2));
      const px = new Uint8ClampedArray(n * 4);
      const bright = Math.round(p * n);
      for (let i = 0; i < n; i++) {
        const v = i < bright ? hi : lo;
        px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255;
      }
      return px;
    };
    expect(isBlankFrame(atSpread(2.34))).toBe(false);
    expect(isBlankFrame(atSpread(2.81))).toBe(false);
    expect(isBlankFrame(atSpread(3.95))).toBe(false);
  });

  it('does NOT call a real screen blank', () => {
    // A screenshot of anything at all has structure. Measured on this machine:
    // a real desktop scores a luminance spread of 107, a window 35, and the
    // threshold sits at 6 -- so the margin is large in the direction that
    // matters, and a dark-themed editor is nowhere near it.
    const px = uniform(20, 32, 20);
    // A modest bright region, as any window chrome or text would produce.
    for (let i = 0; i < 40; i++) { px[i * 4] = 200; px[i * 4 + 1] = 200; px[i * 4 + 2] = 200; }
    expect(isBlankFrame(px)).toBe(false);
  });

  it('tolerates sensor-style noise without calling it a picture', () => {
    // A capture surface that is "blank" is rarely EXACTLY uniform; a couple of
    // levels of dither must still read as blank, or the guard never fires.
    const px = uniform(0);
    for (let i = 0; i < px.length; i += 4) {
      const n = i % 3;
      px[i] = n; px[i + 1] = n; px[i + 2] = n;
    }
    expect(isBlankFrame(px)).toBe(true);
  });

  it('an empty buffer is blank, not a crash', () => {
    expect(isBlankFrame(new Uint8ClampedArray(0))).toBe(true);
  });
});
