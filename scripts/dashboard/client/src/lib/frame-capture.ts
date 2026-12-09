/**
 * frame-capture.ts -- the pure half of screen sharing: how big a frame is, and
 * whether it is worth sending at all.
 *
 * No DOM capture here (that is useScreenShare), no network. Everything in this
 * file is arithmetic over pixels, which is why it can be tested exhaustively
 * without a browser.
 */

/**
 * Long edge, in pixels. Measured on a real 1920x1200 screen: JPEG q70 at this
 * size is ~90-190 KB and costs ~1365 tokens on Claude. Larger is wasted --
 * Claude downscales anything over a 1568px long edge before charging for it.
 */
export const DEFAULT_LONG_EDGE = 1280;

/** JPEG quality. Below ~0.6 screen text starts to ring; above ~0.8 costs bytes for nothing. */
export const DEFAULT_QUALITY = 0.7;

/**
 * The hash grid. A SINGLE 64-bit difference hash is the published technique,
 * and it is too coarse for a screen: an editor scrolling one line, or one
 * changed number in a spreadsheet, averages away to nothing across a whole
 * frame -- which would silently swallow exactly the change the person is asking
 * about. Hashing a 4x4 grid of tiles and firing when ANY tile moves keeps a
 * localised change visible.
 *
 * Nobody has published a validated threshold for screen content, so this and
 * TILE_HAMMING_THRESHOLD are the two numbers most likely to need tuning
 * against a real session.
 */
export const HASH_GRID = 4;

/** Bits that must differ within one tile before that tile counts as changed. */
export const TILE_HAMMING_THRESHOLD = 6;

/** The per-tile dHash side: an 8x8 hash needs a 9x8 sample. */
const DHASH_SIDE = 8;

/**
 * One entry per tile, each holding that tile's 64-bit hash as two 32-bit words
 * (a JS number cannot carry 64 bits of integer). Flat rather than a grid of
 * grids so a tile is ONE unit: the Hamming threshold is defined per tile, and
 * an earlier shape that split each tile across two entries silently applied it
 * per half -- a real change of 7 bits registered as 4 and 3 and passed a
 * threshold of 6 unnoticed.
 */
export type FrameHash = number[][];

/**
 * Luminance spread below which a frame is judged to have no picture in it.
 *
 * MEASURED through the real capture path on this machine, full-screen:
 *
 *   all-black / all-white / all-grey surface     0.00
 *   a blank surface with a level or two of dither ~0.8
 *   a dark editor showing ONE line of code       2.34
 *   a white document with ONE line of text       2.81
 *   a dark gradient wallpaper                    3.95
 *   a real desktop                             107
 *   a single application window                 35
 *
 * This shipped at 6 on the reasoning that "a dark editor is an order of
 * magnitude above it". The measurements above say otherwise: at 6 all three
 * sparse-but-real screens would have been REFUSED, which is a worse failure
 * than the blank frame it exists to catch -- the person can see content on
 * their screen and is told there is none.
 *
 * One leaves roughly 2.3x above the noisiest genuine blank and 2.3x below the
 * sparsest real screen measured. Do not raise it without new measurements; a
 * false positive here throws away a screenshot somebody meant to send.
 */
export const BLANK_SPREAD_THRESHOLD = 1;

/**
 * Does this frame contain no picture?
 *
 * `getDisplayMedia` resolving, and `video.play()` resolving, do NOT mean the
 * compositor has delivered a frame: `readyState` can be 4 with nothing painted
 * yet, and drawing at that moment yields a blank rectangle that encodes and
 * sends like any other screenshot. A model then answers, confidently, about a
 * black image -- which is the exact failure this whole feature exists to
 * prevent, arriving through the front door.
 *
 * Judged on luminance SPREAD rather than on darkness, because an empty surface
 * can come back white as easily as black, and a dark theme is not empty.
 *
 * @param pixels RGBA, as `CanvasRenderingContext2D.getImageData().data`
 */
export function isBlankFrame(pixels: Uint8ClampedArray): boolean {
  const n = Math.floor(pixels.length / 4);
  if (n === 0) return true;
  // A bounded sample (~20k pixels however large the frame): enough for a
  // stable spread, and flat-cost on a megapixel screen.
  const step = Math.max(1, Math.floor(n / 20000));
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < n; i += step) {
    const o = i * 4;
    const l = 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
    sum += l;
    sumSq += l * l;
    count++;
  }
  const mean = sum / count;
  return Math.sqrt(Math.max(0, sumSq / count - mean * mean)) < BLANK_SPREAD_THRESHOLD;
}

/** Scale a source down to fit `longEdge`, never up. */
export function fitTo(
  width: number,
  height: number,
  longEdge = DEFAULT_LONG_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= longEdge || longest === 0) return { width, height };
  const scale = longEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Perceptual luminance. The widely copied browser dHash snippet compares the
 * RAW RED CHANNEL, which is fine for photographs and wrong for a screen, where
 * syntax highlighting changes hue at constant brightness.
 */
function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Difference-hash one frame as a grid of tiles.
 *
 * @param pixels RGBA, row-major, as ImageData.data
 * @param width  pixel width of `pixels`
 * @param height pixel height of `pixels`
 * @returns one entry per tile, row-major, each holding that tile's 64-bit hash
 *   as two 32-bit words
 */
export function hashFrame(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  grid = HASH_GRID,
): FrameHash {
  const tileW = width / grid;
  const tileH = height / grid;
  const out: FrameHash = [];

  for (let ty = 0; ty < grid; ty++) {
    for (let tx = 0; tx < grid; tx++) {
      // Sample DHASH_SIDE+1 columns so each row yields DHASH_SIDE comparisons.
      const samples: number[] = [];
      for (let y = 0; y < DHASH_SIDE; y++) {
        for (let x = 0; x <= DHASH_SIDE; x++) {
          const sx = Math.min(width - 1, Math.floor(tx * tileW + (x * tileW) / (DHASH_SIDE + 1)));
          const sy = Math.min(height - 1, Math.floor(ty * tileH + (y * tileH) / DHASH_SIDE));
          const i = (sy * width + sx) * 4;
          samples.push(luma(pixels[i], pixels[i + 1], pixels[i + 2]));
        }
      }
      // Row-wise "is this sample brighter than the next" -> 8 bits per row.
      const words: number[] = [];
      let bits = 0;
      let bit = 0;
      for (let y = 0; y < DHASH_SIDE; y++) {
        for (let x = 0; x < DHASH_SIDE; x++) {
          const base = y * (DHASH_SIDE + 1) + x;
          if (samples[base] > samples[base + 1]) bits |= 1 << bit;
          bit++;
          // A 64-bit value does not fit a JS number's integer range, so each
          // 32-bit half is pushed separately.
          if (bit === 32) { words.push(bits >>> 0); bits = 0; bit = 0; }
        }
      }
      // Only if the last word is partial. 8x8 divides evenly into two 32-bit
      // words, so an unconditional push here appended a third, always-zero word
      // per tile.
      if (bit > 0) words.push(bits >>> 0);
      out.push(words);
    }
  }
  return out;
}

function popcount(n: number): number {
  let c = 0;
  let v = n >>> 0;
  while (v) { v &= v - 1; c++; }
  return c;
}

/**
 * Has the screen changed enough to be worth a frame?
 *
 * ANY tile crossing the threshold is a change, deliberately. Averaging across
 * the whole frame is what makes a one-line scroll invisible.
 */
export function hasChanged(
  previous: FrameHash | null,
  next: FrameHash,
  threshold = TILE_HAMMING_THRESHOLD,
): boolean {
  if (!previous) return true;          // the first frame is always new
  if (previous.length !== next.length) return true;
  for (let t = 0; t < next.length; t++) {
    if (previous[t].length !== next[t].length) return true;
    // Summed across the whole TILE, not per 32-bit word: the threshold is
    // defined per tile and applying it per half hides a change that straddles
    // the two words.
    let distance = 0;
    for (let w = 0; w < next[t].length; w++) distance += popcount(previous[t][w] ^ next[t][w]);
    if (distance >= threshold) return true;
  }
  return false;
}

/** How the client decides when to send. Default is the design's `proactive`. */
export type ShareMode = 'off' | 'on-ask' | 'proactive';

/** Minimum gap between two proactive turns, so the agent cannot narrate scrolling. */
export const PROACTIVE_FLOOR_MS = 20000;

/**
 * Should a changed frame FIRE A TURN, as opposed to merely being buffered?
 *
 * Proactive mode promotes change detection from a cost filter into the trigger
 * itself, so everything that could make the agent interrupt at a bad moment is
 * decided here, in one place, with no DOM involved.
 */
export function shouldFireProactive(state: {
  mode: ShareMode;
  changed: boolean;
  speaking: boolean;
  turnInFlight: boolean;
  lastFireAt: number | null;
  now: number;
  floorMs?: number;
}): boolean {
  const { mode, changed, speaking, turnInFlight, lastFireAt, now } = state;
  const floorMs = state.floorMs ?? PROACTIVE_FLOOR_MS;
  if (mode !== 'proactive' || !changed) return false;
  // The speech turn will carry this screen anyway, and interrupting someone
  // mid-sentence to describe what they are already talking about is worse than
  // saying nothing.
  if (speaking) return false;
  if (turnInFlight) return false;
  if (lastFireAt !== null && now - lastFireAt < floorMs) return false;
  return true;
}
