import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import PresenterOverlay from './PresenterOverlay';

const render = (over: Partial<Parameters<typeof PresenterOverlay>[0]> = {}) =>
  renderToStaticMarkup(
    <PresenterOverlay index={1} total={3} onNext={vi.fn()} onPrev={vi.fn()} onExit={vi.fn()} {...over} />,
  );

describe('PresenterOverlay', () => {
  it('shows a 1-based slide counter', () => {
    expect(render({ index: 1, total: 3 })).toContain('2 / 3');
    expect(render({ index: 0, total: 5 })).toContain('1 / 5');
  });

  // NB: the tailwind class list contains "disabled:opacity-30", so we match the
  // real rendered attribute `disabled=""`, not the substring "disabled".
  it('disables Prev on the first slide', () => {
    const markup = render({ index: 0, total: 3 });
    expect(markup).toMatch(/aria-label="Previous slide"[^>]*disabled=""/);
  });

  it('disables Next on the last slide', () => {
    const markup = render({ index: 2, total: 3 });
    expect(markup).toMatch(/aria-label="Next slide"[^>]*disabled=""/);
  });

  it('enables both controls in the middle', () => {
    const markup = render({ index: 1, total: 3 });
    expect(markup).not.toMatch(/aria-label="Previous slide"[^>]*disabled=""/);
    expect(markup).not.toMatch(/aria-label="Next slide"[^>]*disabled=""/);
  });
});
