import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  Play, Square, RotateCcw, Plus, Pencil, Trash2, Terminal, X, ChevronDown, ChevronRight, Zap, Server,
} from 'lucide-react';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';
import { Field, Input } from './ui/Field';
import { ListRow, type ListRowAction } from './ui/ListRow';
import { OverflowMenu } from './ui/OverflowMenu';
import BottomSheet from './ui/BottomSheet';
import { useIsCompact } from '../hooks/useIsMobile';
import { TouchCheckbox } from './ui/TouchCheckbox';
import {
  useCommands, useStartCommand, useStopCommand, useRestartCommand,
  useCreateCommand, useUpdateCommand, useDeleteCommand,
} from '../hooks/useCommands';
import { useToast } from '../hooks/useToast';
import { useConfirm } from '../contexts/confirm-context-value';
import type { CommandStatus, CommandInput } from '../lib/types';
import { HOME_ROW_LINK } from './home/home-ui';

// Derive a friendly default name from a .bat path (basename without extension).
function nameFromBat(bat: string): string {
  const base = bat.replace(/\\/g, '/').split('/').pop() || '';
  return base.replace(/\.bat$/i, '');
}

// ---------------------------------------------------------------------------
// Editor modal (create + edit)
// ---------------------------------------------------------------------------

interface EditorProps {
  initial: CommandStatus | null; // null = create
  onClose: () => void;
  onSave: (def: CommandInput, id: string | null) => void;
  saving: boolean;
  error: string | null;
}

function CommandEditorModal({ initial, onClose, onSave, saving, error }: EditorProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [bat, setBat] = useState(initial?.bat ?? '');
  const [command, setCommand] = useState(initial?.command ?? '');
  const [argsText, setArgsText] = useState((initial?.args ?? []).join(' '));
  const [cwd, setCwd] = useState(initial?.cwd ?? '');
  const [port, setPort] = useState(initial?.port ? String(initial.port) : '');
  const [autoStart, setAutoStart] = useState(Boolean(initial?.autoStart));
  const [showAdvanced, setShowAdvanced] = useState(Boolean(initial?.command || initial?.port));
  const compact = useIsCompact();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  // The desktop dialog traps focus itself; BottomSheet traps its own.
  useFocusTrap(dialogRef, !compact);
  // The caret goes to the first field, not to Close. Declared AFTER the trap,
  // and a parent's effects run after BottomSheet's, so this wins in both forms
  // (ui/AGENTS.md: the trap moves focus in a passive effect).
  useEffect(() => { firstFieldRef.current?.focus(); }, [compact]);

  // BottomSheet handles Escape itself; the dialog needs its own.
  useEffect(() => {
    if (compact) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, compact]);

  const handleBatChange = (v: string) => {
    setBat(v);
    if (!name.trim() && v.trim()) setName(nameFromBat(v.trim()));
  };

  const canSave = name.trim() !== '' && (bat.trim() !== '' || command.trim() !== '') && !saving;

  const submit = () => {
    if (!canSave) return;
    const def: CommandInput = { name: name.trim() };
    if (bat.trim()) def.bat = bat.trim();
    if (command.trim()) def.command = command.trim();
    const args = argsText.trim() ? argsText.trim().split(/\s+/) : undefined;
    if (args) def.args = args;
    if (cwd.trim()) def.cwd = cwd.trim();
    if (port.trim()) def.port = Number(port.trim());
    def.autoStart = autoStart;
    onSave(def, initial?.id ?? null);
  };

  const title = initial ? 'Edit service' : 'Add service';

  const fields = (
    <div className="space-y-3">
          <Field label=".bat path">
            <Input ref={firstFieldRef} value={bat} onChange={(e) => handleBatChange(e.target.value)} placeholder="C:\PROJECTS\myapp\run.bat" spellCheck={false} />
          </Field>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="My App" />
          </Field>

          <label className="flex items-center gap-2 cursor-pointer select-none coarse:min-h-11">
            <TouchCheckbox checked={autoStart} onChange={setAutoStart} />
            <span className="text-body text-fg-2">Auto-start on boot (launch when the dashboard starts)</span>
          </label>

          <div>
            <Button
              variant="ghost"
              size="sm"
              icon={showAdvanced ? ChevronDown : ChevronRight}
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((p) => !p)}
              className="-ml-2.5"
            >
              Advanced (non-.bat)
            </Button>
            {showAdvanced && (
              <div className="mt-3 space-y-3">
                <Field label="Command" help="An executable, instead of a .bat">
                  <Input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="node" spellCheck={false} />
                </Field>
                <Field label="Arguments" help="Space-separated">
                  <Input value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="server.js --port 3000" spellCheck={false} />
                </Field>
                <Field label="Working directory" help="Optional; defaults to the .bat's folder">
                  <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="C:\PROJECTS\myapp" spellCheck={false} />
                </Field>
                <Field label="Port" help="Optional; a listening port counts as running even if started outside the dashboard">
                  <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="8077" inputMode="numeric" spellCheck={false} />
                </Field>
              </div>
            )}
          </div>

          {error && <div className="text-cap text-err break-words">{error}</div>}
    </div>
  );

  const actions = (
    <>
      <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
      <Button variant="primary" size="sm" onClick={submit} disabled={!canSave} loading={saving}>
        {initial ? 'Save' : 'Add'}
      </Button>
    </>
  );

  // Below lg: a bottom sheet (it portals, traps focus, and closes on Escape,
  // the scrim or a drag). Its title is pinned; Cancel and Add end the form.
  if (compact) {
    return (
      <BottomSheet label={title} onClose={onClose} header={<h2 className="text-note font-semibold text-fg truncate">{title}</h2>}>
        {fields}
        <div className="flex items-center justify-end gap-2 pt-4">{actions}</div>
      </BottomSheet>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-scrim backdrop-blur-sm" onClick={onClose} />
      {/* bg-bg: --bg-primary is solid in every theme. The old #1a1a1a was a dark
          panel on the four light themes too. */}
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="command-editor-title" className="relative w-full max-w-md bg-bg border border-line rounded-lg shadow-2xl flex flex-col max-h-[85dvh]">
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-line shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon icon={Terminal} size="sm" className="text-accent" />
            <span id="command-editor-title" className="text-sm font-medium text-fg truncate">{title}</span>
          </div>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>

        <div className="overflow-y-auto p-4">{fields}</div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line shrink-0">{actions}</div>
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
/** Home's separator: the middle dot, written as a JS escape to keep the source ASCII. */
const SEP = ' \u00b7 ';

/** A service's state as a dot: filled when running (warn when started outside), hollow when stopped. */
function serviceDot(cmd: CommandStatus): string {
  if (cmd.adopted) return 'bg-warn';
  if (cmd.running) return 'bg-ok';
  return 'border border-fg-muted';
}

/**
 * Bench > System > Services (calm redesign, 2026-10-27; on Home until 2026-10-28): ONE collapsed row --
 * a dot per service and "N running, M stopped" -- that expands in place to the
 * full list with every control it had (Add; Start or Stop; Restart, auto-start,
 * Edit and Delete in the row's overflow; the editor and the delete confirm).
 *
 * `openRequest`: any new non-null value opens the list and scrolls it into
 * view. `BenchPage` passes one for `/bench?services=open`, the link the header's
 * status panel uses; `id="services"` is that link's anchor.
 */
export default function ServicesPanel({ openRequest = null }: { openRequest?: string | null }) {
  const { data: commands, isLoading, isError } = useCommands();
  // Failed with nothing loaded: say so, never "No services yet".
  const failed = isError && !commands;
  const startMut = useStartCommand();
  const stopMut = useStopCommand();
  const restartMut = useRestartCommand();
  const createMut = useCreateCommand();
  const updateMut = useUpdateCommand();
  const deleteMut = useDeleteCommand();
  const { showToast } = useToast();
  const confirm = useConfirm();

  const [editor, setEditor] = useState<{ open: boolean; initial: CommandStatus | null }>({ open: false, initial: null });
  const [expanded, setExpanded] = useState(openRequest != null);
  const sectionRef = useRef<HTMLDivElement>(null);

  // Open and scroll on each NEW request, so a second click on the header link
  // after the owner collapsed it still lands here.
  const [lastRequest, setLastRequest] = useState<string | null>(null);
  if (openRequest != null && openRequest !== lastRequest) {
    setLastRequest(openRequest);
    setExpanded(true);
  }
  useEffect(() => {
    if (openRequest != null) sectionRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [openRequest]);
  const [saveError, setSaveError] = useState<string | null>(null);

  const busyFor = useCallback((id: string) => (
    (startMut.isPending && startMut.variables === id) ||
    (stopMut.isPending && stopMut.variables === id) ||
    (restartMut.isPending && restartMut.variables === id)
  ), [startMut.isPending, startMut.variables, stopMut.isPending, stopMut.variables, restartMut.isPending, restartMut.variables]);

  const handleSave = useCallback((def: CommandInput, id: string | null) => {
    setSaveError(null);
    const onErr = (e: unknown) => setSaveError(e instanceof Error ? e.message : String(e));
    const onOk = () => { setEditor({ open: false, initial: null }); setSaveError(null); };
    if (id) updateMut.mutate({ id, def }, { onSuccess: onOk, onError: onErr });
    else createMut.mutate(def, { onSuccess: onOk, onError: onErr });
  }, [updateMut, createMut]);

  // Flip the persisted autoStart flag. The update route replaces mutable fields,
  // so we resend the command's persisted def (status fields are ignored by the
  // server's pickDef) with autoStart toggled.
  const toggleAutoStart = useCallback((cmd: CommandStatus, value: boolean) => {
    const def: CommandInput = {
      name: cmd.name,
      ...(cmd.bat ? { bat: cmd.bat } : {}),
      ...(cmd.command ? { command: cmd.command } : {}),
      ...(cmd.args ? { args: cmd.args } : {}),
      ...(cmd.cwd ? { cwd: cmd.cwd } : {}),
      ...(cmd.env ? { env: cmd.env } : {}),
      ...(cmd.port ? { port: cmd.port } : {}),
      autoStart: value,
    };
    updateMut.mutate({ id: cmd.id, def });
  }, [updateMut]);

  const handleDelete = useCallback(async (cmd: CommandStatus) => {
    if (cmd.running) { showToast('error', 'Stop the service before deleting it.'); return; }
    const ok = await confirm({
      title: `Delete "${cmd.name}"?`,
      message: 'This only removes the button, not the app on disk.',
      confirmLabel: 'Delete',
    });
    if (ok) deleteMut.mutate(cmd.id);
  }, [deleteMut, showToast, confirm]);

  // Row-with-overflow (design P3, mock section 2): ONE visible primary -- Stop
  // while running, Start while stopped -- and the rest behind "...". The old row
  // drew five controls, three of them opacity-0 until hover, which a finger
  // cannot reach. The lightning was the auto-start toggle; it is a menu item
  // now, and its ON state is said in words in the subtitle.
  const actionsFor = (cmd: CommandStatus, busy: boolean): ListRowAction[] => [
    ...(cmd.running ? [{ label: 'Restart', icon: RotateCcw, disabled: busy, onSelect: () => restartMut.mutate(cmd.id) }] : []),
    {
      label: cmd.autoStart ? 'Turn off auto-start on boot' : 'Turn on auto-start on boot',
      icon: Zap,
      onSelect: () => toggleAutoStart(cmd, !cmd.autoStart),
    },
    { label: 'Edit', icon: Pencil, onSelect: () => { setSaveError(null); setEditor({ open: true, initial: cmd }); } },
    { label: 'Delete', icon: Trash2, danger: true, onSelect: () => { void handleDelete(cmd); } },
  ];

  const running = commands?.filter(c => c.running).length ?? 0;
  const stopped = (commands?.length ?? 0) - running;
  const summary = isLoading ? 'Loading...'
    : failed ? "Couldn't load services"
    : !commands || commands.length === 0 ? 'No services yet'
    : `${running} running, ${stopped} stopped`;

  return (
    <div id="services" ref={sectionRef} className="scroll-mt-16">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="services-list"
        onClick={() => setExpanded(e => !e)}
        className={`${HOME_ROW_LINK} w-full text-left`}
      >
        <Icon icon={Server} size="sm" className="text-fg-muted" />
        <span className="flex-1 min-w-0">
          <span className="block text-body font-medium text-fg">Services</span>
          <span className="flex items-center gap-2 min-w-0 text-cap text-fg-muted">
            {commands && commands.length > 0 && (
              <span className="flex items-center gap-[3px] shrink-0" aria-hidden="true">
                {commands.map(cmd => <span key={cmd.id} className={`w-1.5 h-1.5 rounded-full ${serviceDot(cmd)}`} />)}
              </span>
            )}
            <span className="truncate">{summary}</span>
          </span>
        </span>
        <Icon icon={ChevronDown} size="sm" className={`text-fg-muted transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {expanded && (
        <div id="services-list" className="lg:ml-7 lg:mb-2 max-lg:border-t max-lg:border-line">
          <div className="flex items-center justify-between gap-2 px-3 py-1">
            <span className="text-cap text-fg-muted">Start, stop and edit the apps this dashboard launches.</span>
            <Button variant="ghost" size="sm" icon={Plus} onClick={() => { setSaveError(null); setEditor({ open: true, initial: null }); }}>
              Add service
            </Button>
          </div>
          {!isLoading && !failed && (!commands || commands.length === 0) && (
            <div className="px-3 py-4 text-body text-fg-muted">No services yet. Add one to start a .bat from here.</div>
          )}
          {commands?.map((cmd) => {
            const busy = busyFor(cmd.id);
            // Short words joined by Home's middle dot, so a narrow row does not
            // cut the auto-start state off; the dot's tooltip has the long form.
            const parts = [
              ...(cmd.adopted ? ['running', 'started outside'] : cmd.running ? ['running', `pid ${cmd.pid}`] : ['stopped']),
              ...(cmd.autoStart ? ['auto-start'] : []),
            ];
            const subtitle = parts.join(SEP);
            return (
              <ListRow
                key={cmd.id}
                title={cmd.name}
                // A block that truncates ITSELF: an inline span inside ListRow's truncating
                // subtitle keeps its full width and runs off a 375px screen (G4).
                subtitle={<span className="block truncate font-mono" title={subtitle}>{subtitle}</span>}
                leading={
                  <span
                    className={`w-2 h-2 rounded-full flex-shrink-0 ${serviceDot(cmd)}`}
                    title={cmd.adopted ? 'running (started outside the dashboard)' : cmd.running ? `running (pid ${cmd.pid})` : 'stopped'}
                  />
                }
                // Stop is NEUTRAL (calm redesign): red lives only in the Delete
                // menu item and its confirm, never on every running row. The
                // overflow rides in this slot rather than ListRow's `actions` so
                // its panel can be wide enough for "Turn off auto-start on boot".
                primary={<>{cmd.running ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={Square}
                    loading={busy}
                    onClick={() => stopMut.mutate(cmd.id)}
                    title={cmd.adopted ? 'Kill the process holding this port (started outside the dashboard)' : 'Stop'}
                    className="shrink-0"
                  >
                    Stop
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={Play}
                    loading={busy}
                    onClick={() => startMut.mutate(cmd.id)}
                    title="Start"
                    className="shrink-0"
                  >
                    Start
                  </Button>
                )}
                <OverflowMenu label={cmd.name} actions={actionsFor(cmd, busy)} panelClassName="w-60" />
                </>}
              />
            );
          })}
        </div>
      )}

      {editor.open && (
        <CommandEditorModal
          initial={editor.initial}
          onClose={() => setEditor({ open: false, initial: null })}
          onSave={handleSave}
          saving={createMut.isPending || updateMut.isPending}
          error={saveError}
        />
      )}
    </div>
  );
}
