import { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Sparkles } from 'lucide-react';
import { AGENT_LABEL, getTerminalCheckpoint, type TerminalResume, type TerminalRow } from '../../lib/api/terminal';
import { ApiError } from '../../lib/api/base';
import { useToast } from '../../hooks/useToast';

/** `exit`, `exit 0`, `logout`, PowerShell's `Exit`: the command that stopped the shell. */
const EXIT_COMMAND = /^\s*(exit|logout)(\s+\d+)?\s*$/i;

interface StoppedTerminalTileProps {
  row: TerminalRow;
  /** The tile reads its checkpoint the first time it is shown, not before. */
  isVisible: boolean;
  onStart: (id: string, opts?: { resume?: boolean; auto?: boolean }) => Promise<unknown>;
  onRerun: (id: string) => Promise<unknown>;
}

/** null while loading. */
type Checkpoint =
  | { kind: 'ready'; scrollback: string; lastCommandLine: string | null; resume: TerminalResume | null; savedAt: number | null; autoResume: boolean }
  | { kind: 'failed'; message: string };

/**
 * A terminal whose shell is not running (a dashboard restart ended it, or it
 * exited). It is drawn INSTEAD of a TerminalView: attaching a socket to a
 * stopped id spawns nothing (the server answers `terminal_stopped`), so a view
 * would only ever show a dead screen. Starting it goes through the server,
 * under the SAME id and name, in the same directory.
 */
export default function StoppedTerminalTile({ row, isVisible, onStart, onRerun }: StoppedTerminalTileProps) {
  const { showToast } = useToast();
  const [checkpoint, setCheckpoint] = useState<Checkpoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoFailed, setAutoFailed] = useState(false);
  const autoStarted = useRef(false);

  // Fetched once, on first show. The state change happens in the promise
  // callbacks; `checkpoint` stays null until then, so this runs exactly once.
  const wanted = isVisible && checkpoint === null;
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    getTerminalCheckpoint(row.id)
      .then(res => { if (!cancelled) setCheckpoint({ kind: 'ready', scrollback: res.scrollback, lastCommandLine: res.lastCommandLine, resume: res.resume ?? null, savedAt: res.savedAt ?? null, autoResume: res.autoResume === true }); })
      .catch((err: unknown) => { if (!cancelled) setCheckpoint({ kind: 'failed', message: (err as Error).message }); });
    return () => { cancelled = true; };
  }, [wanted, row.id]);

  // Auto-resume (the server decided: `autoResume`): the first time the tile is on screen with
  // a checkpoint that says so, start it ONCE. A 409 `terminal_alive` means another device
  // won the race: stay quiet, the live list swaps this tile for the shell.
  const autoResume = isVisible && checkpoint?.kind === 'ready' && checkpoint.autoResume;
  const resuming = autoResume && !autoFailed;
  useEffect(() => {
    if (!autoResume || autoStarted.current) return;
    autoStarted.current = true;
    onStart(row.id, { auto: true }).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 409 && err.body?.code === 'terminal_alive') return;
      setAutoFailed(true);
      showToast('error', `Resume failed: ${(err as Error).message}`);
    });
  }, [autoResume, onStart, row.id, showToast]);

  const act = (what: string, fn: () => Promise<unknown>) => () => {
    setBusy(true);
    // No optimistic swap: the live list flips `alive` and this tile gives way
    // to the shell. On failure the buttons come back.
    fn().catch((err: unknown) => {
      setBusy(false);
      showToast('error', `${what} failed: ${(err as Error).message}`);
    });
  };

  // The `exit` that ended the shell is no command worth re-running: offering
  // it drew a button reading "exit" (CODE-23).
  const recorded = checkpoint?.kind === 'ready' ? checkpoint.lastCommandLine : null;
  const lastCommand = recorded && !EXIT_COMMAND.test(recorded) ? recorded : null;
  const resume = checkpoint?.kind === 'ready' ? checkpoint.resume : null;
  const savedAt = checkpoint?.kind === 'ready' ? checkpoint.savedAt : null;
  const resumeLabel = resume ? `Resume ${AGENT_LABEL[resume.kind]}` : '';
  const btn = 'shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-cap transition-colors active:scale-[0.97] disabled:opacity-40';

  // One filled button (calm redesign): Resume <agent> when the checkpoint offers
  // it, otherwise Start shell. The rest are outlined. The fill is NEUTRAL, not
  // the accent: a split layout shows one tile per stopped shell, and three
  // accent buttons on one screen broke the one-accent rule (CODE-23).
  const primary: React.CSSProperties = { background: 'var(--pt-hover)', color: 'var(--pt-text)', border: '1px solid var(--pt-border)', fontWeight: 600 };
  const neutral: React.CSSProperties = { color: 'var(--pt-text)', border: '1px solid var(--pt-border)' };

  return (
    <div data-testid="stopped-terminal" className="h-full flex flex-col min-h-0" style={{ background: 'var(--pt-bg)' }}>
      <div className="shrink-0 flex items-center gap-2 px-3 py-2 text-cap flex-wrap" style={{ borderBottom: '1px solid var(--pt-border)' }}>
        <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--pt-text)' }}>
          <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ boxShadow: 'inset 0 0 0 1px var(--pt-dim)' }} />
          Stopped
        </span>
        <span className="flex-1 min-w-[140px] truncate" style={{ color: 'var(--pt-dim)' }} title={row.cwd}>
          {resuming ? 'Resuming...' : 'Last output below.'}
          {savedAt !== null && ` Saved ${new Date(savedAt).toLocaleString()}.`}
        </span>
        {resume && (
          <button
            type="button"
            onClick={act(resumeLabel, () => onStart(row.id, { resume: true }))}
            disabled={busy || resuming}
            title={`Start a shell and run: ${resume.command}`}
            className={btn}
            style={primary}
          >
            <Sparkles className="w-3 h-3" />
            {resumeLabel}
          </button>
        )}
        <button
          type="button"
          onClick={act('Start shell', () => onStart(row.id))}
          disabled={busy || resuming}
          className={btn}
          style={resume ? neutral : primary}
        >
          <Play className="w-3 h-3" />
          Start shell
        </button>
        {lastCommand && (
          <button
            type="button"
            onClick={act('Re-run', () => onRerun(row.id))}
            disabled={busy || resuming}
            aria-label={`Re-run ${lastCommand}`}
            title={`Start a shell and run: ${lastCommand}`}
            className={btn}
            style={neutral}
          >
            <RotateCcw className="w-3 h-3" />
            <span className="truncate max-w-[220px] font-mono">{lastCommand}</span>
          </button>
        )}
      </div>
      <pre
        className="flex-1 min-h-0 m-0 px-3 py-2 text-mini leading-snug overflow-auto whitespace-pre-wrap"
        style={{ color: 'var(--pt-dim)', fontFamily: 'var(--font-mono-stack)' }}
      >
        {checkpoint === null
          ? 'Loading saved output...'
          : checkpoint.kind === 'failed'
            ? `Saved output unavailable: ${checkpoint.message}`
            : (checkpoint.scrollback || '(no saved output)')}
      </pre>
    </div>
  );
}
