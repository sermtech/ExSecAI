// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ChatVersesSetting } from '../../lib/types';
import type { VerseCatalog } from '../../lib/api/verses';

const s: { value: ChatVersesSetting | undefined; set: ReturnType<typeof vi.fn> } = { value: undefined, set: vi.fn() };
vi.mock('../../hooks/useSettings', () => ({ useChatVersesSetting: () => ({ value: s.value, set: s.set }) }));
const CATALOG: VerseCatalog = {
  books: [{ code: 'JOB', name: 'Job' }, { code: 'PSA', name: 'Psalms' }, { code: 'PRO', name: 'Proverbs' }, { code: 'ECC', name: 'Ecclesiastes' }, { code: 'MAT', name: 'Matthew' }],
  translations: [{ id: 'BSB', short: 'BSB', label: 'Berean Standard Bible (BSB)' }, { id: 'eng_kjv', short: 'KJV', label: 'King James Version (KJV)' }],
  presets: [
    { id: 'proverbs-ecclesiastes', label: 'Proverbs and Ecclesiastes', books: ['PRO', 'ECC'] },
    { id: 'psalms-proverbs', label: 'Psalms and Proverbs', books: ['PSA', 'PRO'] },
  ],
};
const c: { data: VerseCatalog | undefined } = { data: CATALOG };
vi.mock('../../hooks/useVerseCatalog', () => ({ useVerseCatalog: () => ({ data: c.data }) }));
import { ChatVersesSettings } from './ChatVersesSettings';

const ON: ChatVersesSetting = { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' };
beforeEach(() => { s.value = ON; s.set = vi.fn(); c.data = CATALOG; });
afterEach(() => cleanup());

describe('Settings > Chat > Bible verse', () => {
  it('the switch turns verses off, keeping the books and translation', () => {
    render(<ChatVersesSettings />);
    fireEvent.click(screen.getByRole('switch', { name: /Bible verse in new chats/ }));
    expect(s.set).toHaveBeenCalledWith({ ...ON, enabled: false });
  });

  it('shows the matching preset, and picking another preset sets its books', () => {
    render(<ChatVersesSettings />);
    const preset = screen.getByRole('combobox', { name: 'Books' }) as HTMLSelectElement;
    expect(preset.value).toBe('proverbs-ecclesiastes');
    fireEvent.change(preset, { target: { value: 'psalms-proverbs' } });
    expect(s.set).toHaveBeenCalledWith({ ...ON, books: ['PSA', 'PRO'] });
  });

  it('ticking a book adds it, in canon order, and the preset then reads Custom', () => {
    const { rerender } = render(<ChatVersesSettings />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Job' }));
    expect(s.set).toHaveBeenCalledWith({ ...ON, books: ['JOB', 'PRO', 'ECC'] });
    s.value = { ...ON, books: ['JOB', 'PRO', 'ECC'] };
    rerender(<ChatVersesSettings />);
    expect((screen.getByRole('combobox', { name: 'Books' }) as HTMLSelectElement).value).toBe('custom');
  });

  it('the last ticked book cannot be unticked (the server refuses an empty list)', () => {
    s.value = { ...ON, books: ['PRO'] };
    render(<ChatVersesSettings />);
    expect((screen.getByRole('checkbox', { name: 'Proverbs' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('the translation select lists the catalog and saves the id', () => {
    render(<ChatVersesSettings />);
    const t = screen.getByRole('combobox', { name: 'Translation' }) as HTMLSelectElement;
    expect([...t.options].map((o) => o.textContent)).toEqual(['Berean Standard Bible (BSB)', 'King James Version (KJV)']);
    fireEvent.change(t, { target: { value: 'eng_kjv' } });
    expect(s.set).toHaveBeenCalledWith({ ...ON, translation: 'eng_kjv' });
  });

  it('with verses off, the books and translation are shown but disabled', () => {
    s.value = { ...ON, enabled: false };
    render(<ChatVersesSettings />);
    expect((screen.getByRole('combobox', { name: 'Translation' }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Job' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('shows a loading placeholder until the setting and the catalog arrive', () => {
    c.data = undefined;
    render(<ChatVersesSettings />);
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
