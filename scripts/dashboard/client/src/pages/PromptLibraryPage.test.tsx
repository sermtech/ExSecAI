// @vitest-environment jsdom
/**
 * /prompts page wiring (calm fixes, 2026-10-27):
 * - LIBA-01: the phone Filters sheet keeps its title and Done in a header that
 *   stays put while the folder list scrolls (BottomSheet scrolls its body).
 * - LIBA-23: the delete confirm names the prompt it deletes.
 * - CROSS-17: the desktop folder/tag sidebar is open unless the user closed it.
 * - Copy (2026-10-29): success is said only after the clipboard took the text;
 *   a plain-http origin or a refused write says why instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { ConfirmContext, type ConfirmFn } from '../contexts/confirm-context-value';
import type { Prompt } from '../lib/types';

const h = vi.hoisted(() => {
  const mut = () => ({ mutate: vi.fn(), isPending: false });
  const prompts = [
    { id: 'p1', title: 'Standup', text: 'Summarise yesterday', folder: 'Work', tags: ['daily'], variables: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
    { id: 'p2', title: 'Lecture notes', text: 'Outline', folder: 'Church', tags: [], variables: [], createdAt: '2026-10-02T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z' },
  ];
  return { mut, prompts, deleteMut: mut(), showToast: vi.fn(), writeClipboardText: vi.fn() };
});
const deleteMut = h.deleteMut;
vi.mock('../hooks/usePrompts', () => ({
  usePrompts: () => ({ data: h.prompts, isLoading: false }),
  useCreatePrompt: h.mut, useUpdatePrompt: h.mut, useDeletePrompt: () => h.deleteMut,
  useSchedulePrompt: h.mut, useUnschedulePrompt: h.mut, useMarkPromptUsed: h.mut, useTogglePromptSchedule: h.mut,
}));
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: vi.fn(), destination: null }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: h.showToast }) }));
vi.mock('../lib/clipboard', () => ({ writeClipboardText: h.writeClipboardText }));
const showChatNotice = vi.fn();
vi.mock('../lib/chat-notice', () => ({ showChatNotice: (...a: unknown[]) => showChatNotice(...a) }));
vi.mock('../hooks/useRunPrompt', () => ({ useRunPrompt: () => vi.fn() }));
vi.mock('../hooks/useKeyboardNav', () => ({ useKeyboardNav: () => ({ highlightedIndex: -1 }) }));
vi.mock('../components/PromptEditorModal', () => ({ default: () => null }));
vi.mock('../components/PromptRunsDrawer', () => ({ default: () => null }));
// The row is PromptCard's own test; here it only needs to reach onDelete and onCopy.
vi.mock('../components/prompts/PromptCard', () => ({
  default: ({ prompt, onDelete, onCopy, onCompose, compact }: { prompt: Prompt; onDelete: () => void; onCopy: () => void; onCompose: () => void; compact?: boolean }) => (
    <div data-testid="row" data-compact={String(!!compact)}>
      <button type="button" onClick={onDelete}>Delete {prompt.title}</button>
      <button type="button" onClick={onCompose}>Compose {prompt.title}</button>
      <button type="button" onClick={onCopy}>Copy {prompt.title}</button>
    </div>
  ),
}));

import PromptLibraryPage from './PromptLibraryPage';

const confirm = vi.fn<ConfirmFn>();
const renderPage = () => render(
  <ConfirmContext.Provider value={confirm}><PromptLibraryPage /></ConfirmContext.Provider>,
);

beforeEach(() => {
  localStorage.clear(); confirm.mockReset(); deleteMut.mutate.mockReset();
  h.showToast.mockReset(); h.writeClipboardText.mockReset();
});
afterEach(cleanup);

describe('PromptLibraryPage on a phone', () => {
  beforeEach(() => installMatchMedia(true));

  it('the Filters sheet keeps its title and Done outside the scrolling body, and Done closes it', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const sheet = screen.getByRole('dialog', { name: 'Filter prompts' });
    const body = within(sheet).getByTestId('bottom-sheet-body');
    const done = within(sheet).getByRole('button', { name: 'Done' });
    expect(body.contains(done)).toBe(false);
    expect(body.contains(within(sheet).getByRole('heading', { name: 'Filters' }))).toBe(false);
    // The folders are what scrolls.
    expect(body.contains(within(sheet).getByRole('button', { name: 'Work' }))).toBe(true);
    fireEvent.click(done);
    expect(screen.queryByRole('dialog', { name: 'Filter prompts' })).toBeNull();
  });

  it('rows are rendered compact', () => {
    renderPage();
    expect(screen.getAllByTestId('row').every((r) => r.dataset.compact === 'true')).toBe(true);
  });
});

describe('PromptLibraryPage on a desktop', () => {
  beforeEach(() => installMatchMedia(false));

  it('the delete confirm names the prompt', async () => {
    confirm.mockResolvedValue(false);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Standup' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0].title).toBe('Delete "Standup"?');
    expect(deleteMut.mutate).not.toHaveBeenCalled();
  });

  it('the folder sidebar is open by default', () => {
    renderPage();
    expect(screen.getByRole('complementary', { name: 'Folders and tags' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse sidebar' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('a closed sidebar stays closed on the next visit', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    cleanup();
    renderPage();
    expect(screen.queryByRole('complementary', { name: 'Folders and tags' })).toBeNull();
  });
});

describe('PromptLibraryPage Add to composer', () => {
  beforeEach(() => installMatchMedia(false));

  // The words land in the chat, which opens: say so on the chat's notice line
  // (lib/chat-notice), never a toast over the chat header (2026-11-09).
  it('says "Added to chat input" on the chat notice line, not in a toast', () => {
    showChatNotice.mockClear();
    h.showToast.mockClear();
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Compose Standup' }));
    expect(showChatNotice).toHaveBeenCalledWith('success', 'Added to chat input');
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('PromptLibraryPage Copy', () => {
  beforeEach(() => installMatchMedia(false));

  it('says Copied only after the clipboard took the full text', async () => {
    let resolve!: (o: string) => void;
    h.writeClipboardText.mockReturnValue(new Promise((r) => { resolve = r; }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Standup' }));
    expect(h.writeClipboardText).toHaveBeenCalledWith('Summarise yesterday');
    expect(h.showToast).not.toHaveBeenCalled();
    resolve('ok');
    await waitFor(() => expect(h.showToast).toHaveBeenCalledWith('success', 'Copied to clipboard'));
  });

  it('on a plain-http address it says to open the https one, never Copied', async () => {
    h.writeClipboardText.mockResolvedValue('absent');
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Standup' }));
    await waitFor(() => expect(h.showToast).toHaveBeenCalledTimes(1));
    expect(h.showToast.mock.calls[0][0]).toBe('error');
    expect(h.showToast.mock.calls[0][1]).toMatch(/https/);
  });

  it('a refused write is an error, never Copied', async () => {
    h.writeClipboardText.mockResolvedValue('refused');
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Standup' }));
    await waitFor(() => expect(h.showToast).toHaveBeenCalledTimes(1));
    expect(h.showToast.mock.calls[0][0]).toBe('error');
    expect(h.showToast.mock.calls[0][1]).toMatch(/refused/);
  });
});
