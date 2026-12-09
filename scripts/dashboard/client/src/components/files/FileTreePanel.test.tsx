// @vitest-environment jsdom
/**
 * FileTreePanel: the folder context menu's OPTIONAL "Open terminal here", and
 * the absolute path a workspace tree puts on its drags
 * (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md, Phase B).
 *
 * The tree's data and the workspace record are faked at their hooks; the panel,
 * its rows and its menu are real.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../../contexts/ToastContext';
import type { FileTreeNode } from '../../lib/types';
import { FILE_DRAG_MIME } from './dragPayload';

const ROOT: FileTreeNode = {
  name: '', path: '', type: 'directory',
  children: [
    { name: 'scripts', path: 'scripts', type: 'directory' },
    { name: 'package.json', path: 'package.json', type: 'file' },
  ],
};

vi.mock('../../hooks/useFileTree', async (orig) => ({
  ...(await orig<typeof import('../../hooks/useFileTree')>()),
  useFileTree: () => ({ data: ROOT, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('../../hooks/useWorkspaces', () => ({
  useWorkspace: (id: string | undefined) => ({ data: id ? { id, directory: 'E:\\PROJECTS\\app' } : undefined }),
}));

import FileTreePanel from './FileTreePanel';

afterEach(() => { cleanup(); localStorage.clear(); });

function mount(props: Partial<React.ComponentProps<typeof FileTreePanel>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <FileTreePanel onFileOpen={vi.fn()} {...props} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const rowOf = (name: string) => screen.getAllByRole('treeitem').find(r => r.dataset.name === name)!;

describe('"Open terminal here"', () => {
  it('is offered on a folder, and names that folder project-relative', () => {
    const onOpenTerminalHere = vi.fn();
    mount({ workspaceId: 'ws-1', onOpenTerminalHere });
    fireEvent.contextMenu(rowOf('scripts'));
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal here' }));
    expect(onOpenTerminalHere).toHaveBeenCalledWith('scripts');
    expect(screen.queryByRole('button', { name: 'Open terminal here' })).toBeNull();
  });

  it('is not offered on a file', () => {
    mount({ workspaceId: 'ws-1', onOpenTerminalHere: vi.fn() });
    fireEvent.contextMenu(rowOf('package.json'));
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open terminal here' })).toBeNull();
  });

  it('is absent when the caller does not ask for it (chat side pane, IDE, Files page)', () => {
    mount({ workspaceId: 'ws-1' });
    fireEvent.contextMenu(rowOf('scripts'));
    expect(screen.getByRole('button', { name: 'Download as zip' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open terminal here' })).toBeNull();
  });
});

describe('drag payload', () => {
  function dragStart(name: string) {
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), effectAllowed: '' };
    fireEvent.dragStart(rowOf(name), { dataTransfer });
    return JSON.parse(data.get(FILE_DRAG_MIME)!);
  }

  it('a workspace tree carries the ABSOLUTE path beside the relative one', () => {
    mount({ workspaceId: 'ws-1' });
    expect(dragStart('package.json')).toEqual({
      scope: 'workspace', workspaceId: 'ws-1', path: 'package.json', name: 'package.json', type: 'file',
      absolutePath: 'E:\\PROJECTS\\app\\package.json',
    });
  });

  it('the project tree carries none (the client does not know the data root on disk)', () => {
    mount();
    expect(dragStart('scripts')).toEqual({ scope: 'project', path: 'scripts', name: 'scripts', type: 'directory' });
  });
});

describe('toolbar on a finger (design Rule H2)', () => {
  const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

  beforeAll(() => {
    // jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
    window.matchMedia = ((query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  it('every toolbar control is 32px for a mouse and 44px on a finger', () => {
    mount({ onCollapse: vi.fn() });
    for (const name of ['Hide files panel', 'Sort files', 'Upload files', 'New file', 'New folder', 'Toggle hidden files', 'Refresh']) {
      expect(cls(screen.getByRole('button', { name }))).toEqual(expect.arrayContaining(['min-h-[32px]', 'coarse:min-h-11', 'coarse:min-w-11']));
    }
  });

  it('folds New file, New folder, dotfiles and Refresh into one "..." on touch, keeping them inline for a mouse', () => {
    mount();
    for (const name of ['New file', 'New folder', 'Toggle hidden files', 'Refresh']) {
      // Folded on a finger AND on a narrow toolbar with a mouse (CODE-08).
      expect(cls(screen.getByRole('button', { name }))).toEqual(expect.arrayContaining(['coarse:hidden', '@max-[26rem]:hidden']));
    }
    const more = screen.getByRole('button', { name: 'More actions for files' });
    expect(cls(more.closest('[data-touch-overflow]')!)).toEqual(expect.arrayContaining(['hidden', 'coarse:flex', '@max-[26rem]:flex']));
    fireEvent.click(more);
    expect(screen.getAllByRole('menuitem').map(i => i.textContent?.trim())).toEqual(['New file', 'New folder', 'Show dotfiles', 'Open in Explorer', 'Refresh']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(screen.getByRole('dialog', { name: 'New folder' })).toBeTruthy();
  });

  it('the collapse button pulls left into the padding for a mouse only', () => {
    // On a finger the toolbar pads 4px, so the mouse's -6px pull put the
    // button at x=-2 on a phone (measured): its left edge left the panel.
    mount({ onCollapse: vi.fn() });
    expect(cls(screen.getByRole('button', { name: 'Hide files panel' }))).toEqual(expect.arrayContaining(['-ml-1.5', 'coarse:ml-0']));
  });

  it('tree rows keep chat-navigator density on a finger (owner, 2026-10-22)', () => {
    mount();
    const row = rowOf('scripts');
    expect(row.getAttribute('data-touch-dense')).toBe('file-tree');
    expect(cls(row)).toContain('py-[5px]');
    expect(cls(row)).not.toContain('coarse:min-h-11');
    // The row's touch "..." is the dense trigger, not a 44px IconButton.
    expect(cls(screen.getByRole('button', { name: 'More actions for scripts' }))).not.toContain('coarse:min-h-11');
  });
});

const reveal = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('../../lib/api/system', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/system')>()),
  revealPath: reveal,
}));

describe('toolbar overflow (CODE-08)', () => {
  /**
   * A narrow panel (the /files tree is ~290px, the workspace rail ~260px)
   * scrolled its toolbar sideways with no visible scrollbar, hiding New folder,
   * dotfiles, Open in Explorer and Refresh. Those now fold into the "..." menu
   * by the toolbar's own width (a container query jsdom cannot evaluate), so
   * this pins that the menu carries every one of them and that they work.
   */
  it('the "..." menu holds every action the narrow row drops, Open in Explorer included', () => {
    mount({ workspaceId: 'ws-1' });
    fireEvent.click(screen.getByRole('button', { name: /More actions for files/i }));
    for (const name of [/New file/, /New folder/, /dotfiles/, /Open in Explorer/, /Refresh/]) {
      expect(screen.getByRole('menuitem', { name })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('menuitem', { name: /Open in Explorer/ }));
    expect(reveal).toHaveBeenCalledWith('/workspaces/ws-1/files/reveal', '');
  });
});
