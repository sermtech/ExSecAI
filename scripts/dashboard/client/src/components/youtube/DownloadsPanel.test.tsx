// @vitest-environment jsdom
/**
 * /youtube Downloads list (design Rule H4): Delete used to appear only on hover.
 * It now sits in the row's "..." overflow, reachable by a finger.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import DownloadsPanel from './DownloadsPanel';

afterEach(cleanup);

const DL = [{ name: 'talk-1a2b3c4d.mp4', title: 'A talk', size: 2048, resolution: 480 }];

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

describe('DownloadsPanel', () => {
  it('reveals nothing on hover only and keeps the download link', () => {
    const { container } = render(<DownloadsPanel downloads={DL as never} onDelete={vi.fn()} />);
    expect(container.innerHTML).not.toMatch(/opacity-0|group-hover:opacity/);
    const link = screen.getByRole('link', { name: /A talk/ });
    expect(link.getAttribute('href')).toBe('/dl/talk-1a2b3c4d.mp4');
  });

  it('deletes from the row overflow', () => {
    const onDelete = vi.fn();
    render(<DownloadsPanel downloads={DL as never} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for A talk' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete file' }));
    expect(onDelete).toHaveBeenCalledWith('talk-1a2b3c4d.mp4');
  });

  it('the "all downloads" link is a named touch target', () => {
    render(<DownloadsPanel downloads={[]} onDelete={vi.fn()} />);
    const all = screen.getByRole('link', { name: 'All downloads' });
    expect(all.className).toContain('coarse:min-h-11');
  });
});
