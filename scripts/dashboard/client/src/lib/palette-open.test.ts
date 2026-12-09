// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { OPEN_PALETTE_EVENT, openCommandPalette } from './palette-open';

function capture(run: () => void): unknown[] {
  const seen: unknown[] = [];
  const on = (e: Event) => seen.push((e as CustomEvent).detail);
  window.addEventListener(OPEN_PALETTE_EVENT, on);
  run();
  window.removeEventListener(OPEN_PALETTE_EVENT, on);
  return seen;
}

describe('openCommandPalette', () => {
  it('opens the palette with the text already typed when given one (SHELL-09)', () => {
    expect(capture(() => openCommandPalette('task'))).toEqual([{ query: 'task' }]);
  });

  it('opens it empty when given none', () => {
    expect(capture(() => openCommandPalette())).toEqual([null]);
  });
});
