import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Plus, Minus, Eraser, RotateCcw, SquareSplitHorizontal, SquareSplitVertical, Terminal as TerminalIcon, Menu, X,
  Square, Columns2, Rows2, LayoutGrid, type LucideIcon,
} from 'lucide-react';
import SplitGroup from '../ide/SplitGroup';
import { useInternalFileDrag } from '../ide/useInternalFileDrag';
import type { FileDragPayload } from '../files/dragPayload';
import type { VoiceSocket } from '../../hooks/useVoiceSession';
import { useToast } from '../../hooks/useToast';
import { useIsMobile } from '../../hooks/useIsMobile';
import { dragScopeRefusal } from '../../lib/composer-drop';
import { putTerminalVoiceTarget, postTerminalInput, type TerminalRow } from '../../lib/api/terminal';
import { useTerminalVoiceTarget } from '../../lib/terminalVoiceTarget';
import type { SplitLeaf } from '../../lib/split-tree';
import { useProjectTerminals, type ProjectTerminalsApi, type ShowPairRequest } from './useProjectTerminals';
import { onScreenIds, quotePathForShell, derivePreset, type LayoutPreset } from './project-terminals';
import { setOnScreen, clearOnScreen, useTerminalUnread } from './terminal-attention';
import TerminalGroup from './TerminalGroup';
import StoppedTerminalTile from './StoppedTerminalTile';
import TerminalStatusDot from './TerminalStatusDot';

// Lazy: keeps xterm out of the entry chunk until a terminal renders.
const TerminalView = lazy(() => import('../TerminalView'));

const PRESET_BUTTONS: { preset: LayoutPreset; label: string; Icon: LucideIcon }[] = [
  { preset: 'one', label: 'Layout: one terminal', Icon: Square },
  { preset: 'side', label: 'Layout: two side by side', Icon: Columns2 },
  { preset: 'stacked', label: 'Layout: two stacked', Icon: Rows2 },
  { preset: 'grid', label: 'Layout: two by two', Icon: LayoutGrid },
];

const MIN_FONT = 9;
const MAX_FONT = 24;

/**
 * Two palettes for ONE component: the app's tokens, and the IDE's scoped
 * `--ide-*` island (components/ide/AGENTS.md). Everything below styles with
 * `--pt-*` only, declared by these classes (`.pt-theme-app` in index.css,
 * `.pt-theme-ide` in ide-theme.css), so neither leaks into the other's surface.
 */
const THEME_CLASS: Record<'app' | 'ide', string> = {
  app: 'pt-theme-app',
  ide: 'pt-theme-ide',
};

export interface ProjectTerminalsViewProps {
  terminals: ProjectTerminalsApi;
  /** The surface is on screen. Hidden terminals stay MOUNTED, never unmounted. */
  isVisible: boolean;
  /** Voice transport for dictation; handed to ONE terminal, the focused group's active one. */
  serverStt?: VoiceSocket;
  variant?: 'app' | 'ide';
  /** Extra header controls (the IDE's move and collapse). */
  headerExtra?: ReactNode;
  /** The terminal on screen (the focused group's active one), on mount and on every change. */
  onFocusedTerminalChange?: (id: string | null) => void;
}

/**
 * A project's terminals, as many as it needs, split side by side or stacked,
 * named, coloured, with a live status each -- the ONE terminal component, used
 * by the Workspace page, the IDE and the chat panel. State is the server's
 * (`useProjectTerminals`); this view only draws it and sends intents back.
 *
 * Every terminal stays MOUNTED, inactive ones behind display:none (fitting a
 * hidden container is refused by useTerminal, and a remount reattaches with a
 * scrollback replay). Killing goes over REST, never a socket `destroy`.
 */
export function ProjectTerminalsView({
  terminals, isVisible, serverStt, variant = 'app', headerExtra, onFocusedTerminalChange,
}: ProjectTerminalsViewProps) {
  const { state, rowById, ordered, dispatch, wsKey, workspaceId } = terminals;
  const { showToast } = useToast();
  const isMobile = useIsMobile();
  const unread = useTerminalUnread();
  const voiceTarget = useTerminalVoiceTarget();
  const [fontSize, setFontSize] = useState(isMobile ? 14 : 13);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const clearFns = useRef(new Map<string, () => void>());
  const sendInputFns = useRef(new Map<string, (data: string) => void>());

  const activeId = state?.activeId ?? null;
  const active = activeId ? rowById.get(activeId) ?? null : null;

  // What this surface shows, for the finish notice and the unread marks.
  const [owner] = useState<object>(() => ({}));
  const shownKey = !state || !isVisible ? '' : (isMobile ? (activeId ?? '') : onScreenIds(state).join('|'));
  useEffect(() => {
    if (shownKey) setOnScreen(owner, shownKey.split('|'));
    else clearOnScreen(owner);
  }, [owner, shownKey]);
  useEffect(() => () => clearOnScreen(owner), [owner]);

  // Reported once loaded, and whenever the terminal ON SCREEN changes. The one
  // thing held back is the terminal that was already showing when the surface
  // loaded, while a requested one is still on its way: reporting it would
  // replace the request before it could land. A user's own pick is reported
  // (and so replaces the request), waiting or not.
  const reportRef = useRef(onFocusedTerminalChange);
  useEffect(() => { reportRef.current = onFocusedTerminalChange; });
  const loaded = !!state;
  const focusPending = terminals.focusPending;
  const shownAtLoad = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    if (shownAtLoad.current === undefined) shownAtLoad.current = activeId;
    if (focusPending && activeId === shownAtLoad.current) return;
    reportRef.current?.(activeId);
  }, [loaded, focusPending, activeId]);

  const toggleVoice = useCallback((id: string, isTarget: boolean) => {
    putTerminalVoiceTarget({ sessionId: isTarget ? null : id })
      .catch((err: unknown) => showToast('error', `Voice target: ${(err as Error).message}`));
  }, [showToast]);
  const ctrlC = useCallback((id: string) => {
    postTerminalInput({ sessionId: id, key: 'ctrl-c' })
      .catch((err: unknown) => showToast('error', `Ctrl+C failed: ${(err as Error).message}`));
  }, [showToast]);

  // An internal file drag types the quoted path at the focused group's prompt.
  const handleDropPayload = useCallback((payload: FileDragPayload) => {
    const refusal = dragScopeRefusal(payload, workspaceId ? { kind: 'workspace', workspaceId } : { kind: 'project' });
    if (refusal) {
      showToast('error', refusal);
      return;
    }
    if (!activeId) return;
    const sendInput = sendInputFns.current.get(activeId);
    if (!sendInput) {
      showToast('error', 'The active terminal is not connected yet.');
      return;
    }
    // WHICH path: a workspace terminal may run in a subfolder ("Open terminal
    // here"), where the tree's project-relative path names the wrong file, so
    // a workspace drop types the ABSOLUTE path its tree put on the drag. A
    // project (General) drag has none -- the client does not know the data
    // root on disk -- and its relative path is right for General's terminals,
    // which the UI only ever opens at the data root.
    const path = payload.scope === 'workspace' ? payload.absolutePath : payload.path;
    if (!path) {
      showToast('error', `"${payload.path}" arrived without its folder on disk, so its path cannot be typed. Try again once the file tree has loaded.`);
      return;
    }
    const quoted = quotePathForShell(path);
    if (!quoted) return; // nothing survived sanitizing -- never type garbage
    sendInput(quoted + ' ');
  }, [workspaceId, activeId, showToast]);
  const { dragOver, dragProps } = useInternalFileDrag(handleDropPayload);

  const renderTerminal = (row: TerminalRow, shown: boolean) => (
    row.alive ? (
      <Suspense fallback={null}>
      <TerminalView
        terminalId={row.id}
        isVisible={isVisible && shown}
        fontSize={fontSize}
        onClearRef={(fn) => { clearFns.current.set(row.id, fn); }}
        onSendInputRef={(fn) => { sendInputFns.current.set(row.id, fn); }}
        // Exactly ONE terminal gets the voice transport, or two capture
        // sessions would feed the connection's single STT stream.
        serverStt={row.id === activeId ? serverStt : undefined}
      />
      </Suspense>
    ) : (
      <StoppedTerminalTile row={row} isVisible={isVisible && shown} onStart={terminals.start} onRerun={terminals.rerun} />
    )
  );

  const renderLeaf = (leaf: SplitLeaf<string>) => (
    <TerminalGroup
      key={leaf.id}
      leaf={leaf}
      rowById={rowById}
      focused={leaf.id === state?.layout.focusedLeafId}
      unread={unread}
      voiceTarget={voiceTarget}
      onFocus={() => dispatch({ type: 'focusLeaf', leafId: leaf.id })}
      onSelect={(id) => dispatch({ type: 'setActive', id })}
      onClose={terminals.close}
      onRename={terminals.rename}
      onColor={terminals.setColor}
      onMove={(id, fromLeafId, toLeafId) => dispatch({ type: 'move', id, fromLeafId, toLeafId })}
      onToggleVoice={toggleVoice}
      onCtrlC={ctrlC}
      renderTerminal={renderTerminal}
    />
  );

  // Phone controls: 44px on a finger (design Rule H2); the square before: layer
  // is the WebKit rounded hit-test fix (ui/AGENTS.md). Mouse density unchanged.
  const touchHit = "relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11";
  const iconBtn = 'w-6 h-6 inline-flex items-center justify-center rounded transition-colors hover:bg-[var(--pt-hover)] active:opacity-70 disabled:opacity-30 disabled:cursor-not-allowed';
  const empty = !!state && ordered.length === 0;
  const activePreset = state ? derivePreset(state.layout) : null;

  let body: ReactNode;
  if (!state) {
    body = (
      <div className="h-full flex items-center justify-center text-cap" style={{ color: 'var(--pt-faint)' }}>
        {terminals.loadError ? `Could not load terminals: ${terminals.loadError}` : 'Loading terminals...'}
      </div>
    );
  } else if (empty) {
    body = (
      <div className="h-full flex flex-col items-center justify-center gap-2 text-cap" style={{ color: 'var(--pt-faint)' }}>
        <span>No terminals in this project.</span>
        <button
          type="button"
          onClick={() => terminals.create()}
          className={`${touchHit} inline-flex items-center px-3 py-1 rounded-md active:scale-[0.97] hover:bg-[var(--pt-hover)]`}
          style={{ border: '1px solid var(--pt-border)', color: 'var(--pt-text)' }}
        >
          Open a terminal
        </button>
      </div>
    );
  } else if (isMobile) {
    // A phone shows ONE terminal; the split tree is a desktop arrangement.
    body = ordered.map(row => (
      <div key={row.id} className="h-full" style={{ display: row.id === activeId ? 'block' : 'none' }}>
        {renderTerminal(row, row.id === activeId)}
      </div>
    ));
  } else {
    body = (
      <SplitGroup
        node={state.layout.root}
        storagePrefix={`terminals:${wsKey}`}
        renderLeaf={renderLeaf}
        separatorClassName="bg-[var(--pt-border)] hover:bg-[var(--pt-accent)] transition-colors"
      />
    );
  }

  return (
    <div className={`${THEME_CLASS[variant]} flex flex-col h-full min-h-0 relative`} style={{ background: 'var(--pt-bg)' }}>
      {isMobile ? (
        <div className="shrink-0 flex items-center gap-1 px-1 h-10 coarse:h-12" style={{ background: 'var(--pt-strip)', borderBottom: '1px solid var(--pt-border)' }}>
          <button type="button" onClick={() => setDrawerOpen(true)} className={`${iconBtn} ${touchHit} w-8 h-8 coarse:min-w-11`} aria-label="Terminals" style={{ color: 'var(--pt-dim)' }}>
            <Menu className="w-4 h-4" />
          </button>
          <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto">
            {ordered.map(row => (
              <button
                key={row.id}
                type="button"
                onClick={() => dispatch({ type: 'setActive', id: row.id })}
                aria-pressed={row.id === activeId}
                className={`${touchHit} shrink-0 inline-flex items-center gap-1.5 h-[30px] px-3 rounded-full text-cap active:scale-[0.97]`}
                style={row.id === activeId
                  ? { background: 'var(--pt-hover)', color: 'var(--pt-text)', fontWeight: 600 }
                  : { color: 'var(--pt-dim)', fontWeight: unread.has(row.id) ? 600 : undefined }}
              >
                <TerminalStatusDot activity={row.activity} />
                <span className="truncate max-w-[90px]">{row.name}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => terminals.create()} className={`${iconBtn} ${touchHit} w-8 h-8 coarse:min-w-11`} aria-label="New terminal" style={{ color: 'var(--pt-dim)' }}>
            <Plus className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="shrink-0 flex items-center gap-2 pl-3 pr-2 h-[32px]" style={{ borderBottom: '1px solid var(--pt-border)' }}>
          <TerminalIcon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--pt-dim)' }} />
          <span className="min-w-0 truncate font-mono text-mini" style={{ color: 'var(--pt-dim)' }} title={active?.cwd}>
            {active?.cwd ?? ''}
          </span>
          <div className="ml-auto flex items-center gap-0.5 shrink-0" style={{ color: 'var(--pt-dim)' }}>
            <button type="button" onClick={() => terminals.create()} disabled={!state} className={iconBtn} title="New terminal in the focused group" aria-label="New terminal">
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => terminals.create({ split: 'row' })} disabled={!state} className={iconBtn} title="Split terminal right" aria-label="Split terminal right">
              <SquareSplitHorizontal className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => terminals.create({ split: 'column' })} disabled={!state} className={iconBtn} title="Split terminal down" aria-label="Split terminal down">
              <SquareSplitVertical className="w-3.5 h-3.5" />
            </button>
            <div role="group" aria-label="Layout presets" className="flex items-center gap-0.5 mx-1 px-0.5 rounded" style={{ border: '1px solid var(--pt-border)' }}>
              {PRESET_BUTTONS.map(({ preset, label, Icon }) => {
                // One terminal has nothing to arrange: only "one" applies.
                const unavailable = ordered.length === 0 || (ordered.length === 1 && preset !== 'one');
                const pressed = activePreset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => dispatch({ type: 'applyPreset', preset })}
                    disabled={!state || unavailable}
                    aria-pressed={pressed}
                    aria-label={label}
                    title={ordered.length === 1 && preset !== 'one' ? `${label} (needs at least two terminals)` : label}
                    className={iconBtn}
                    style={pressed ? { background: 'var(--pt-hover)', color: 'var(--pt-text)' } : undefined}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                );
              })}
            </div>
            <button type="button" onClick={() => setFontSize(s => Math.max(MIN_FONT, s - 1))} className={iconBtn} title="Smaller text" aria-label="Decrease font size">
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-5 text-center text-micro tabular-nums" style={{ color: 'var(--pt-faint)' }}>{fontSize}</span>
            <button type="button" onClick={() => setFontSize(s => Math.min(MAX_FONT, s + 1))} className={iconBtn} title="Larger text" aria-label="Increase font size">
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => { if (activeId) clearFns.current.get(activeId)?.(); }} disabled={!active?.alive} className={iconBtn} title="Clear scrollback" aria-label="Clear scrollback">
              <Eraser className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => { if (activeId) terminals.restart(activeId); }} disabled={!active?.alive} className={iconBtn} title="Restart: a fresh shell with the same name, in its place" aria-label="Restart terminal">
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            {headerExtra}
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 relative" {...dragProps}>
        {body}
        {dragOver && (
          <div
            className="absolute inset-1 z-raised pointer-events-none flex items-center justify-center rounded-md text-body"
            style={{ border: '2px dashed var(--pt-accent)', background: 'var(--pt-wash)', color: 'var(--pt-accent)' }}
          >
            Drop file: path will be typed at the prompt
          </div>
        )}
      </div>

      {isMobile && drawerOpen && (
        <div className="absolute inset-0 z-popover flex bg-scrim" onClick={() => setDrawerOpen(false)}>
          <div
            role="dialog"
            aria-label="Terminals"
            onClick={(e) => e.stopPropagation()}
            className="flex flex-col h-full w-[260px] p-3 gap-1 overflow-y-auto"
            style={{ background: 'var(--pt-strip)', borderRight: '1px solid var(--pt-border)' }}
          >
            {ordered.map(row => (
              <div
                key={row.id}
                onClick={() => { dispatch({ type: 'setActive', id: row.id }); setDrawerOpen(false); }}
                className="h-9 coarse:h-11 rounded-md flex items-center gap-2 px-2.5 text-body cursor-pointer active:scale-[0.97]"
                style={row.id === activeId ? { background: 'var(--pt-hover)', color: 'var(--pt-text)', fontWeight: 600 } : { color: 'var(--pt-dim)' }}
              >
                <TerminalStatusDot activity={row.activity} />
                <span className="truncate flex-1">{row.name}</span>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); terminals.close(row.id); }}
                  aria-label={`Close terminal ${row.name}`}
                  className={`${touchHit} w-6 h-6 coarse:min-w-11 inline-flex items-center justify-center rounded active:opacity-70 hover:bg-[var(--pt-hover)]`}
                  style={{ color: 'var(--pt-dim)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => { terminals.create(); setDrawerOpen(false); }}
              className={`${touchHit} mt-1 h-9 rounded-md flex items-center justify-center gap-1.5 text-body active:scale-[0.97]`}
              style={{ border: '1px dashed var(--pt-border)', color: 'var(--pt-faint)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              Open a terminal
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ProjectTerminalsProps extends Omit<ProjectTerminalsViewProps, 'terminals'> {
  /** The project (null = General, the data root). Mount under `key` of it. */
  workspaceId: string | null;
  /** Bring this terminal to the front once it is listed (the chat panel's navigator row). */
  focusTerminalId?: string | null;
  /** Lay these two terminals out side by side once both are listed (once per nonce). */
  showPair?: ShowPairRequest | null;
}

/** The self-contained form: owns its project's state. The IDE lifts the hook instead. */
export default function ProjectTerminals({ workspaceId, focusTerminalId, showPair, ...view }: ProjectTerminalsProps) {
  const terminals = useProjectTerminals(workspaceId, { focusTerminalId, showPair });
  return <ProjectTerminalsView terminals={terminals} {...view} />;
}
