// @vitest-environment jsdom
/**
 * Every row with a right-click menu also has a touch "..." (design Rule H4:
 * nothing reachable only by hover -- or by right-click, which iOS never sends
 * from a tap). The two menus must be ONE action list: same labels, same order,
 * same handlers. Checked in both file views, the tree and the columns.
 *
 * Data hooks and the action hook are faked; the views, rows and menus are real.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { ToastProvider } from '../../contexts/ToastContext';
import type { FileTreeNode } from '../../lib/types';

const ROOT: FileTreeNode = {
  name: '', path: '', type: 'directory',
  children: [
    { name: 'scripts', path: 'scripts', type: 'directory' },
    { name: 'package.json', path: 'package.json', type: 'file', size: 10 },
  ],
};
const EMPTY: FileTreeNode = { name: '', path: '', type: 'directory', children: [] };

vi.mock('../../hooks/useFileTree', async (orig) => ({
  ...(await orig<typeof import('../../hooks/useFileTree')>()),
  useFileTree: (p: string) => ({ data: p === '' ? ROOT : EMPTY, isLoading: false, isError: false, refetch: vi.fn() }),
  useFileSearch: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock('../../hooks/useWorkspaces', () => ({ useWorkspace: () => ({ data: undefined }) }));
vi.mock('../../hooks/useFileContent', () => ({ useFileContent: () => ({ data: undefined, error: null }) }));

const calls: string[] = [];
const rec = (name: string) => (arg?: unknown) => {
  calls.push(`${name}:${typeof arg === 'object' && arg ? (arg as { path: string }).path : String(arg)}`);
};
vi.mock('./useFileActions', () => ({
  useFileActions: () => ({
    requestNewFile: rec('newFile'),
    requestNewFolder: rec('newFolder'),
    requestRename: rec('rename'),
    requestDelete: rec('delete'),
    dialog: null,
    closeDialog: () => {},
  }),
}));
vi.mock('../../lib/api/base', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/base')>()),
  triggerDownload: (url: string) => { calls.push(`download:${url}`); },
}));

import FileTreePanel from './FileTreePanel';
import FilesColumnView from './FilesColumnView';

beforeAll(() => {
  // jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => { calls.length = 0; });
afterEach(() => { cleanup(); localStorage.clear(); });

function mount(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
}

const VIEWS = [
  { name: 'tree (FileTreePanel)', rowRole: 'treeitem' as const, ui: () => <FileTreePanel onFileOpen={rec('open')} onOpenTerminalHere={rec('terminal')} /> },
  { name: 'columns (FilesColumnView)', rowRole: 'option' as const, ui: () => <FilesColumnView onOpenInEditor={vi.fn()} /> },
];

for (const view of VIEWS) {
  describe(`row "..." on touch -- ${view.name}`, () => {
    const rowOf = (name: string) => screen.getAllByRole(view.rowRole).find(r => r.dataset.path === name)!;

    /** Labels from the right-click menu; clicking each records its handler call. */
    function contextMenuLabels(path: string): string[] {
      fireEvent.contextMenu(rowOf(path));
      const labels = Array.from(document.querySelectorAll('[data-file-context-menu] button')).map(b => b.textContent!.trim());
      fireEvent.contextMenu(rowOf(path)); // re-open is harmless; close via backdrop
      return labels;
    }

    function overflowTrigger(path: string, name: string) {
      return within(rowOf(path)).getByRole('button', { name: `More actions for ${name}` });
    }

    for (const [path, name] of [['scripts', 'scripts'], ['package.json', 'package.json']] as const) {
      it(`${name}: a named trigger that only a finger sees`, () => {
        mount(view.ui());
        const trigger = overflowTrigger(path, name);
        // Hidden for a mouse (right-click stays its door); shown on touch.
        expect(trigger.closest('[data-row-overflow]')!.getAttribute('class')).toContain('fine:hidden');
      });

      it(`${name}: offers exactly the right-click menu's items, with the same handlers`, () => {
        mount(view.ui());
        const ctxLabels = contextMenuLabels(path);
        expect(ctxLabels.length).toBeGreaterThan(0);
        cleanup(); mount(view.ui());

        fireEvent.click(overflowTrigger(path, name));
        const menu = screen.getByRole('menu', { name: `Actions for ${name}` });
        const overflowLabels = within(menu).getAllByRole('menuitem').map(b => b.textContent!.trim());
        expect(overflowLabels).toEqual(ctxLabels);
        fireEvent.keyDown(menu, { key: 'Escape' });

        for (const label of ctxLabels) {
          calls.length = 0;
          fireEvent.contextMenu(rowOf(path));
          fireEvent.click(within(document.querySelector('[data-file-context-menu]') as HTMLElement).getByRole('button', { name: label }));
          const viaRightClick = [...calls];
          expect(document.querySelector('[data-file-context-menu]')).toBeNull();

          calls.length = 0;
          fireEvent.click(overflowTrigger(path, name));
          fireEvent.click(within(screen.getByRole('menu', { name: `Actions for ${name}` })).getByRole('menuitem', { name: label }));
          expect(calls, label).toEqual(viaRightClick);
          expect(viaRightClick.length, label).toBe(1);
        }
      });

      it(`${name}: using the "..." does not also click the row`, () => {
        mount(view.ui());
        const before = rowOf(path).getAttribute('aria-selected') ?? rowOf(path).getAttribute('aria-expanded');
        fireEvent.click(overflowTrigger(path, name));
        fireEvent.keyDown(screen.getByRole('menu', { name: `Actions for ${name}` }), { key: 'Escape' });
        expect(rowOf(path).getAttribute('aria-selected') ?? rowOf(path).getAttribute('aria-expanded')).toBe(before);
        expect(calls).toEqual([]); // the tree opens a file on a row click
      });
    }
  });
}
