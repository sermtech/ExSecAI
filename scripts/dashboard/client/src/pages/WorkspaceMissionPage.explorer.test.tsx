// @vitest-environment jsdom
/**
 * The workspace explorer (left file rail, right Changes panel, editor modal,
 * Ctrl+P palette) is ONE instance owned by the page and shared by the Agent and
 * Terminal surfaces (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md,
 * Phase A). Before the lift all four were mounted inside AgentLane, so switching
 * to Terminal unmounted them.
 *
 * The page renders the REAL AgentLane (its chat leaves stubbed exactly as in
 * AgentLane.test.tsx), so "mounted exactly once" also proves AgentLane no longer
 * mounts a second copy. The four explorer pieces are prop-capturing stubs: what
 * is under test is who mounts them and with what state, not their insides.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../contexts/ToastContext';
import {
  installMatchMedia, installResizeObserver, makeQueryClient, makeScreenShare, makeWorkspaceAgentValue,
} from '../test-utils/chat-surface-fixtures';
import type { WorkspaceAgentSocketValue } from '../components/workspace/workspace-agent-context-value';
import type { ComposerScreenShare } from '../hooks/useComposerScreenShare';
import WorkspaceMissionPage from './WorkspaceMissionPage';

const state = vi.hoisted(() => ({
  agent: null as unknown as WorkspaceAgentSocketValue,
  share: null as unknown as ComposerScreenShare,
  socketMounts: 0,
  mounts: { rail: 0, editor: 0, changes: 0, palette: 0 },
}));

// --- The one workspace-agent socket ----------------------------------------
// The real WorkspaceAgentProvider runs; its socket hook is replaced by one that
// counts how many provider instances mounted it, so a second socket would show.
vi.mock('../hooks/useWorkspaceAgentSocket', async (orig) => {
  const React = await import('react');
  return {
    ...(await orig<typeof import('../hooks/useWorkspaceAgentSocket')>()),
    useWorkspaceAgentSocket: () => {
      React.useEffect(() => { state.socketMounts += 1; }, []);
      return state.agent;
    },
  };
});
vi.mock('../hooks/useComposerScreenShare', async (orig) => ({
  ...(await orig<typeof import('../hooks/useComposerScreenShare')>()),
  useComposerScreenShare: () => state.share,
}));

// --- The four explorer pieces, as stubs that report their props -------------
vi.mock('../components/workspace/AgentLane/AgentFileRail', async () => {
  const React = await import('react');
  const { useWorkspaceFolder } = await import('../components/workspace/workspace-folder-context');
  const { useWorkspaceSurface } = await import('../components/workspace/workspace-surface-context');
  function FileRailStub(p: {
    width: number; onWidthChange: (w: number) => void; onCollapse: () => void;
    onOpenFile: (path: string) => void; onSelectedDirChange?: (dir: string) => void;
  }) {
    React.useEffect(() => { state.mounts.rail += 1; }, []);
    const { selectedDir } = useWorkspaceFolder();
    const { showTerminal } = useWorkspaceSurface();
    return (
      <div data-testid="file-rail" data-width={String(p.width)} data-dir={selectedDir}>
        <button type="button" onClick={() => p.onWidthChange(333)}>rail-resize</button>
        <button type="button" onClick={() => p.onSelectedDirChange?.('src')}>rail-select-src</button>
        <button type="button" onClick={() => p.onOpenFile('src/app.ts')}>rail-open-file</button>
        <button type="button" onClick={() => showTerminal('t-2')}>rail-show-t2</button>
      </div>
    );
  }
  return { default: FileRailStub };
});
vi.mock('../components/workspace/AgentLane/AgentSidePanel', async () => {
  const React = await import('react');
  function SidePanelStub(p: { changedCount: number }) {
    React.useEffect(() => { state.mounts.changes += 1; }, []);
    return <div data-testid="changes-panel" data-count={String(p.changedCount)} />;
  }
  return { default: SidePanelStub };
});
vi.mock('../components/workspace/AgentLane/AgentFileEditorModal', async () => {
  const React = await import('react');
  function EditorStub(p: { filePath: string }) {
    React.useEffect(() => { state.mounts.editor += 1; }, []);
    return <div data-testid="file-editor" data-path={p.filePath} />;
  }
  return { default: EditorStub };
});
vi.mock('../components/workspace/AgentLane/WorkspaceFilePalette', async () => {
  const React = await import('react');
  function PaletteStub(p: { onClose: () => void; onPick: (path: string) => void }) {
    React.useEffect(() => { state.mounts.palette += 1; }, []);
    return (
      <div data-testid="file-palette">
        <button type="button" onClick={() => { p.onPick('package.json'); p.onClose(); }}>pick-package-json</button>
      </div>
    );
  }
  return { default: PaletteStub };
});

// --- The Terminal surface: one live xterm --------------------------------------
vi.mock('../components/terminals/ProjectTerminals', () => ({
  default: (p: {
    isVisible: boolean; focusTerminalId?: string | null;
    onFocusedTerminalChange?: (id: string | null) => void;
  }) => (
    <div className="xterm" data-testid="terminals" data-visible={String(p.isVisible)} data-focus={p.focusTerminalId ?? ''}>
      <textarea data-testid="xterm-input" />
      <button type="button" onClick={() => p.onFocusedTerminalChange?.('t-2')}>term-report-t2</button>
      <button type="button" onClick={() => p.onFocusedTerminalChange?.('t-other')}>term-user-moves</button>
    </div>
  ),
}));

// --- Page chrome out of scope -------------------------------------------------
const wsQuery = {
  value: {
    data: { id: 'ws-1', name: 'avai', color: '#888', directory: 'E:/avai' } as unknown,
    isLoading: false,
    isError: false,
  },
};
vi.mock('../hooks/useWorkspaces', () => ({ useWorkspace: () => wsQuery.value }));
vi.mock('../components/workspace/useWorkspaceRalphCount', () => ({ useWorkspaceRalphCount: () => 0 }));
vi.mock('../components/workspace/WorkspaceOwnerControl', () => ({ default: () => null }));
vi.mock('../components/workspace/WorkspaceScheduleTab', () => ({ default: () => null }));
vi.mock('../components/workspace/WorkspaceRalphDrawer', () => ({ default: () => null }));
vi.mock('../components/workspace/WorkspaceCouncilDrawer', () => ({ default: () => null }));
vi.mock('../components/workspace/lesson/WorkspaceLessonPanel', () => ({
  default: () => <div data-testid="lessons" />,
}));

// --- AgentLane's own leaves, stubbed exactly as in AgentLane.test.tsx ----------
vi.mock('../components/chat/ChatComposer', () => ({ default: () => <div data-testid="composer" /> }));
vi.mock('../components/chat/ChatMessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('../components/VoiceSettingsPanel', () => ({ default: () => null }));
vi.mock('../hooks/useWorkspaceFileList', () => ({ useWorkspaceFileList: () => [] }));
vi.mock('../hooks/useThreads', () => ({
  useThreads: () => ({ data: [] }),
  useThreadRecord: () => ({ isPending: true, isError: false }),
  useThreadCommands: () => ({}),
}));
vi.mock('../hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [], addFiles: vi.fn(), addImage: vi.fn(), removeAttachment: vi.fn(),
    clearAll: vi.fn(), getProcessedData: () => ({ images: [], textParts: [] }), hasAttachments: false,
  }),
}));
vi.mock('../hooks/useSpeechOutput', () => ({
  useSpeechOutput: () => ({
    speak: vi.fn(), stop: vi.fn(), warmUp: vi.fn(), isPlaying: false, speaking: false, beginSession: vi.fn(),
    enqueuePcmChunk: vi.fn(), setStopSignalSender: vi.fn(), getCurrentSessionId: () => null,
    isSessionStopped: () => false,
  }),
}));
vi.mock('../hooks/useTtsSettings', () => ({
  useTtsSettings: () => [{ enabled: false, backend: 'browser', autoPlay: false, voice: 'af', speed: 1, volume: 1 }, vi.fn(), vi.fn()],
}));
vi.mock('../hooks/useSettings', () => ({
  useChimeSetting: () => ({ enabled: false, toggle: vi.fn() }),
  useSettings: () => ({ data: null }),
}));
vi.mock('../hooks/useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en' }) }));

// --- Harness -------------------------------------------------------------------

function renderPage() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/workspaces/ws-1']}>
          <Routes>
            <Route path="/workspaces/:id" element={<WorkspaceMissionPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const surface = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));
const ctrl = (target: Element, key: string) => fireEvent.keyDown(target, { key, ctrlKey: true });

beforeEach(() => {
  installMatchMedia(false);
  installResizeObserver();
  wsQuery.value = {
    data: { id: 'ws-1', name: 'avai', color: '#888', directory: 'E:/avai' },
    isLoading: false,
    isError: false,
  };
  localStorage.clear();
  state.agent = makeWorkspaceAgentValue({
    changes: {
      base: 'HEAD',
      files: [{ path: 'src/app.ts', added: 1, removed: 0, binary: false, patch: '' }],
    },
  });
  state.share = makeScreenShare();
  state.socketMounts = 0;
  state.mounts = { rail: 0, editor: 0, changes: 0, palette: 0 };
});
afterEach(cleanup);

describe('WorkspaceMissionPage: one explorer for Agent and Terminal', () => {
  it('keeps the rail open, its width and the selected folder across Agent -> Terminal -> Agent', () => {
    renderPage();
    fireEvent.click(screen.getByText('rail-resize'));
    fireEvent.click(screen.getByText('rail-select-src'));

    surface(/Terminal/);
    let rail = screen.getByTestId('file-rail');
    expect(rail.getAttribute('data-width')).toBe('333');
    expect(rail.getAttribute('data-dir')).toBe('src');

    surface(/Agent/);
    rail = screen.getByTestId('file-rail');
    expect(rail.getAttribute('data-width')).toBe('333');
    expect(rail.getAttribute('data-dir')).toBe('src');
    // Never torn down: the tree's own expansion state survives too.
    expect(state.mounts.rail).toBe(1);
  });

  it('keeps an editor opened on Agent open on Terminal, with the terminals beside it', () => {
    renderPage();
    fireEvent.click(screen.getByText('rail-open-file'));
    surface(/Terminal/);
    expect(screen.getByTestId('file-editor').getAttribute('data-path')).toBe('src/app.ts');
    expect(screen.getByTestId('terminals').getAttribute('data-visible')).toBe('true');
    expect(state.mounts.editor).toBe(1);
  });

  it('mounts each of the four pieces exactly once, on either surface', () => {
    renderPage();
    fireEvent.click(screen.getByText('rail-open-file'));
    fireEvent.click(screen.getByTitle('Toggle the Changes panel'));
    ctrl(document.body, 'p');

    for (const name of [/Agent/, /Terminal/, /Agent/]) {
      surface(name);
      expect(screen.getAllByTestId('file-rail')).toHaveLength(1);
      expect(screen.getAllByTestId('changes-panel')).toHaveLength(1);
      expect(screen.getAllByTestId('file-editor')).toHaveLength(1);
      expect(screen.getAllByTestId('file-palette')).toHaveLength(1);
    }
    expect(state.mounts).toEqual({ rail: 1, editor: 1, changes: 1, palette: 1 });
  });

  it('feeds the Changes panel from the one workspace-agent socket', () => {
    renderPage();
    surface(/Terminal/);
    fireEvent.click(screen.getByTitle('Toggle the Changes panel'));
    expect(screen.getByTestId('changes-panel').getAttribute('data-count')).toBe('1');
    expect(state.socketMounts).toBe(1);
  });

  it('gives the Terminal surface its own Files / Changes toggles', () => {
    renderPage();
    surface(/Terminal/);
    fireEvent.click(screen.getByTitle('Toggle the Files rail (Ctrl+B)'));
    expect(screen.queryByTestId('file-rail')).toBeNull();
    expect(screen.getByLabelText('Show files panel')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Toggle the Files rail (Ctrl+B)'));
    expect(screen.getByTestId('file-rail')).toBeTruthy();

    expect(screen.queryByTestId('changes-panel')).toBeNull();
    fireEvent.click(screen.getByTitle('Toggle the Changes panel'));
    expect(screen.getByTestId('changes-panel')).toBeTruthy();
  });

  it('opens the palette with Ctrl+P on Terminal when no xterm has focus, and picks into the editor', () => {
    renderPage();
    surface(/Terminal/);
    ctrl(document.body, 'p');
    expect(screen.getByTestId('file-palette')).toBeTruthy();
    fireEvent.click(screen.getByText('pick-package-json'));
    expect(screen.queryByTestId('file-palette')).toBeNull();
    expect(screen.getByTestId('file-editor').getAttribute('data-path')).toBe('package.json');
  });

  it('leaves Ctrl+P and Ctrl+B to a focused xterm', () => {
    renderPage();
    surface(/Terminal/);
    const xterm = screen.getByTestId('xterm-input');
    ctrl(xterm, 'p');
    expect(screen.queryByTestId('file-palette')).toBeNull();
    ctrl(xterm, 'b');
    expect(screen.getByTestId('file-rail')).toBeTruthy();
    // The same key outside the terminal does reach the explorer.
    ctrl(document.body, 'b');
    expect(screen.queryByTestId('file-rail')).toBeNull();
  });

  it('gives Lessons nothing: no rail, and Ctrl+P does not open the palette there', () => {
    renderPage();
    surface(/Lessons/);
    expect(screen.queryByTestId('file-rail')).toBeNull();
    ctrl(document.body, 'p');
    expect(screen.queryByTestId('file-palette')).toBeNull();
  });

  it('showTerminal(id) switches to the Terminal surface and focuses that terminal', () => {
    renderPage();
    expect(screen.getByTestId('terminals').getAttribute('data-visible')).toBe('false');
    fireEvent.click(screen.getByText('rail-show-t2'));
    const terms = screen.getByTestId('terminals');
    expect(terms.getAttribute('data-visible')).toBe('true');
    expect(terms.getAttribute('data-focus')).toBe('t-2');
  });

  it('clears the request once the user moves to another terminal, so the same row works twice', () => {
    renderPage();
    fireEvent.click(screen.getByText('rail-show-t2'));
    fireEvent.click(screen.getByText('term-report-t2'));
    expect(screen.getByTestId('terminals').getAttribute('data-focus')).toBe('t-2');
    fireEvent.click(screen.getByText('term-user-moves'));
    expect(screen.getByTestId('terminals').getAttribute('data-focus')).toBe('');
    fireEvent.click(screen.getByText('rail-show-t2'));
    expect(screen.getByTestId('terminals').getAttribute('data-focus')).toBe('t-2');
  });
});

describe('WorkspaceMissionPage: the first render waits on nothing (CODE-19)', () => {
  it('mounts the agent socket and the explorer while the workspace record is still loading', () => {
    wsQuery.value = { data: undefined, isLoading: true, isError: false };
    renderPage();
    expect(screen.queryByText('Loading workspace...')).toBeNull();
    expect(state.socketMounts).toBeGreaterThan(0);
    expect(screen.getByTestId('message-list')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Agent/ })).toBeTruthy();
  });

  it('still says "Workspace not found" when the record fails', () => {
    wsQuery.value = { data: undefined, isLoading: false, isError: true };
    renderPage();
    expect(screen.getByText('Workspace not found')).toBeTruthy();
  });
});
