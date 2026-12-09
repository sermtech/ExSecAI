// @vitest-environment jsdom
/**
 * /youtube library rows (design Rule H4): every row action is reachable without
 * hover -- the playlist and video rows used to reveal Refresh / Rename / Delete
 * only on `group-hover`, which a finger never triggers. They now live in one
 * named "..." overflow per row.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { ConfirmContext } from '../../contexts/confirm-context-value';

const api = vi.hoisted(() => ({
  getLibrary: vi.fn(),
  addLibraryPlaylist: vi.fn(),
  addLibraryVideo: vi.fn(),
  renameLibraryPlaylist: vi.fn(),
  deleteLibraryPlaylist: vi.fn(),
  refreshLibraryPlaylist: vi.fn(),
  renameLibraryVideo: vi.fn(),
  deleteLibraryVideo: vi.fn(),
}));
vi.mock('../../lib/api/youtube', () => api);

import LibraryPanel from './LibraryPanel';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const LIB = {
  playlists: [{ id: 'p1', playlistId: 'PL1', title: 'Lectures', label: null, count: 12 }],
  videos: [{ id: 'v1', videoId: 'abc', title: 'A talk', label: null, url: 'u' }],
};

async function mount(confirm = vi.fn().mockResolvedValue(true)) {
  api.getLibrary.mockResolvedValue(LIB);
  const onOpenPlaylist = vi.fn();
  const onOpenVideo = vi.fn();
  const utils = render(
    <ConfirmContext.Provider value={confirm}>
      <LibraryPanel onOpenPlaylist={onOpenPlaylist} onOpenVideo={onOpenVideo} />
    </ConfirmContext.Provider>,
  );
  await screen.findByText('Lectures');
  return { ...utils, onOpenPlaylist, onOpenVideo, confirm };
}

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

describe('LibraryPanel', () => {
  it('reveals nothing on hover only', async () => {
    const { container } = await mount();
    expect(container.innerHTML).not.toMatch(/opacity-0|group-hover:opacity/);
  });

  it('opens a playlist from its row', async () => {
    const { onOpenPlaylist } = await mount();
    fireEvent.click(screen.getByRole('button', { name: /^Lectures\s*12 videos$/ }));
    expect(onOpenPlaylist).toHaveBeenCalledWith(LIB.playlists[0]);
  });

  it('keeps Refresh, Rename and Remove for a playlist in its overflow', async () => {
    const { confirm } = await mount();
    api.refreshLibraryPlaylist.mockResolvedValue({});
    api.deleteLibraryPlaylist.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Lectures' }));
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh' }));
    await waitFor(() => expect(api.refreshLibraryPlaylist).toHaveBeenCalledWith('p1'));

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Lectures' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteLibraryPlaylist).toHaveBeenCalledWith('p1'));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('keeps Rename and Remove for a saved video in its overflow', async () => {
    const { onOpenVideo } = await mount();
    api.deleteLibraryVideo.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: /^A talk$/ }));
    expect(onOpenVideo).toHaveBeenCalledWith(LIB.videos[0]);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for A talk' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteLibraryVideo).toHaveBeenCalledWith('v1'));
  });

  it('URL field is a labelled 16px-on-touch input and the save buttons are 44px on touch', async () => {
    await mount();
    const input = screen.getByRole('textbox', { name: 'Playlist or video URL' });
    expect(input.className).toContain('coarse:text-lead');
    for (const name of ['Save playlist', 'Save video']) {
      expect(screen.getByRole('button', { name }).className).toContain('coarse:min-h-11');
    }
  });
});
