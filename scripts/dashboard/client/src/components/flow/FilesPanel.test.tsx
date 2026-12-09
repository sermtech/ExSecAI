// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

import FilesPanel from './FilesPanel';
import { StaleFileError } from '../../lib/api/automations.around';
import type { AutomationFileEntry } from '../../lib/types';

/**
 * The panel's half of "never overwrite a stale base": the draft remembers the
 * mtime the text was read at, the save sends THAT, and a moved listing mtime
 * disables Save before the click. The api half (the re-check right before the
 * PUT) is in `lib/api/automations.around.test.ts`.
 */

const createMutate = vi.fn();
const createReset = vi.fn();
let createState: { isPending: boolean; error: unknown };
const saveMutate = vi.fn();
const saveReset = vi.fn();
const refetchFile = vi.fn();
const refetchList = vi.fn();
const listCalls: string[] = [];
let lists: Record<string, { isLoading?: boolean; error?: unknown; data?: AutomationFileEntry[] }>;
let file: { isLoading: boolean; error: unknown; data: { path: string; content: string; mtimeMs: number } | undefined };
let saveState: { isPending: boolean; error: unknown };

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: (_name: string, dir: string) => {
    listCalls.push(dir);
    const l = lists[dir] ?? { data: [] };
    return { isLoading: false, error: null, ...l, refetch: refetchList };
  },
  useAutomationFileText: (_name: string, path: string | null) => (path ? { ...file, refetch: refetchFile } : { isLoading: false, error: null, data: undefined, refetch: refetchFile }),
  useCreateAutomationFile: () => ({ mutate: createMutate, reset: createReset, isPending: createState.isPending, error: createState.error }),
  useSaveAutomationFile: () => ({ mutate: saveMutate, reset: saveReset, isPending: saveState.isPending, error: saveState.error }),
}));

beforeEach(() => {
  createMutate.mockReset();
  createReset.mockReset();
  createState = { isPending: false, error: null };
  saveMutate.mockReset();
  saveReset.mockReset();
  refetchFile.mockReset();
  refetchList.mockReset();
  listCalls.length = 0;
  lists = {
    rules: { data: [{ path: 'rules/important.md', size: 20, mtimeMs: 100 }, { path: 'rules/voice.md', size: 5, mtimeMs: 200 }] },
    templates: { data: [] },
    data: { data: [{ path: 'data/clients.csv', size: 40, mtimeMs: 300 }] },
  };
  file = { isLoading: false, error: null, data: { path: 'rules/important.md', content: 'boss: yes', mtimeMs: 100 } };
  saveState = { isPending: false, error: null };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const text = () => screen.getByLabelText('file text') as HTMLTextAreaElement;
const openImportant = () => fireEvent.click(screen.getByRole('button', { name: 'rules/important.md' }));
const type = (v: string) => fireEvent.change(text(), { target: { value: v } });
const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('listing', () => {
  it('lists the folder and says when it is empty', () => {
    render(<FilesPanel name="inbox" />);
    expect(screen.getByRole('button', { name: 'rules/voice.md' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'templates/' }));
    expect(screen.getByText('No files in templates/ yet.')).toBeTruthy();
  });

  it('switches folders across all three', () => {
    render(<FilesPanel name="inbox" />);
    fireEvent.click(screen.getByRole('tab', { name: 'data/' }));
    expect(screen.getByRole('button', { name: 'data/clients.csv' })).toBeTruthy();
    expect(listCalls).toContain('data');
  });

  it('loading and error are not "empty"', () => {
    lists.rules = { isLoading: true };
    const a = render(<FilesPanel name="inbox" />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading files/);
    a.unmount();

    lists.rules = { error: new Error('403: outside the folder') };
    render(<FilesPanel name="inbox" />);
    expect(screen.getByRole('alert').textContent).toMatch(/outside the folder/);
    expect(screen.queryByText(/No files in/)).toBeNull();
  });
});

describe('opening a file', () => {
  it('shows its text, and Save starts disabled', () => {
    render(<FilesPanel name="inbox" />);
    openImportant();
    expect(text().value).toBe('boss: yes');
    expect(saveButton().disabled).toBe(true);
  });

  it('reports a failed read by name', () => {
    file = { isLoading: false, error: new Error('did not answer { content: string }'), data: undefined };
    render(<FilesPanel name="inbox" />);
    openImportant();
    expect(screen.getByRole('alert').textContent).toMatch(/Could not read rules\/important\.md/);
  });

  it('does not open a file over the size cap', () => {
    lists.rules = { data: [{ path: 'rules/huge.md', size: 600 * 1024, mtimeMs: 1 }] };
    render(<FilesPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'rules/huge.md' }));
    expect(screen.getByText(/larger than 512 KB/)).toBeTruthy();
    expect(screen.queryByLabelText('file text')).toBeNull();
  });
});

describe('saving', () => {
  it('sends the path, the text, and the mtime the file was READ at', () => {
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('boss: yes\nclient: vip');
    expect(screen.getByText(/rules\/important\.md \(unsaved\)/)).toBeTruthy();
    fireEvent.click(saveButton());
    expect(saveMutate.mock.calls[0][0]).toEqual({
      name: 'inbox', path: 'rules/important.md', content: 'boss: yes\nclient: vip', baseMtimeMs: 100,
    });
  });

  it('keeps the ORIGINAL base across further keystrokes, even if the listing has moved on', () => {
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('one');
    // The file was edited elsewhere: the listing refetched and shows a newer mtime.
    lists.rules = { data: [{ path: 'rules/important.md', size: 3, mtimeMs: 999 }, { path: 'rules/voice.md', size: 5, mtimeMs: 200 }] };
    type('two');
    expect(saveButton().disabled).toBe(true);
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('takes the base from the READ, not from the listing at the first keystroke', () => {
    // The file changed elsewhere after it was opened but BEFORE the first edit. A base taken from the
    // listing now would equal the listing and wave the stale edit through.
    const { rerender } = render(<FilesPanel name="inbox" />);
    openImportant();
    lists.rules = { data: [{ path: 'rules/important.md', size: 3, mtimeMs: 999 }] };
    // The listing refetches on window focus; the panel re-renders with the new mtime before anyone types.
    rerender(<FilesPanel name="inbox" />);
    type('mine');
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/changed on disk since you opened it/)).toBeTruthy();
  });

  it('REFUSES to save when the listing mtime moved past the draft base, and says why before any click', () => {
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('edited');
    lists.rules = { data: [{ path: 'rules/important.md', size: 6, mtimeMs: 555 }] };
    // Force a re-render with the moved listing.
    type('edited again');
    expect(screen.getByText(/changed on disk since you opened it/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
  });

  it('shows the api\'s stale refusal as a warning, not as a generic failure', () => {
    saveState = { isPending: false, error: new StaleFileError('rules/important.md') };
    render(<FilesPanel name="inbox" />);
    openImportant();
    expect(screen.getByText(/changed on disk since you opened it/)).toBeTruthy();
    // Not duplicated as a red "Could not save".
    expect(screen.queryByText(/Could not save/)).toBeNull();
  });

  it('shows any other failed save as an error in the server\'s words', () => {
    saveState = { isPending: false, error: new Error('413: file too large') };
    render(<FilesPanel name="inbox" />);
    openImportant();
    expect(screen.getByRole('alert').textContent).toMatch(/Could not save: 413: file too large/);
  });

  it('Reload discards the draft and asks for the file again', () => {
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('changed');
    fireEvent.click(screen.getByRole('button', { name: 'reload the file from disk' }));
    expect(text().value).toBe('boss: yes');
    expect(refetchFile).toHaveBeenCalledTimes(1);
    expect(refetchList).toHaveBeenCalledTimes(1);
    expect(saveReset).toHaveBeenCalled();
  });
});

describe('unsaved text is never thrown away without asking', () => {
  it('switching file asks, and staying keeps the draft', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('draft');
    fireEvent.click(screen.getByRole('button', { name: 'rules/voice.md' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(text().value).toBe('draft');
  });

  it('switching folder asks too, and agreeing drops the draft', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<FilesPanel name="inbox" />);
    openImportant();
    type('draft');
    fireEvent.click(screen.getByRole('tab', { name: 'data/' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('file text')).toBeNull();
  });

  it('does not ask when nothing was edited', () => {
    const confirm = vi.spyOn(window, 'confirm');
    render(<FilesPanel name="inbox" />);
    openImportant();
    fireEvent.click(screen.getByRole('tab', { name: 'data/' }));
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('New file', () => {
  const nameBox = () => screen.getByLabelText('new file name') as HTMLInputElement;
  const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
  const begin = () => fireEvent.click(screen.getByRole('button', { name: 'New file' }));

  it('creates the file in the CURRENT folder tab, and the folder is part of the path', () => {
    render(<FilesPanel name="inbox" />);
    fireEvent.click(screen.getByRole('tab', { name: 'templates/' }));
    begin();
    fireEvent.change(nameBox(), { target: { value: 'mail.md' } });
    fireEvent.click(create());
    expect(createMutate.mock.calls[0][0]).toEqual({ name: 'inbox', path: 'templates/mail.md' });
  });

  it('gives the name box its own full-width row and a short placeholder that names the folder', () => {
    render(<FilesPanel name="inbox" />);
    begin();
    expect(nameBox().placeholder).toBe('voice.md');
    expect(screen.getByText('New file in rules/')).toBeTruthy();
    // Sharing a row with Create and Cancel left the box narrow in a 260px column.
    expect(nameBox().parentElement?.className).not.toContain('flex items-center');
  });

  it('will not create a name the server would refuse, and says why', () => {
    render(<FilesPanel name="inbox" />);
    begin();
    fireEvent.change(nameBox(), { target: { value: 'graph.json' } });
    expect(create().disabled).toBe(true);
    expect(screen.getByText(/wiring/)).toBeTruthy();
    fireEvent.change(nameBox(), { target: { value: 'notes' } });
    expect(create().disabled).toBe(true);
    expect(screen.getByText(/Only text files/)).toBeTruthy();
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('refuses a name that is already in the folder', () => {
    render(<FilesPanel name="inbox" />);
    begin();
    fireEvent.change(nameBox(), { target: { value: 'voice.md' } });
    expect(create().disabled).toBe(true);
    expect(screen.getByText(/already exists/)).toBeTruthy();
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('shows a server refusal (a race the listing could not see) as an error', () => {
    createState = { isPending: false, error: new Error('409: "rules/x.md" already exists. Nothing was written.') };
    render(<FilesPanel name="inbox" />);
    begin();
    expect(screen.getByRole('alert').textContent).toMatch(/Could not create: 409.*already exists/);
  });

  it('opens the new file for editing once it is created', () => {
    createMutate.mockImplementation((_v, opts) => opts.onSuccess({ path: 'rules/fresh.md' }));
    file = { isLoading: false, error: null, data: { path: 'rules/fresh.md', content: '', mtimeMs: 7 } };
    render(<FilesPanel name="inbox" />);
    begin();
    fireEvent.change(nameBox(), { target: { value: 'fresh.md' } });
    fireEvent.click(create());
    expect(text().value).toBe('');
  });
});
