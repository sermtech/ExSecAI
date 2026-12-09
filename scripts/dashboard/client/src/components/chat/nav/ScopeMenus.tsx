import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlarmClock, AlarmClockPlus, Archive, ArchiveRestore, BookOpen, Brain, Check, CheckCheck, Eye, EyeOff, FolderOpen, Globe, Loader2, Lock, MessageSquarePlus,
  Pause, Pencil, Pin, PinOff, Play, Trash2, UserCog, Wrench, X, Zap,
} from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import type { NavProject } from './types';
import type { RoomSummary } from '../../../lib/types';
import { fetchRoom } from '../../../lib/api/rooms';
import { revealPath } from '../../../lib/api/system';
import { deleteAgent } from '../../../lib/api';
import { markProjectRead } from '../../../lib/api/chat-projects';
import { writeClipboardText } from '../../../lib/clipboard';
import { PRESET_COLORS } from '../../../lib/workspace-colors';
import { useAgents } from '../../../hooks/useAgents';
import { useCloseRoom, useDeleteRoom, useUpdateRoom } from '../../../hooks/useRooms';
import { useToast } from '../../../hooks/useToast';
import { useDomainMutation } from '../../../hooks/useDomainMutation';
import { useRunAgentNow, useRunNowState, useWakeChange, useWakeState, wakeActionFor } from '../../../hooks/useAgentWake';
import { useDeleteWorkspace, useSetWorkspaceOwner, useUpdateWorkspace, useWorkspaces } from '../../../hooks/useWorkspaces';
import { TOUCH_HIT } from '../touch';
import { MenuItem, MenuShell } from './NavMenus';
import AgentMemoryDrawer from '../../AgentMemoryDrawer';

/**
 * The "..." menus of the scope tabs: an Agent group, a Workspace group and a Room
 * (components/chat/AGENTS.md "Scope tabs"). Anchored and focus-managed by NavMenus#MenuShell, so
 * they open as a popover on a desktop and as a bottom sheet on a phone. Destructive items confirm IN
 * PLACE, as a chat row's Delete does; so does Run now, because it is a model call.
 */

const ICON = 'w-3.5 h-3.5 shrink-0';
const FIELD = 'w-full rounded-md border border-[var(--border-focus)] bg-[var(--bg-input)] px-2 py-1 text-body outline-none';
const SMALL_BUTTON = `${TOUCH_HIT} rounded-md px-2 py-0.5 text-cap`;

/** The in-place two-step of a destructive item: the item turns into "Confirm ..." under the cursor. */
function useConfirmStep() {
  const [confirming, setConfirming] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirming) ref.current?.focus(); }, [confirming]);
  return { confirming, arm: () => setConfirming(true), ref };
}

interface MenuProps {
  anchor: HTMLElement;
  onClose: () => void;
  /** Opens the "New in <name>" picker (Pi / Claude Code, and a terminal for a workspace) at this anchor. */
  onNewChat: (projectId: string, anchor: HTMLElement) => void;
  /** Opens the Edit persona drawer for an agent slug. */
  onEditPersona: (slug: string) => void;
  /** Goes to an app route (the caller also closes a phone sheet). */
  onNavigate: (path: string) => void;
}

/**
 * New chat, Pause or Play wake-ups, Run now, Edit (or Set up) wake-ups, Edit persona, Open memory, Skills,
 * Mark all read, Move to trash. Edit / Set up wake-ups is always there: it is how an agent with none gets one.
 * Run now is offered only to an agent that has wake-ups (one without has no run budget; the server
 * refuses it), confirms in place, and reads "Running now" while its run is queued or running.
 */
export function AgentRowMenu({ project, anchor, onClose, onNewChat, onEditPersona, onEditWake, onNavigate, extra }: MenuProps & {
  project: NavProject;
  /** Opens the Edit persona drawer at its Wake-ups section for an agent slug. */
  onEditWake: (slug: string) => void;
  /** The Agents page's card adds its own items (Download, Delete permanently) above the trash item. */
  extra?: (close: () => void) => ReactNode;
}) {
  const slug = project.id;
  const { data: wake } = useWakeState();
  const change = useWakeChange();
  const trash = useDomainMutation(deleteAgent, {
    invalidate: [['agents'], ['agent-wake-state']], successMsg: 'Moved to trash', errorMsg: 'Could not move the agent to the trash',
  });
  const step = useConfirmStep();
  const runStep = useConfirmStep();
  const { data: runNow } = useRunNowState();
  const run = useRunAgentNow();
  const markRead = useDomainMutation(markProjectRead, {
    invalidate: [], successMsg: (r) => (r.cleared === 1 ? '1 chat marked read' : `${r.cleared} chats marked read`), errorMsg: 'Could not mark the chats read',
  });
  const [memoryOpen, setMemoryOpen] = useState(false);
  // Only an agent with wake-ups has anything to pause, or to run now.
  const wakeState = wake?.find((w) => w.slug === slug)?.state;
  const wakeAction = wakeState ? wakeActionFor(wakeState) : null;
  const runningNow = runNow?.some((r) => r.slug === slug && r.active) ?? false;

  // Open memory replaces the menu with the read-only drawer; closing the drawer closes the menu's host state.
  if (memoryOpen) return <AgentMemoryDrawer agentName={slug} onClose={onClose} />;

  return (
    <MenuShell anchor={anchor} label={`Actions for ${project.name}`} onClose={onClose}>
      <MenuItem onSelect={() => { onClose(); onNewChat(project.id, anchor); }}><MessageSquarePlus className={ICON} />New chat</MenuItem>
      {wakeAction && (
        <MenuItem onSelect={() => { change.mutate({ slug, action: wakeAction }); onClose(); }}>
          {wakeAction === 'pause' ? <Pause className={ICON} /> : <Play className={ICON} />}
          {wakeAction === 'pause' ? 'Pause wake-ups' : 'Play wake-ups'}
        </MenuItem>
      )}
      {wakeState && (runningNow ? (
        <MenuItem disabled onSelect={() => {}}><Loader2 className={`${ICON} animate-spin`} />Running now...</MenuItem>
      ) : runStep.confirming ? (
        <MenuItem strongAccent buttonRef={runStep.ref} onSelect={() => { run.mutate(slug); onClose(); }}>
          <Zap className={ICON} />
          <span className="flex flex-col">
            <span>Confirm: run now</span>
            <span className="text-mini opacity-80">One wake run; uses a model call</span>
          </span>
        </MenuItem>
      ) : (
        <MenuItem onSelect={runStep.arm}><Zap className={ICON} />Run now</MenuItem>
      ))}
      {/* "Set up" only once the list has loaded and this agent is not in it: never a guess. */}
      <MenuItem onSelect={() => { onClose(); onEditWake(slug); }}>
        {wake && !wakeState ? <><AlarmClockPlus className={ICON} />Set up wake-ups</> : <><AlarmClock className={ICON} />Edit wake-ups</>}
      </MenuItem>
      <MenuItem onSelect={() => { onClose(); onEditPersona(slug); }}><UserCog className={ICON} />Edit persona</MenuItem>
      <MenuItem onSelect={() => setMemoryOpen(true)}><BookOpen className={ICON} />Open memory</MenuItem>
      <MenuItem onSelect={() => { onClose(); onNavigate(`/agents/${encodeURIComponent(slug)}`); }}><Wrench className={ICON} />Skills</MenuItem>
      <MenuItem onSelect={() => { markRead.mutate(slug); onClose(); }}><CheckCheck className={ICON} />Mark all read</MenuItem>
      {extra?.(onClose)}
      <div className="my-1 border-t border-line" />
      {step.confirming ? (
        <MenuItem danger strong buttonRef={step.ref} onSelect={() => { onClose(); trash.mutate(slug); }}>
          <Trash2 className={ICON} />Confirm move to trash
        </MenuItem>
      ) : (
        <MenuItem danger onSelect={step.arm}><Trash2 className={ICON} />Move to trash</MenuItem>
      )}
    </MenuShell>
  );
}

type WorkspaceView = 'main' | 'rename' | 'owner';

/** New chat or terminal, Set owner agent, Make private or public, Edit persona of the owner, Rename, Pin to top, Hide from panel, Color, Open folder, Delete. */
export function WorkspaceRowMenu({ project, anchor, onClose, onNewChat, onEditPersona }: MenuProps & { project: NavProject }) {
  const id = project.id;
  const { data: workspaces } = useWorkspaces();
  const ws = workspaces?.find((w) => w.id === id);
  const [view, setView] = useState<WorkspaceView>('main');
  const [draft, setDraft] = useState(project.name);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (view === 'rename') inputRef.current?.select(); }, [view]);
  const { data: agents } = useAgents(view === 'owner');
  const update = useUpdateWorkspace();
  const setOwner = useSetWorkspaceOwner(id);
  const remove = useDeleteWorkspace();
  const { showToast } = useToast();
  const reveal = useMutation({
    mutationFn: () => revealPath(`/workspaces/${encodeURIComponent(id)}/files/reveal`, ''),
    onError: (err: Error) => showToast('error', err.message || 'Could not open the folder'),
  });
  const step = useConfirmStep();
  const owner = ws?.owner ?? null;

  const commitRename = () => {
    const name = draft.trim();
    if (name && name !== project.name) update.mutate({ id, data: { name } });
    onClose();
  };

  if (view === 'rename') {
    return (
      <MenuShell anchor={anchor} label={`Actions for ${project.name}`} onClose={onClose}>
        <div className="px-2 py-1">
          <input
            ref={inputRef}
            aria-label="New workspace name"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Consumed, as in the chat row's rename: an unconsumed Enter clicks the trigger again.
              if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            className={FIELD}
          />
          <div className="mt-1 flex justify-end gap-1">
            <button type="button" onClick={onClose} className={`${SMALL_BUTTON} text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>Cancel</button>
            <button type="button" onClick={commitRename} className={`${SMALL_BUTTON} text-accent hover:bg-[var(--accent-subtle)]`}>Save</button>
          </div>
        </div>
      </MenuShell>
    );
  }

  if (view === 'owner') {
    const packs = (agents ?? []).filter((a) => !a.external);
    const pick = (slug: string | null) => setOwner.mutate(slug, { onSuccess: onClose });
    const row = (slug: string | null, label: string) => (
      <button
        key={slug ?? 'none'}
        type="button"
        role="menuitemradio"
        aria-checked={owner === slug}
        disabled={setOwner.isPending}
        onClick={() => pick(slug)}
        className="touch-compact w-full flex items-center justify-between gap-2 px-3 py-2 text-body text-left text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg focus:outline-none focus-visible:bg-[var(--nav-hover-bg)]"
      >
        <span className="truncate">{label}</span>
        {owner === slug && <Check className={ICON} />}
      </button>
    );
    return (
      <MenuShell anchor={anchor} label={`Owner agent of ${project.name}`} onClose={onClose}>
        <div className="px-3 pt-1 pb-1.5 text-cap text-fg-2 font-semibold truncate">Owner agent</div>
        <div className="max-h-64 overflow-y-auto">
          {row(null, 'None')}
          {packs.map((a) => row(a.id, a.name))}
        </div>
        {setOwner.error && <p role="alert" className="px-3 py-1 text-cap text-err">{setOwner.error.message}</p>}
      </MenuShell>
    );
  }

  return (
    <MenuShell anchor={anchor} label={`Actions for ${project.name}`} onClose={onClose}>
      <MenuItem onSelect={() => { onClose(); onNewChat(id, anchor); }}><MessageSquarePlus className={ICON} />New chat or terminal</MenuItem>
      <MenuItem onSelect={() => setView('owner')}>
        <UserCog className={ICON} />
        <span className="flex flex-col min-w-0">
          <span>Set owner agent</span>
          <span className="text-mini opacity-80 truncate">{owner ?? 'None'}</span>
        </span>
      </MenuItem>
      {owner && <MenuItem onSelect={() => { onClose(); onEditPersona(owner); }}><Brain className={ICON} />Edit persona of {owner}</MenuItem>}
      {ws && (
        <MenuItem onSelect={() => { update.mutate({ id, data: { private: !ws.private } }); onClose(); }}>
          {ws.private ? <Globe className={ICON} /> : <Lock className={ICON} />}
          {ws.private ? 'Make public' : 'Make private'}
        </MenuItem>
      )}
      <MenuItem onSelect={() => setView('rename')}><Pencil className={ICON} />Rename</MenuItem>
      {ws && (
        <MenuItem onSelect={() => { update.mutate({ id, data: { pinned: !ws.pinned } }); onClose(); }}>
          {ws.pinned ? <PinOff className={ICON} /> : <Pin className={ICON} />}
          {ws.pinned ? 'Unpin' : 'Pin to top'}
        </MenuItem>
      )}
      {ws && (ws.hidden ? (
        <MenuItem onSelect={() => { update.mutate({ id, data: { hidden: false } }); onClose(); }}><Eye className={ICON} />Show in panel</MenuItem>
      ) : (
        <MenuItem onSelect={() => { update.mutate({ id, data: { hidden: true } }); onClose(); }}>
          <EyeOff className={ICON} />
          <span className="flex flex-col">
            <span>Hide from panel</span>
            <span className="text-mini opacity-80">Find it again under the Hidden chip</span>
          </span>
        </MenuItem>
      ))}
      {/* The eight preset colours the New workspace dialog offers; three to a row on a finger, each a 44px box. */}
      <div role="group" aria-label="Color" className="flex flex-wrap items-center gap-1.5 px-3 py-2 coarse:grid coarse:grid-cols-4 coarse:gap-1 coarse:justify-items-center">
        {PRESET_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="menuitemradio"
            aria-checked={ws?.color === c}
            aria-label={`Color ${c}`}
            title={c}
            onClick={() => { update.mutate({ id, data: { color: c } }); onClose(); }}
            className={`${TOUCH_HIT} grid place-items-center rounded-full shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
          >
            <span
              aria-hidden="true"
              className={`block w-3.5 h-3.5 coarse:w-5 coarse:h-5 rounded-full ${ws?.color === c ? 'ring-2 ring-offset-1 ring-offset-bg ring-fg-2' : ''}`}
              style={{ background: c }}
            />
          </button>
        ))}
      </div>
      <MenuItem onSelect={() => { reveal.mutate(); onClose(); }}><FolderOpen className={ICON} />Open folder</MenuItem>
      <div className="my-1 border-t border-line" />
      {step.confirming ? (
        <MenuItem danger strong buttonRef={step.ref} onSelect={() => { onClose(); remove.mutate(id); }}>
          <Trash2 className={ICON} />Confirm delete
        </MenuItem>
      ) : (
        <MenuItem danger onSelect={step.arm}><Trash2 className={ICON} />Delete</MenuItem>
      )}
    </MenuShell>
  );
}

/**
 * Open, Rename, Close with outcome (an open room), Copy outcome and Archive or Unarchive (a closed
 * one), Delete. Delete confirms in place; the server moves the room to its trash folder and refuses
 * (as it does a rename or an archive) while agents are answering in the room.
 */
export function RoomRowMenu({ room, anchor, onClose, onOpen, onDeleted }: {
  room: RoomSummary;
  anchor: HTMLElement;
  onClose: () => void;
  onOpen: (slug: string) => void;
  /** The room was deleted: the host closes its pane if it is the one open. */
  onDeleted?: (slug: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(room.title);
  const renameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) renameRef.current?.select(); }, [renaming]);
  const [outcome, setOutcome] = useState('');
  const close = useCloseRoom(room.slug);
  const update = useUpdateRoom(room.slug);
  const remove = useDeleteRoom(room.slug, onDeleted);
  const step = useConfirmStep();
  const commitRename = () => {
    const title = draft.trim();
    if (title && title !== room.title) update.mutate({ title });
    onClose();
  };
  const { showToast } = useToast();
  const open = room.status === 'open';
  // The human owner writes the conclusion; an agent owner is asked to (the server answers 202).
  const humanOwner = room.owner === 'owner';

  const copyOutcome = async () => {
    onClose();
    try {
      const text = (await fetchRoom(room.slug)).outcome?.trim() ?? '';
      if (!text) { showToast('error', 'This room has no outcome to copy'); return; }
      const result = await writeClipboardText(text);
      if (result === 'ok') showToast('success', 'Outcome copied');
      else showToast('error', result === 'absent' ? 'The clipboard needs the secure (https) address' : 'Could not copy the outcome');
    } catch (err) {
      showToast('error', (err as Error).message || 'Could not read the room');
    }
  };

  if (renaming) {
    return (
      <MenuShell anchor={anchor} label={`Actions for ${room.title}`} onClose={onClose}>
        <div className="px-2 py-1">
          <input
            ref={renameRef}
            aria-label="New room title"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Consumed, as in the chat row's rename: an unconsumed Enter clicks the trigger again.
              if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            className={FIELD}
          />
          <div className="mt-1 flex justify-end gap-1">
            <button type="button" onClick={onClose} className={`${SMALL_BUTTON} text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>Cancel</button>
            <button type="button" onClick={commitRename} className={`${SMALL_BUTTON} text-accent hover:bg-[var(--accent-subtle)]`}>Save</button>
          </div>
        </div>
      </MenuShell>
    );
  }

  if (writing) {
    return (
      <MenuShell anchor={anchor} label={`Close ${room.title}`} onClose={onClose}>
        <div className="px-2 py-1">
          <textarea
            aria-label="Your outcome"
            rows={4}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}
            className={`${FIELD} resize-none`}
          />
          <div className="mt-1 flex justify-end gap-1">
            <button type="button" onClick={onClose} className={`${SMALL_BUTTON} text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>Cancel</button>
            <button
              type="button"
              disabled={!outcome.trim()}
              onClick={() => { close.mutate(outcome.trim()); onClose(); }}
              className={`${SMALL_BUTTON} text-accent hover:bg-[var(--accent-subtle)] disabled:opacity-40`}
            >
              Close with this outcome
            </button>
          </div>
        </div>
      </MenuShell>
    );
  }

  return (
    <MenuShell anchor={anchor} label={`Actions for ${room.title}`} onClose={onClose}>
      <MenuItem onSelect={() => { onClose(); onOpen(room.slug); }}><FolderOpen className={ICON} />Open</MenuItem>
      <MenuItem onSelect={() => setRenaming(true)}><Pencil className={ICON} />Rename</MenuItem>
      {open && (
        humanOwner
          ? <MenuItem onSelect={() => setWriting(true)}><X className={ICON} />Close with outcome</MenuItem>
          : (
            <MenuItem onSelect={() => { close.mutate(undefined); onClose(); }}>
              <X className={ICON} />
              <span className="flex flex-col">
                <span>Close room</span>
                <span className="text-mini opacity-80">Its owner writes the outcome</span>
              </span>
            </MenuItem>
          )
      )}
      {!open && <MenuItem onSelect={() => void copyOutcome()}><Check className={ICON} />Copy outcome</MenuItem>}
      {!open && (
        <MenuItem onSelect={() => { update.mutate({ archived: !room.archived }); onClose(); }}>
          {room.archived ? <ArchiveRestore className={ICON} /> : <Archive className={ICON} />}
          {room.archived ? 'Unarchive' : 'Archive'}
        </MenuItem>
      )}
      <div className="my-1 border-t border-line" />
      {step.confirming ? (
        <MenuItem danger strong buttonRef={step.ref} onSelect={() => { remove.mutate(undefined); onClose(); }}>
          <Trash2 className={ICON} />Confirm delete
        </MenuItem>
      ) : (
        <MenuItem danger onSelect={step.arm}><Trash2 className={ICON} />Delete</MenuItem>
      )}
    </MenuShell>
  );
}
