// Pure navigation helpers for the frames presenter: index math (no wrap) and the
// keyboard-to-action map. Kept framework-free so it is unit-testable.

export type PresenterAction = 'next' | 'prev' | 'exit';

export function clampIndex(i: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(i, total - 1));
}

export const nextIndex = (i: number, total: number): number => clampIndex(i + 1, total);
export const prevIndex = (i: number, total: number): number => clampIndex(i - 1, total);
export const atStart = (i: number): boolean => i <= 0;
export const atEnd = (i: number, total: number): boolean => i >= total - 1;

export function keyToAction(key: string): PresenterAction | null {
  switch (key) {
    case 'ArrowRight':
    case ' ':
    case 'Spacebar':
    case 'PageDown':
      return 'next';
    case 'ArrowLeft':
    case 'PageUp':
      return 'prev';
    case 'Escape':
      return 'exit';
    default:
      return null;
  }
}
