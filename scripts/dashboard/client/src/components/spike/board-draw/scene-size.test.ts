import { describe, it, expect } from 'vitest';
import type { DrawingScene } from '../../../lib/types/lesson';
import { formatBytes, imagesRemaining, measureScene, SCENE_CAP_BYTES } from './scene-size';

/** A scene whose files hold `count` data URLs of `payload` base64 characters each. */
function sceneWithImages(count: number, payload: number): DrawingScene {
  const files: Record<string, unknown> = {};
  const elements: unknown[] = [];
  for (let i = 0; i < count; i += 1) {
    files[`f${i}`] = { id: `f${i}`, mimeType: 'image/png', dataURL: `data:image/png;base64,${'A'.repeat(payload)}` };
    elements.push({ id: `e${i}`, type: 'image', fileId: `f${i}` });
  }
  return { type: 'excalidraw', version: 2, elements, appState: {}, files };
}

describe('measureScene', () => {
  it('weighs the serialized scene, not the element count', () => {
    const empty = measureScene({ elements: [] });
    const loaded = measureScene(sceneWithImages(1, 100_000));
    expect(empty.bytes).toBeLessThan(200);
    // A 100k-character data URL has to show up as at least 100k bytes: base64 is
    // ASCII and JSON escapes none of its alphabet.
    expect(loaded.bytes).toBeGreaterThan(100_000);
  });

  it('counts images out of scene.files and ignores entries with no dataURL', () => {
    const scene = sceneWithImages(3, 1_000);
    (scene.files as Record<string, unknown>).stray = { id: 'stray', mimeType: 'image/png' };
    const size = measureScene(scene);
    expect(size.imageCount).toBe(3);
    expect(size.imageBytes).toBeGreaterThan(3_000);
    expect(size.elementCount).toBe(3);
  });

  it('crosses warn at 75% and over at the 5 MB cap', () => {
    // 3 characters of base64 cost ~3 bytes, so the payload size is a direct dial.
    expect(measureScene(sceneWithImages(1, 1_000)).level).toBe('ok');
    expect(measureScene(sceneWithImages(1, Math.round(SCENE_CAP_BYTES * 0.8))).level).toBe('warn');
    expect(measureScene(sceneWithImages(1, SCENE_CAP_BYTES)).level).toBe('over');
  });

  it('reports a fill ratio past 1 rather than clamping, so the readout can say how far over', () => {
    expect(measureScene(sceneWithImages(2, SCENE_CAP_BYTES)).fillRatio).toBeGreaterThan(1.9);
  });
});

describe('imagesRemaining', () => {
  it('is null with no images -- there is nothing to extrapolate from', () => {
    expect(imagesRemaining(measureScene({ elements: [] }))).toBeNull();
  });

  it('divides the headroom by the average image seen so far', () => {
    const size = measureScene(sceneWithImages(2, 500_000));
    const remaining = imagesRemaining(size);
    expect(remaining).not.toBeNull();
    // ~1MB used of 5MB, average image ~0.5MB -> about 8 more.
    expect(remaining).toBeGreaterThan(5);
    expect(remaining).toBeLessThan(10);
  });

  it('never goes negative once the board is over the cap', () => {
    expect(imagesRemaining(measureScene(sceneWithImages(3, SCENE_CAP_BYTES)))).toBe(0);
  });
});

describe('formatBytes', () => {
  it('picks a unit and keeps the number short', () => {
    expect(formatBytes(940)).toBe('940 B');
    expect(formatBytes(612 * 1024)).toBe('612 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
  });
});
