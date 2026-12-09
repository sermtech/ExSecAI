// @vitest-environment jsdom
/**
 * Touch sizing for the Settings "Memory & Indexing" card (design rule H2):
 * the auto-sync toggle and Sync now are 44px on a finger, unchanged with a
 * mouse, and still call the same API.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  fetchMemorySyncStatus: vi.fn(),
  triggerMemorySync: vi.fn(),
  toggleMemoryAutoSync: vi.fn(),
}));
vi.mock('../lib/api', () => api);

import { MemorySyncSection, MemorySyncBadge } from './MemorySyncControl';

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

function renderSection() {
  api.fetchMemorySyncStatus.mockResolvedValue({
    autoSyncEnabled: true, syncing: false, watcherActive: true, lastSyncCompletedAt: 0, filesIndexed: 3,
  });
  api.triggerMemorySync.mockResolvedValue({});
  api.toggleMemoryAutoSync.mockResolvedValue({});
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemorySyncSection /></QueryClientProvider>);
}

describe('MemorySyncSection', () => {
  it('auto-sync toggle is 44x44 on touch and keeps its name', async () => {
    renderSection();
    const toggle = await screen.findByRole('button', { name: 'Disable auto-sync' });
    expect(cls(toggle)).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11']));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.toggleMemoryAutoSync).toHaveBeenCalledWith(false));
  });

  it('Sync now keeps h-9 for a mouse, is 44px on touch, and triggers a sync', async () => {
    renderSection();
    const sync = await screen.findByRole('button', { name: 'Sync now' });
    expect(cls(sync)).toEqual(expect.arrayContaining(['h-9', 'coarse:min-h-11']));
    fireEvent.click(sync);
    await waitFor(() => expect(api.triggerMemorySync).toHaveBeenCalledTimes(1));
  });
});

describe('MemorySyncBadge (the /memory header)', () => {
  function renderBadge() {
    api.fetchMemorySyncStatus.mockResolvedValue({
      autoSyncEnabled: true, syncing: false, watcherActive: true, lastSyncCompletedAt: 0, filesIndexed: 3,
    });
    api.triggerMemorySync.mockResolvedValue({});
    api.toggleMemoryAutoSync.mockResolvedValue({});
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={qc}><MemorySyncBadge /></QueryClientProvider>);
  }

  it('auto-sync toggle is at least 24px for a mouse, 44px on touch, and says its state', async () => {
    renderBadge();
    const toggle = await screen.findByRole('switch', { name: /Auto-sync/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(cls(toggle)).toEqual(expect.arrayContaining(['min-h-6', 'coarse:min-h-11']));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.toggleMemoryAutoSync).toHaveBeenCalledWith(false));
  });

  it('Sync now is a Button: 28px for a mouse, 44px on touch', async () => {
    renderBadge();
    const sync = await screen.findByRole('button', { name: 'Sync now' });
    expect(cls(sync)).toEqual(expect.arrayContaining(['h-7', 'coarse:min-h-11']));
    fireEvent.click(sync);
    await waitFor(() => expect(api.triggerMemorySync).toHaveBeenCalledTimes(1));
  });
});
