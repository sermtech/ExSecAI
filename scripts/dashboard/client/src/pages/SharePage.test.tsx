// @vitest-environment jsdom
/**
 * /share on a phone (calm test HOME-14): a phone cannot share its screen from a
 * browser, so the camera comes first there; and the person who opens the page
 * to send it to someone can copy or share its link.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';

vi.mock('../hooks/useScreenShare', () => ({
  useScreenShare: () => ({ active: false, start: vi.fn(), stop: vi.fn(), flushBuffered: vi.fn(), sentCount: 0, source: null, error: null }),
}));
vi.mock('../hooks/useLiveAssistSocket', () => ({
  useLiveAssistSocket: () => ({ isConnected: true, sendScreenFrame: vi.fn(), stopShare: vi.fn() }),
}));

import SharePage from './SharePage';

const SHARE_URL = `${window.location.origin}/share`;

beforeEach(() => { installMatchMedia(false); });
afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
});

const sourceButtons = () => screen.getAllByRole('button').filter(b => /Share my screen|Use my camera/.test(b.textContent ?? ''));

describe('SharePage', () => {
  it('on a finger, the camera comes first', () => {
    installMatchMedia(true);
    render(<SharePage />);
    expect(sourceButtons().map(b => b.textContent)).toEqual(['Use my camera', 'Share my screen']);
  });

  it('with a mouse on a browser that can share a screen, the screen comes first', () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia: vi.fn() }, configurable: true });
    render(<SharePage />);
    expect(sourceButtons().map(b => b.textContent)).toEqual(['Share my screen', 'Use my camera']);
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
  });

  it('a browser without screen sharing puts the camera first even with a mouse', () => {
    render(<SharePage />);
    expect(sourceButtons().map(b => b.textContent)).toEqual(['Use my camera', 'Share my screen']);
  });

  it('shows the page link, and Copy link writes it to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<SharePage />);
    expect(screen.getByText(SHARE_URL)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHARE_URL));
    expect(await screen.findByText('Link copied')).toBeTruthy();
  });

  it('a failed copy says so', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    render(<SharePage />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText(/Could not copy: denied/)).toBeTruthy();
  });

  it('Share uses the system share sheet when the browser has one', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    render(<SharePage />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: SHARE_URL })));
  });

  it('offers no Share or Copy button the browser cannot back', () => {
    render(<SharePage />);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    expect(screen.getByText(SHARE_URL)).toBeTruthy();
  });
});
