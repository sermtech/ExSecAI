import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, Check, FolderInput, Pencil, Pin, PinOff, Trash2, X } from 'lucide-react';
import { TERMINAL_COLORS, TERMINAL_NAME_MAX } from '../../../lib/api/terminal';
import type { Harness, NavChat, NavDetail } from './types';
import { harnessChipLabel } from './nav-model';
import { TOUCH_HIT } from '../touch';
import BottomSheet from '../../ui/BottomSheet';

/**
 * The navigator's two small menus, anchored to the button that opened them:
 * a chat row's actions (rename / pin / archive / delete -- the actions the
 * retired ChatHistoryPanel carried) and the "which harness" choice a New chat
 * asks. Portaled to <body> so the panel's overflow never clips them.
 */

const MENU_WIDTH = 184;

function anchorLeft(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  return Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8));
}

/**
 * Below the trigger, or ABOVE it when below would run off the bottom of the
 * window; pinned to the top edge when neither fits. Found in a real browser
 * (2026-10-09): the + of a project low in the navigator opened its menu at the
 * window's bottom edge, with the Terminal item out of reach.
 */
function menuTop(anchor: DOMRect, menuHeight: number, viewportHeight: number) {
  const below = anchor.bottom + 4;
  if (below + menuHeight <= viewportHeight - 8) return below;
  return Math.max(8, anchor.top - 4 - menuHeight);
}

/**
 * A finger is the PRIMARY pointer: the menu opens as a bottom sheet (CHAT-13,
 * DESIGN-SYSTEM section 9). The same test as DropdownMenu's
 * `primaryPointerIsCoarse`, which is not exported; the second query keeps a
 * matchMedia stub that answers true to everything on the desktop path.
 */
function primaryPointerIsCoarse(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
}

export function MenuShell({ anchor, label, onClose, children }: {
  anchor: HTMLElement;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const left = anchorLeft(anchor);
  const containerRef = useRef<HTMLDivElement>(null);
  const [asSheet] = useState(primaryPointerIsCoarse);

  // The vertical position needs the menu's own height, so it is set here,
  // after layout and before paint -- the menu is never seen in the wrong place.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || asSheet) return;
    el.style.top = `${menuTop(anchor.getBoundingClientRect(), el.offsetHeight, window.innerHeight)}px`;
  }, [anchor, asSheet]);

  // Move focus INTO the menu on open (its first actionable row), and give it
  // back to the trigger button on close -- a mouse-only affordance otherwise,
  // since a keyboard user who opens the menu is never placed inside it.
  useEffect(() => {
    const first = containerRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], input',
    );
    first?.focus();
    return () => { anchor.focus(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for this menu's mount/unmount; anchor is stable for its lifetime
  }, []);

  useEffect(() => {
    // preventDefault so ChatPanel's own Escape listener (which closes an
    // overlaid pane behind this menu) can tell this Escape was already
    // consumed and not also close the pane underneath -- see
    // components/chat/AGENTS.md "Escape precedence".
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (asSheet) {
    // The SAME menu (role, items, focus, Escape) in a bottom sheet, its rows
    // the sheet's full width.
    return (
      <BottomSheet label={label} onClose={onClose}>
        <div ref={containerRef} role="menu" aria-label={label} className="-mx-4">
          {children}
        </div>
      </BottomSheet>
    );
  }
  return createPortal(
    <>
      <div className="fixed inset-0 z-max" onClick={onClose} data-testid="nav-menu-backdrop" />
      <div
        ref={containerRef}
        role="menu"
        aria-label={label}
        className="fixed z-max rounded-lg border border-line-strong bg-bg py-1 shadow-lg"
        style={{ left, width: MENU_WIDTH }}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

const ITEM = 'touch-compact w-full flex items-center gap-2 px-3 py-2 text-body text-left focus:outline-none focus-visible:bg-[var(--nav-hover-bg)]';

export function MenuItem({ onSelect, danger, strong, strongAccent, disabled, buttonRef, children }: {
  onSelect: () => void;
  danger?: boolean;
  /** A filled danger item: the armed second step of a destructive action. */
  strong?: boolean;
  /** A filled accent item: the armed second step of an action that costs something but destroys nothing. */
  strongAccent?: boolean;
  /** Shown but inert; say why in `children`. */
  disabled?: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={`${ITEM} ${disabled
        ? 'text-fg-muted opacity-60 cursor-default'
        : strongAccent
        ? 'font-semibold text-accent bg-[var(--accent-subtle)] hover:opacity-90'
        : strong
        ? 'font-semibold text-on-err bg-err hover:opacity-90 focus-visible:bg-err'
        : danger
        ? 'text-err hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]'
        : 'text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg'}`}
    >
      {children}
    </button>
  );
}

export interface ChatRowMenuProps {
  chat: NavChat;
  anchor: HTMLElement;
  onClose: () => void;
  onRename: (title: string) => void;
  onSetPinned: (pinned: boolean) => void;
  onSetArchived: (archived: boolean) => void;
  /** Called only after the person confirmed; the caller performs the delete. */
  onDelete: () => void;
  /** The workspaces this chat can move to. Absent or empty (a General or agent chat, or no other workspace) = no item. */
  moveTargets?: readonly { id: string; name: string }[];
  onMove?: (toProjectId: string) => void;
}

/**
 * A chat row's action menu. Rename swaps the menu for an inline field. Delete
 * confirms IN PLACE: the item turns into "Confirm delete" under the cursor, so
 * the second click needs no mouse travel (a centred dialog did); Escape or a
 * click outside cancels. Move to workspace swaps the menu for the list of the
 * other workspaces; picking one moves the chat there.
 */
export function ChatRowMenu({
  chat, anchor, onClose, onRename, onSetPinned, onSetArchived, onDelete, moveTargets, onMove,
}: ChatRowMenuProps) {
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const canMove = !!onMove && !!moveTargets && moveTargets.length > 0;
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState(chat.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (renaming) inputRef.current?.select(); }, [renaming]);
  useEffect(() => { if (confirming) confirmRef.current?.focus(); }, [confirming]);

  const commit = () => {
    const title = draft.trim();
    if (title && title !== chat.title) onRename(title);
    onClose();
  };

  if (moving && canMove) {
    return (
      <MenuShell anchor={anchor} label={`Move ${chat.title} to a workspace`} onClose={onClose}>
        <div className="px-3 pt-1 pb-1.5 text-cap text-fg-2 font-semibold truncate">Move to workspace</div>
        <div className="max-h-64 overflow-y-auto">
          {moveTargets.map((t) => (
            <MenuItem key={t.id} onSelect={() => { onMove(t.id); onClose(); }}><span className="truncate">{t.name}</span></MenuItem>
          ))}
        </div>
      </MenuShell>
    );
  }

  return (
    <MenuShell anchor={anchor} label={`Actions for ${chat.title}`} onClose={onClose}>
      {renaming ? (
        <div className="px-2 py-1">
          <input
            ref={inputRef}
            aria-label="New chat title"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // preventDefault on Enter (CHAT-12): the commit closes the menu and
              // focus goes back to the row's "More options" button, where an
              // unconsumed Enter clicked it and opened the menu again.
              if (e.key === 'Enter') { e.preventDefault(); commit(); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            className="w-full rounded-md border border-[var(--border-focus)] bg-[var(--bg-input)] px-2 py-1 text-body outline-none"
          />
          <div className="mt-1 flex justify-end gap-1">
            <button type="button" onClick={onClose} className={`${TOUCH_HIT} rounded-md px-2 py-0.5 text-cap text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>Cancel</button>
            <button type="button" onClick={commit} className={`${TOUCH_HIT} rounded-md px-2 py-0.5 text-cap text-accent hover:bg-[var(--accent-subtle)]`}>Save</button>
          </div>
        </div>
      ) : (
        <>
          <MenuItem onSelect={() => setRenaming(true)}><Pencil className="w-3.5 h-3.5" />Rename</MenuItem>
          <MenuItem onSelect={() => { onSetPinned(!chat.pinned); onClose(); }}>
            {chat.pinned ? <><PinOff className="w-3.5 h-3.5" />Unpin</> : <><Pin className="w-3.5 h-3.5" />Pin</>}
          </MenuItem>
          <MenuItem onSelect={() => { onSetArchived(!chat.archived); onClose(); }}>
            {chat.archived ? <><ArchiveRestore className="w-3.5 h-3.5" />Unarchive</> : <><Archive className="w-3.5 h-3.5" />Archive</>}
          </MenuItem>
          {canMove && <MenuItem onSelect={() => setMoving(true)}><FolderInput className="w-3.5 h-3.5" />Move to workspace</MenuItem>}
          <div className="my-1 border-t border-line" />
          {confirming ? (
            <MenuItem danger strong buttonRef={confirmRef} onSelect={() => { onClose(); onDelete(); }}>
              <Trash2 className="w-3.5 h-3.5" />Confirm delete
            </MenuItem>
          ) : (
            <MenuItem danger onSelect={() => setConfirming(true)}>
              <Trash2 className="w-3.5 h-3.5" />Delete
            </MenuItem>
          )}
        </>
      )}
    </MenuShell>
  );
}

export interface TerminalRowMenuProps {
  name: string;
  color: string | null;
  anchor: HTMLElement;
  onClose: () => void;
  onRename: (name: string) => void;
  onSetColor: (color: string | null) => void;
  /** Ends the shell. The caller confirms a running command first
   *  (`useTerminalRowActions#close`), so this item does not confirm in place. */
  onCloseTerminal: () => void;
}

/**
 * A terminal row's action menu -- the terminal variant of ChatRowMenu, used by
 * the chat panel's projects pane and the project page's history pane. Rename
 * swaps in a field (the server's 40-character cap), Color is the eight
 * TERMINAL_COLORS plus none, and Close terminal ENDS THE SHELL, which its label
 * says: a tab's close only hides the terminal.
 */
export function TerminalRowMenu({
  name, color, anchor, onClose, onRename, onSetColor, onCloseTerminal,
}: TerminalRowMenuProps) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) inputRef.current?.select(); }, [renaming]);

  const commit = () => {
    const next = draft.trim();
    if (next && next !== name) onRename(next);
    onClose();
  };

  return (
    <MenuShell anchor={anchor} label={`Actions for ${name}`} onClose={onClose}>
      {renaming ? (
        <div className="px-2 py-1">
          <input
            ref={inputRef}
            aria-label="New terminal name"
            value={draft}
            maxLength={TERMINAL_NAME_MAX}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Consumed: closing hands focus back to the row's menu button,
              // and an unconsumed Enter goes on to click it -- the menu
              // reopened after every rename (found in a real browser).
              if (e.key === 'Enter') { e.preventDefault(); commit(); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            className="w-full rounded-md border border-[var(--border-focus)] bg-[var(--bg-input)] px-2 py-1 text-body outline-none"
          />
          <div className="mt-1 flex justify-end gap-1">
            <button type="button" onClick={onClose} className={`${TOUCH_HIT} rounded-md px-2 py-0.5 text-cap text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>Cancel</button>
            <button type="button" onClick={commit} className={`${TOUCH_HIT} rounded-md px-2 py-0.5 text-cap text-accent hover:bg-[var(--accent-subtle)]`}>Save</button>
          </div>
        </div>
      ) : (
        <>
          <MenuItem onSelect={() => setRenaming(true)}><Pencil className="w-3.5 h-3.5" />Rename</MenuItem>
          {/* One row with a mouse (14px swatches); on a finger each swatch is a
              44px hit box around a 20px disc, three to a row -- nine 44px boxes
              in one row would need 444px of this 184px menu. */}
          <div role="group" aria-label="Color" className="flex items-center gap-1.5 px-3 py-2 coarse:grid coarse:grid-cols-3 coarse:gap-1 coarse:justify-items-center">
            {[...TERMINAL_COLORS, null].map((c) => (
              <button
                key={c ?? 'none'}
                type="button"
                role="menuitemradio"
                aria-checked={color === c}
                aria-label={c ? `Color ${c}` : 'No color'}
                title={c ?? 'No color'}
                onClick={() => { onSetColor(c); onClose(); }}
                className={`${TOUCH_HIT} grid place-items-center rounded-full shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
              >
                <span
                  aria-hidden="true"
                  className={`block w-3.5 h-3.5 coarse:w-5 coarse:h-5 rounded-full ${
                    color === c ? 'ring-2 ring-offset-1 ring-offset-bg ring-fg-2' : ''
                  }`}
                  style={c
                    ? { background: `var(--term-color-${c})` }
                    : { boxShadow: 'inset 0 0 0 1px var(--text-muted)' }}
                />
              </button>
            ))}
          </div>
          <div className="my-1 border-t border-line" />
          <MenuItem danger onSelect={() => { onClose(); onCloseTerminal(); }}>
            <X className="w-3.5 h-3.5 shrink-0" />
            <span className="flex flex-col">
              <span>Close terminal</span>
              <span className="text-mini opacity-80">Ends the shell</span>
            </span>
          </MenuItem>
        </>
      )}
    </MenuShell>
  );
}

export type ChatHarness = Exclude<Harness, 'terminal'>;

const HARNESS_LABEL: Record<Harness, string> = { pi: 'Pi', 'claude-code': 'Claude Code', terminal: 'Terminal' };

/** The "Discard this chat and start new" offer: the chat ON SCREEN, which the
 *  caller passes only when it is in this menu's project and has messages. */
export interface DiscardOffer {
  title: string;
  /** Shown instead of acting (a reply is running). */
  blockedReason?: string;
  /** Called only after the person confirmed; the caller starts the new chat and deletes this one. */
  onConfirm: () => void;
}

/** "New in <project>": a chat on a harness, or a terminal (a shell in the
 *  project's directory), and -- when offered -- discarding the chat on screen
 *  for a new one. The discard confirms IN PLACE, exactly as a row's Delete. */
export function HarnessMenu({ anchor, projectName, onClose, onPick, discard, chatsOnly = false }: {
  anchor: HTMLElement;
  projectName: string;
  onClose: () => void;
  onPick: (harness: Harness) => void;
  discard?: DiscardOffer;
  /** Chats only, no terminal: Chief's group has no directory of its own to open a shell in. */
  chatsOnly?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirming) confirmRef.current?.focus(); }, [confirming]);
  const item = (h: Harness) => (
    <MenuItem key={h} onSelect={() => { onPick(h); onClose(); }}>
      <span className="font-mono text-mini border border-line-strong rounded-md px-1">{harnessChipLabel(h)}</span>
      {HARNESS_LABEL[h]}
    </MenuItem>
  );
  return (
    <MenuShell anchor={anchor} label={`New in ${projectName}`} onClose={onClose}>
      <div className="px-3 pt-1 pb-1.5 text-cap text-fg-2 font-semibold truncate">
        New in {projectName}
      </div>
      {item('pi')}
      {item('claude-code')}
      {!chatsOnly && <div className="my-1 border-t border-line" />}
      {!chatsOnly && item('terminal')}
      {discard && (
        <>
          <div className="my-1 border-t border-line" />
          {discard.blockedReason ? (
            <MenuItem disabled onSelect={() => {}}>
              <span className="flex flex-col">
                <span>Discard this chat and start new</span>
                <span className="text-mini">{discard.blockedReason}</span>
              </span>
            </MenuItem>
          ) : confirming ? (
            <MenuItem danger strong buttonRef={confirmRef} onSelect={() => { onClose(); discard.onConfirm(); }}>
              <Trash2 className="w-3.5 h-3.5" />{`Confirm: discard "${discard.title}"`}
            </MenuItem>
          ) : (
            <MenuItem danger onSelect={() => setConfirming(true)}>
              <Trash2 className="w-3.5 h-3.5" />Discard this chat and start new
            </MenuItem>
          )}
        </>
      )}
    </MenuShell>
  );
}

function RadioItem({ selected, onSelect, children }: { selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onSelect}
      className={`${ITEM} justify-between ${
        selected
          ? 'text-fg'
          : 'text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg'
      }`}
    >
      <span>{children}</span>
      {selected && <Check className="w-3.5 h-3.5" />}
    </button>
  );
}

function CheckboxItem({ checked, onToggle, children }: { checked: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={onToggle}
      className={`${ITEM} justify-between text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg`}
    >
      <span>{children}</span>
      {checked && <Check className="w-3.5 h-3.5" />}
    </button>
  );
}

const DETAIL_LABEL: Record<NavDetail, string> = { compact: 'Compact', standard: 'Standard', detailed: 'Detailed' };

export interface ViewMenuProps {
  anchor: HTMLElement;
  onClose: () => void;
  detail: NavDetail;
  onSetDetail: (detail: NavDetail) => void;
  focus: boolean;
  onSetFocus: (focus: boolean) => void;
  /** Every project collapsed, focus off. */
  onCollapseAll: () => void;
  /** Every project expanded, focus off. */
  onExpandAll: () => void;
}

/**
 * The navigator pane header's "View" button menu: list density (three radio
 * items), the Folders focus toggle, then the two one-shot actions
 * (components/chat/AGENTS.md "Folders" / "THE CONTROL"). Picking a density or
 * toggling focus applies immediately and leaves the menu open, so trying a
 * few settings back to back does not mean reopening it each time; Collapse
 * all / Expand all are one-shot and close it.
 */
export function ViewMenu({
  anchor, onClose, detail, onSetDetail, focus, onSetFocus, onCollapseAll, onExpandAll,
}: ViewMenuProps) {
  return (
    <MenuShell anchor={anchor} label="List view options" onClose={onClose}>
      <div role="group" aria-label="List density">
        {(['compact', 'standard', 'detailed'] as const).map((d) => (
          <RadioItem key={d} selected={detail === d} onSelect={() => onSetDetail(d)}>{DETAIL_LABEL[d]}</RadioItem>
        ))}
      </div>
      <div className="my-1 border-t border-line" />
      <CheckboxItem checked={focus} onToggle={() => onSetFocus(!focus)}>Focus</CheckboxItem>
      <div className="my-1 border-t border-line" />
      <MenuItem onSelect={() => { onCollapseAll(); onClose(); }}>Collapse all</MenuItem>
      <MenuItem onSelect={() => { onExpandAll(); onClose(); }}>Expand all</MenuItem>
    </MenuShell>
  );
}
