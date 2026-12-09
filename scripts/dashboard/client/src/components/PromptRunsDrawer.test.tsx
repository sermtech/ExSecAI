// @vitest-environment jsdom
/**
 * Prompt runs drawer (calm fixes, 2026-10-27):
 * - LIBA-07: it renders on document.body, so its `fixed inset-0` scrim covers
 *   the whole viewport instead of an ancestor's box (16px stayed clickable).
 * - LIBA-23: "Explorer" is not offered while there are no runs to reveal.
 * - LIBA-22: on a phone the run list comes first and fills the drawer; a
 *   picked file replaces it, with a way back. No half-empty "Select a file" pane.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { Prompt } from '../lib/types';

const api = vi.hoisted(() => ({
  getPromptRuns: vi.fn(),
  getPromptRunFile: vi.fn(),
}));
vi.mock('../lib/api/prompts', () => api);
vi.mock('./RevealButton', () => ({ default: () => <button type="button">Explorer</button> }));
vi.mock('./markdown/MarkdownView', () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));

import PromptRunsDrawer from './PromptRunsDrawer';

const PROMPT: Prompt = { id: 'p1', title: 'Standup', text: 'x', folder: 'General', tags: [], variables: [], createdAt: '', updatedAt: '' };
const RUNS = [{ date: '2026-10-26', files: [{ name: 'out.md', size: 12 }] }];

function renderDrawer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <div data-testid="host">
        <PromptRunsDrawer prompt={PROMPT} open onClose={vi.fn()} />
      </div>
    </QueryClientProvider>,
  );
}

beforeEach(() => { api.getPromptRuns.mockReset(); api.getPromptRunFile.mockReset(); });
afterEach(cleanup);

describe('PromptRunsDrawer', () => {
  beforeEach(() => installMatchMedia(false));

  it('renders on document.body, outside its host', async () => {
    api.getPromptRuns.mockResolvedValue(RUNS);
    renderDrawer();
    const dialog = await screen.findByRole('dialog', { name: 'Standup' });
    expect(screen.getByTestId('host').contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
  });

  it('offers Explorer only when there are runs', async () => {
    api.getPromptRuns.mockResolvedValue([]);
    renderDrawer();
    await screen.findByText(/No recorded runs/);
    expect(screen.queryByRole('button', { name: 'Explorer' })).toBeNull();
  });

  it('offers Explorer when runs exist', async () => {
    api.getPromptRuns.mockResolvedValue(RUNS);
    renderDrawer();
    await screen.findByText('2026-10-26');
    expect(screen.getByRole('button', { name: 'Explorer' })).toBeTruthy();
  });
});

describe('PromptRunsDrawer on a phone', () => {
  beforeEach(() => installMatchMedia(true));

  it('shows the list alone, then the picked file alone with a way back', async () => {
    api.getPromptRuns.mockResolvedValue(RUNS);
    api.getPromptRunFile.mockResolvedValue('hello file');
    renderDrawer();
    fireEvent.click(await screen.findByText('2026-10-26'));
    expect(screen.queryByText(/Select a file/)).toBeNull();
    fireEvent.click(screen.getByText('out.md'));
    await waitFor(() => expect(screen.getByText('hello file')).toBeTruthy());
    expect(screen.queryByText('2026-10-26')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to runs' }));
    expect(screen.getByText('2026-10-26')).toBeTruthy();
    expect(screen.queryByText('hello file')).toBeNull();
  });
});
