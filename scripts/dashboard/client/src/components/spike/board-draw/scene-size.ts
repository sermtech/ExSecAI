// The measurement this spike exists to settle: how much board fits before the
// image payload hits a wall.
//
// TWO walls, and they land within 512 bytes of each other:
//
//   SCENE_CAP_BYTES       5 MiB. scripts/dashboard/server/lib/drawings-store.js:17
//                         throws 'scene exceeds 5MB size limit' above it, so this
//                         is what a board would cost the moment it stopped being
//                         a spike and started being saved into a workspace.
//   LOCAL_STORAGE_CAP     5,242,368 chars, bisected in Chromium on 2026-09-19 for
//                         one key on one origin. It is where THIS spike dies,
//                         because localStorage is its only persistence.
//
// Excalidraw stores every pasted image as a base64 data URL inside scene.files,
// so the serialized size is dominated entirely by images: base64 costs 4 bytes
// per 3 bytes of image, and JSON escaping adds nothing (the base64 alphabet has
// no characters JSON escapes).
import type { DrawingScene } from '../../../lib/types/lesson';

export const SCENE_CAP_BYTES = 5 * 1024 * 1024;
export const LOCAL_STORAGE_CAP_BYTES = 5_242_368;
/** Where the gauge turns amber: far enough ahead that the owner can still act. */
export const WARN_RATIO = 0.75;

export type SceneLevel = 'ok' | 'warn' | 'over';

export interface SceneSize {
  /** UTF-8 bytes of the serialized scene -- the number both caps are measured in. */
  bytes: number;
  /** Bytes attributable to scene.files data URLs. */
  imageBytes: number;
  imageCount: number;
  elementCount: number;
  /** bytes / SCENE_CAP_BYTES, uncapped so the gauge can say "137%". */
  fillRatio: number;
  level: SceneLevel;
}

/**
 * Serialize and weigh. Callers must DEBOUNCE this: Excalidraw's onChange fires on
 * every pointer move of a drag, and stringifying five megabytes of base64 sixty
 * times a second is how a canvas starts dropping frames. BoardCanvas settles for
 * 400ms of quiet before it calls.
 */
export function measureScene(scene: DrawingScene): SceneSize {
  const bytes = new Blob([JSON.stringify(scene)]).size;
  const files = scene.files ?? {};

  let imageBytes = 0;
  let imageCount = 0;
  for (const entry of Object.values(files)) {
    const dataURL = (entry as { dataURL?: unknown } | null)?.dataURL;
    if (typeof dataURL !== 'string') continue;
    imageCount += 1;
    imageBytes += dataURL.length;
  }

  const fillRatio = bytes / SCENE_CAP_BYTES;
  return {
    bytes,
    imageBytes,
    imageCount,
    elementCount: scene.elements.length,
    fillRatio,
    level: fillRatio >= 1 ? 'over' : fillRatio >= WARN_RATIO ? 'warn' : 'ok',
  };
}

/** "4.85 MB" / "612 KB" / "940 B" -- one number, always three significant-ish digits. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * How many more images of the size seen so far would still fit. Returns null
 * when the board has no images yet -- there is nothing to extrapolate from, and
 * inventing an average would be a made-up number on a page whose whole point is
 * measured ones.
 */
export function imagesRemaining(size: SceneSize): number | null {
  if (size.imageCount === 0) return null;
  const perImage = size.imageBytes / size.imageCount;
  if (perImage <= 0) return null;
  return Math.max(0, Math.floor((SCENE_CAP_BYTES - size.bytes) / perImage));
}
