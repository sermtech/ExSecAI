// @vitest-environment jsdom
/**
 * VideoCard on a phone (design Rules H2, H4 and the gate's overlap metric):
 * the select checkbox and the Downloaded badge used to float ON the thumbnail
 * link, so two targets shared the same pixels (50 overlaps on an open playlist
 * at 430). They now sit in the title row and a meta row; every control is 44px
 * on a finger; every action is still there.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import VideoCard from './VideoCard';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); localStorage.clear(); });

const VIDEO = { videoId: 'abc', title: 'A talk', url: 'u', thumbnail: 't.jpg' };
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

function mount(extra: Partial<React.ComponentProps<typeof VideoCard>> = {}) {
  const onAction = vi.fn();
  render(<VideoCard video={VIDEO} jobs={{}} onAction={onAction} {...extra} />);
  return { onAction };
}

describe('VideoCard', () => {
  it('select checkbox and Downloaded badge do not sit on the thumbnail link', () => {
    mount({ selectable: true, onToggleSelect: vi.fn(), downloaded: { name: 'a.mp4', size: 1 } as never });
    const thumb = screen.getByRole('link', { name: 'Open A talk on YouTube' });
    const box = screen.getByRole('checkbox', { name: 'Select video' });
    const badge = screen.getByRole('link', { name: /Downloaded/ });
    for (const el of [box, badge]) {
      expect(thumb.contains(el)).toBe(false);
      expect(cls(el)).not.toContain('absolute');
    }
  });

  it('every control is 44px on a finger', () => {
    mount({ selectable: true, onToggleSelect: vi.fn(), onRemove: vi.fn() });
    const names = ['Select video', 'Remove from playlist', 'Watch', 'More actions for A talk', /^Download 480p$/, 'Choose resolution'];
    for (const name of names) {
      const el = screen.getByRole(name === 'Select video' ? 'checkbox' : 'button', { name });
      expect(cls(el)).toContain('coarse:min-h-11');
    }
  });

  it('keeps every action: watch, overflow jobs, download, resolution, audio', () => {
    const { onAction } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
    expect(onAction).toHaveBeenLastCalledWith(VIDEO, 'watch');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for A talk' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Transcript/ }));
    expect(onAction).toHaveBeenLastCalledWith(VIDEO, 'transcript');
    fireEvent.click(screen.getByRole('button', { name: /^Download 480p$/ }));
    expect(onAction).toHaveBeenLastCalledWith(VIDEO, 'download', { resolution: '480' });
    fireEvent.click(screen.getByRole('button', { name: 'Choose resolution' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Audio \(MP3\)/ }));
    expect(onAction).toHaveBeenLastCalledWith(VIDEO, 'download', { format: 'mp3' });
  });
});

describe('VideoCard as a compact row (LIBB-12)', () => {
  it('keeps every action on ONE row beside a small thumbnail', () => {
    const { onAction } = mount({ layout: 'row', selectable: true, onToggleSelect: vi.fn() });
    const row = screen.getByRole('button', { name: 'Watch' }).parentElement as HTMLElement;
    expect(row.contains(screen.getByRole('button', { name: /^Download 480p$/ }))).toBe(true);
    expect(row.contains(screen.getByRole('button', { name: 'More actions for A talk' }))).toBe(true);
    const thumb = screen.getByRole('link', { name: 'Open A talk on YouTube' });
    expect(cls(thumb)).toContain('shrink-0');
    fireEvent.click(screen.getByRole('button', { name: /^Download 480p$/ }));
    expect(onAction).toHaveBeenLastCalledWith(VIDEO, 'download', { resolution: '480' });
  });
});
