// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatVersesSetting } from '../../lib/types';

const s: { value: ChatVersesSetting | undefined } = { value: undefined };
vi.mock('../../hooks/useSettings', () => ({ useChatVersesSetting: () => ({ value: s.value, set: vi.fn() }) }));
const fetchRandomVerse = vi.fn();
vi.mock('../../lib/api/verses', () => ({ fetchRandomVerse: (...a: unknown[]) => fetchRandomVerse(...a) }));
import VerseOfTheMoment from './VerseOfTheMoment';

const ON: ChatVersesSetting = { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' };
const V1 = { text: 'Trust in the LORD with all your heart.', reference: 'Proverbs 3:5', translation: 'BSB' };
const V2 = { text: 'To everything there is a season.', reference: 'Ecclesiastes 3:1', translation: 'BSB' };

function view() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => <QueryClientProvider client={qc}><VerseOfTheMoment /></QueryClientProvider>;
  const r = render(ui());
  return { ...r, again: () => r.rerender(ui()) };
}

beforeEach(() => { s.value = ON; fetchRandomVerse.mockReset(); });
afterEach(() => cleanup());

describe('VerseOfTheMoment', () => {
  it('shows the verse and its reference with the translation, asking for the chosen books', async () => {
    fetchRandomVerse.mockResolvedValue(V1);
    view();
    expect(await screen.findByText(V1.text)).toBeTruthy();
    expect(screen.getByText('Proverbs 3:5, BSB')).toBeTruthy();
    expect(fetchRandomVerse).toHaveBeenCalledWith({ books: ['PRO', 'ECC'], translation: 'BSB' });
  });

  it('renders nothing while the verse is loading', () => {
    fetchRandomVerse.mockReturnValue(new Promise(() => {}));
    const { container } = view();
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the source fails -- no error text', async () => {
    fetchRandomVerse.mockRejectedValue(new Error('502 bible.helloao.org answered 503'));
    const { container } = view();
    await waitFor(() => expect(fetchRandomVerse).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });

  it('renders nothing and fetches nothing when verses are off or the setting is not loaded', () => {
    s.value = { ...ON, enabled: false };
    const off = view();
    expect(off.container.textContent).toBe('');
    cleanup();
    s.value = undefined;
    const unloaded = view();
    expect(unloaded.container.textContent).toBe('');
    expect(fetchRandomVerse).not.toHaveBeenCalled();
  });

  it('keeps its verse across re-renders (one fetch per mount)', async () => {
    fetchRandomVerse.mockResolvedValueOnce(V1).mockResolvedValueOnce(V2);
    const { again } = view();
    await screen.findByText(V1.text);
    again();
    again();
    expect(screen.getByText(V1.text)).toBeTruthy();
    expect(fetchRandomVerse).toHaveBeenCalledTimes(1);
  });

  it('"Another verse" fetches a new one, and is 44px on touch', async () => {
    fetchRandomVerse.mockResolvedValueOnce(V1).mockResolvedValueOnce(V2);
    view();
    await screen.findByText(V1.text);
    const button = screen.getByRole('button', { name: 'Another verse' });
    // WebKit hit-tests the ROUNDED shape: without the square before: layer the
    // phone gate's corner probe falls through to the parent (gate:phone, 2026-10-29).
    const t = (button.getAttribute('class') ?? '').split(/\s+/);
    for (const c of ['coarse:min-h-11', 'coarse:min-w-11', 'before:-inset-px']) expect(t).toContain(c);
    fireEvent.click(button);
    expect(await screen.findByText(V2.text)).toBeTruthy();
    expect(fetchRandomVerse).toHaveBeenCalledTimes(2);
  });
});
