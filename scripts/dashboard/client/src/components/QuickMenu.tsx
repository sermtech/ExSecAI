import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, Star, Plus, X, Link2, Pencil, Check, ChevronUp, ChevronDown, GripVertical, Trash2, ExternalLink, FolderOpen, type LucideIcon } from 'lucide-react';
import { SPRINGS, springTo } from '../lib/motion';
import { useFavorites, useFavoriteCommands } from '../hooks/useFavorites';
import { useLaunchFavorite } from '../hooks/useLaunchFavorite';
import { usePrompts } from '../hooks/usePrompts';
import { useIsMobile } from '../hooks/useIsMobile';
import { allPages } from '../lib/nav-groups';
import {
  ALL_TAB, FAVORITE_TYPE_ICON, GROUP_MAX, groupsOf, hotkeyFor, normalizeUrlInput, reorderWithin, slotForKey,
  suggestPageLabel, visibleFavorites,
} from '../lib/favorites-model';
import BottomSheet from './ui/BottomSheet';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Field';
import { HOVER_REVEAL, TOUCH_HIT } from './ui/touch';
import type { Favorite } from '../lib/types/favorite';

interface QuickMenuProps {
  onClose: () => void;
  /** The header button that opened the menu; re-measured on resize so the panel follows it. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Open straight in Edit mode (Home's "Notes and links" Edit). */
  startEditing?: boolean;
}

const PANEL_WIDTH = 420;
/**
 * The popover tier every other anchored popover in the app uses (DropdownMenu,
 * ModelPicker, NavMenus). At 60 the panel tied with the floating agent dock and
 * lost to every surface at 70 and above.
 */
const POPOVER_Z = 9999;

const ICON_BTN = `${TOUCH_HIT} grid place-items-center p-1 rounded text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] active:opacity-70 disabled:opacity-30`;

function taskDetailPath(name: string): string {
  return name.includes('/') ? `/tasks/by-name/${name}` : `/tasks/${encodeURIComponent(name)}`;
}

/** Read the Files page's active tab path from localStorage (for "Add this page"). */
function activeFilePath(): string | null {
  try {
    const raw = localStorage.getItem('files.openTabs');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.activePath === 'string' ? parsed.activePath : null;
  } catch {
    return null;
  }
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** The inline "add a page or link" form. */
interface AddForm {
  kind: 'page' | 'url';
  label: string;
  ref: string;
  group: string;
}

export default function QuickMenu({ onClose, anchorRef, startEditing = false }: QuickMenuProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const isMobile = useIsMobile();
  const { data: favorites } = useFavorites();
  const { data: prompts } = usePrompts();
  const { add, remove, reorder, update } = useFavoriteCommands();
  const launch = useLaunchFavorite();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<string>(ALL_TAB);
  const [editing, setEditing] = useState(startEditing);
  const [form, setForm] = useState<AddForm | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const all = useMemo(() => favorites || [], [favorites]);
  const groups = useMemo(() => groupsOf(all), [all]);
  // A tab whose last member left its group falls back to All rather than showing nothing.
  const activeTab = tab === ALL_TAB || groups.includes(tab) ? tab : ALL_TAB;
  const visible = useMemo(() => visibleFavorites(all, activeTab, query), [all, activeTab, query]);

  const doLaunch = (fav: Favorite) => {
    launch(fav);
    onClose();
  };

  // Follow the trigger: measured on open and again whenever the window resizes
  // (dragging a split-screen divider moved the button out from under the panel).
  useLayoutEffect(() => {
    if (isMobile) return;
    const measure = () => setAnchor(anchorRef.current?.getBoundingClientRect() ?? null);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anchorRef, isMobile]);

  // Desktop only: focus search. On a phone that would raise the keyboard over
  // half the sheet before the user has asked to type.
  useEffect(() => {
    if (isMobile) return;
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [isMobile]);

  // Desktop dismissal. The bottom sheet owns its own Escape, scrim tap and drag.
  useEffect(() => {
    if (isMobile) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (form) setForm(null);
      else onClose();
    }
    function onClickAway(e: MouseEvent) {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      // The trigger toggles the menu itself; closing here too would reopen it on click.
      if (anchorRef.current?.contains(target)) return;
      onClose();
    }
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => window.addEventListener('mousedown', onClickAway), 0);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(t);
      window.removeEventListener('mousedown', onClickAway);
    };
  }, [isMobile, form, onClose, anchorRef]);

  // Mobile: the bottom sheet closes itself on Escape. With the add form open that would
  // throw away half-typed input, so close the form first, in the capture phase, before the sheet hears it.
  useEffect(() => {
    if (!isMobile || !form) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setForm(null);
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isMobile, form]);

  /*
   * Number keys inside the menu fire the CURRENT TAB's slots, so each group has
   * its own 1-9 and 0. The search box keeps digits once something is typed in
   * it; with the box empty a digit is a launch, which is the only reading that
   * lets the keys work the moment the menu opens with focus in search.
   */
  useEffect(() => {
    if (editing || form) return;
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const slot = slotForKey(e.key);
      if (slot < 0) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (typing && !(el === inputRef.current && query === '')) return;
      const fav = visible[slot];
      if (!fav) return;
      e.preventDefault();
      doLaunch(fav);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /*
   * Grow out of the control that opened it (desktop popover only; the sheet
   * has its own entrance). SPRINGS.ui is critically damped: a click carries no
   * momentum, so the surface should not bounce.
   */
  useEffect(() => {
    if (isMobile) return;
    const panel = panelRef.current;
    if (!panel) return;
    panel.style.transform = 'scale(0.96)';
    panel.style.opacity = '0';
    const anim = springTo(panel, { transform: 'scale(1)', opacity: 1 }, { spring: SPRINGS.ui });
    return () => anim.stop();
  }, [isMobile]);

  const move = (from: number, to: number) => {
    const ids = reorderWithin(all, visible.map((f) => f.id), from, to);
    if (ids.join() !== all.map((f) => f.id).join()) reorder.mutate(ids);
  };

  const commitLabel = (fav: Favorite, value: string) => {
    const label = value.trim();
    if (label && label !== fav.label) update.mutate({ id: fav.id, patch: { label } });
  };

  const commitGroup = (fav: Favorite, value: string) => {
    const group = value.trim();
    if (group !== (fav.group ?? '')) update.mutate({ id: fav.id, patch: { group: group || null } });
  };

  const promptMeta = (fav: Favorite): string => {
    const p = (prompts || []).find((x) => x.id === fav.ref);
    return p?.lastUsedAt ? `last used ${new Date(p.lastUsedAt).toLocaleDateString()}` : '';
  };

  const goTo = (path: string) => {
    navigate(path);
    onClose();
  };

  const secondaryFor = (fav: Favorite): { label: string; icon: LucideIcon; onClick: () => void } | null => {
    if (fav.type === 'prompt') return { label: 'Edit', icon: Pencil, onClick: () => goTo('/prompts') };
    if (fav.type === 'task') return { label: 'Open', icon: ExternalLink, onClick: () => goTo(taskDetailPath(fav.ref)) };
    if (fav.type === 'file') return { label: 'Reveal', icon: FolderOpen, onClick: () => goTo(`/files?path=${encodeURIComponent(fav.ref)}`) };
    return null;
  };

  const groupForNew = activeTab === ALL_TAB ? '' : activeTab;
  // On the Files page "Add this page" pins the open FILE; anywhere else it pins the route.
  const filePath = location.pathname === '/files' ? activeFilePath() : null;
  const addThisPage = () => {
    if (filePath) {
      add.mutate({ type: 'file', ref: filePath, label: basename(filePath), group: groupForNew || undefined });
      return;
    }
    setForm({
      kind: 'page',
      label: suggestPageLabel(location.pathname, allPages),
      ref: location.pathname + location.search,
      group: groupForNew,
    });
  };

  const saveForm = () => {
    if (!form) return;
    const label = form.label.trim();
    const ref = form.kind === 'url' ? normalizeUrlInput(form.ref) : form.ref;
    if (!label || !form.ref.trim()) return;
    add.mutate(
      { type: form.kind, ref, label, group: form.group.trim() || undefined },
      { onSuccess: () => setForm(null) },
    );
  };

  const groupList = (
    <datalist id="quick-menu-groups">
      {groups.map((g) => <option key={g} value={g} />)}
    </datalist>
  );

  const header = (
    <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-line shrink-0">
      <Search className="w-4 h-4 text-fg-2 shrink-0" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search shortcuts..."
        aria-label="Search shortcuts"
        className="flex-1 min-w-0 bg-transparent border-0 outline-none text-sm coarse:text-lead coarse:min-h-11 placeholder:text-fg-2"
      />
      <Button
        size="sm"
        variant="ghost"
        icon={editing ? Check : Pencil}
        pressed={editing}
        onClick={() => { setEditing((v) => !v); setForm(null); }}
        disabled={all.length === 0}
      >
        {editing ? 'Done' : 'Edit'}
      </Button>
      <IconButton icon={X} label="Close quick menu" size="sm" onClick={onClose} />
    </div>
  );

  const tabs = groups.length > 0 && (
    <div role="tablist" aria-label="Shortcut groups" className="flex gap-1.5 px-3.5 py-2 overflow-x-auto shrink-0 border-b border-line">
      {[ALL_TAB, ...groups].map((g) => {
        const selected = g === activeTab;
        return (
          <button
            key={g}
            role="tab"
            aria-selected={selected}
            onClick={() => setTab(g)}
            className={`${TOUCH_HIT} h-6 px-2.5 rounded-full text-cap font-medium whitespace-nowrap transition-colors ${selected
              ? 'bg-accent/15 text-accent'
              : 'text-fg-2 hover:bg-[var(--nav-hover-bg)]'}`}
          >
            {g === ALL_TAB ? 'All' : g}
          </button>
        );
      })}
    </div>
  );

  const normalRow = (fav: Favorite, i: number) => {
    const Icon = FAVORITE_TYPE_ICON[fav.type];
    const key = hotkeyFor(i);
    const meta = fav.type === 'prompt' ? promptMeta(fav) : fav.ref;
    const secondary = secondaryFor(fav);
    return (
      <div key={fav.id} className="group flex items-center gap-1 pr-3.5 min-w-0 hover:bg-[var(--nav-hover-bg)]">
        <button
          onClick={() => doLaunch(fav)}
          className="flex-1 flex items-center gap-2.5 pl-3.5 py-2 min-w-0 text-left"
          title={fav.label}
        >
          <Icon className="w-4 h-4 text-fg-2 shrink-0" />
          <span className="flex flex-col min-w-0 flex-1">
            <span className="text-body font-medium truncate">{fav.label}</span>
            {meta && <span className="text-mini font-mono text-fg-muted truncate">{meta}</span>}
          </span>
          {activeTab === ALL_TAB && fav.group && (
            <span className="text-micro text-fg-muted shrink-0 max-w-[30%] truncate">{fav.group}</span>
          )}
          {key && !isMobile && (
            <kbd className="text-micro font-mono text-fg-muted border border-line rounded px-1 shrink-0">{key}</kbd>
          )}
        </button>
        {secondary && (
          // Hover-revealed on a mouse; always shown where there is no hover
          // (touch). A ghost icon, not an outlined button: a column of bordered
          // buttons out-shouted the rows they belong to (SHELL-23).
          <IconButton
            icon={secondary.icon}
            size="sm"
            label={`${secondary.label} ${fav.label}`}
            onClick={secondary.onClick}
            className={`shrink-0 ${HOVER_REVEAL}`}
          />
        )}
      </div>
    );
  };

  const editRow = (fav: Favorite, i: number) => {
    const Icon = FAVORITE_TYPE_ICON[fav.type];
    return (
      <div
        key={fav.id}
        draggable={!isMobile}
        onDragStart={() => setDragFrom(i)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => { if (dragFrom !== null) move(dragFrom, i); setDragFrom(null); }}
        onDragEnd={() => setDragFrom(null)}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 min-w-0 ${dragFrom === i ? 'opacity-50' : ''}`}
      >
        {!isMobile && <GripVertical className="w-4 h-4 text-fg-muted shrink-0 cursor-grab" aria-hidden="true" />}
        <div className="flex flex-col shrink-0">
          <button onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${fav.label} up`} className={ICON_BTN}>
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => move(i, i + 1)} disabled={i === visible.length - 1} aria-label={`Move ${fav.label} down`} className={ICON_BTN}>
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
        <Icon className="w-4 h-4 text-fg-2 shrink-0" />
        <div className="flex flex-col sm:flex-row gap-1 flex-1 min-w-0">
          <Input
            key={`label-${fav.label}`}
            defaultValue={fav.label}
            aria-label={`Name of ${fav.label}`}
            onBlur={(e) => commitLabel(fav, e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            className="min-w-0 flex-1"
          />
          <Input
            key={`group-${fav.group ?? ''}`}
            defaultValue={fav.group ?? ''}
            placeholder="Group"
            maxLength={GROUP_MAX}
            list="quick-menu-groups"
            aria-label={`Group of ${fav.label}`}
            onBlur={(e) => commitGroup(fav, e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            className="min-w-0 sm:w-28"
          />
        </div>
        <button onClick={() => remove.mutate(fav.id)} aria-label={`Remove ${fav.label}`} className={`${ICON_BTN} hover:text-err`}>
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    );
  };

  const list = (
    <div className="overflow-y-auto flex-1 min-h-0">
      {all.length === 0 ? (
        <div className="px-4 py-8 text-center text-cap text-fg-2">
          Star a prompt, task, or file, or add a page or link below.
        </div>
      ) : visible.length === 0 ? (
        <div className="px-4 py-6 text-center text-cap text-fg-2">No shortcuts match.</div>
      ) : (
        <>
          {!editing && !isMobile && (
            <div className="px-3.5 pt-2 pb-1 text-micro text-fg-muted">
              Press 1-9, 0 to run the first ten{activeTab === ALL_TAB ? '' : ` in ${activeTab}`}
            </div>
          )}
          {editing && (
            <div className="px-3.5 pt-2 pb-1 text-micro text-fg-muted">
              {isMobile ? 'Use the arrows to reorder.' : 'Drag or use the arrows to reorder.'} Type a group name to create a group.
            </div>
          )}
          <div className="pb-1">
            {visible.map((fav, i) => (editing ? editRow(fav, i) : normalRow(fav, i)))}
          </div>
        </>
      )}
    </div>
  );

  const addForm = form && (
    <form
      onSubmit={(e) => { e.preventDefault(); saveForm(); }}
      className="flex flex-col gap-1.5 px-3.5 py-2.5 border-t border-line shrink-0"
    >
      <div className="text-cap font-semibold text-fg-2">
        {form.kind === 'url' ? 'Add a link' : 'Add this page'}
      </div>
      <Input
        autoFocus={!isMobile}
        value={form.label}
        onChange={(e) => setForm({ ...form, label: e.target.value })}
        placeholder="Name"
        aria-label="Shortcut name"
      />
      {form.kind === 'url' ? (
        <Input
          value={form.ref}
          onChange={(e) => setForm({ ...form, ref: e.target.value })}
          placeholder="https://..."
          aria-label="Link address"
          inputMode="url"
        />
      ) : (
        <div className="text-mini font-mono text-fg-muted truncate" title={form.ref}>{form.ref}</div>
      )}
      <Input
        value={form.group}
        onChange={(e) => setForm({ ...form, group: e.target.value })}
        placeholder="Group (optional)"
        maxLength={GROUP_MAX}
        list="quick-menu-groups"
        aria-label="Shortcut group"
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={!form.label.trim() || !form.ref.trim() || add.isPending}
        >
          Save
        </Button>
      </div>
    </form>
  );

  const footer = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2.5 border-t border-line shrink-0">
      <Button size="sm" variant="ghost" icon={Plus} onClick={() => goTo('/tasks/new')}>New task</Button>
      <Button size="sm" variant="ghost" icon={Plus} onClick={() => goTo('/prompts')}>New prompt</Button>
      <span className="flex-1" />
      <Button size="sm" variant="ghost" icon={Link2} onClick={() => setForm({ kind: 'url', label: '', ref: '', group: groupForNew })}>
        Add link
      </Button>
      <Button size="sm" variant="ghost" icon={Star} onClick={addThisPage} title={filePath ? 'Pin the open file' : 'Pin this page'}>
        Add this page
      </Button>
    </div>
  );

  const content: ReactNode = (
    <>
      {groupList}
      {header}
      {tabs}
      {list}
      {addForm}
      {footer}
    </>
  );

  if (isMobile) {
    return createPortal(
      // --bg-secondary is translucent in every theme; the popover hides that
      // behind a blur, the sheet has none, so it takes the opaque page colour.
      <BottomSheet onClose={onClose} label="Quick shortcuts" className="!bg-bg">
        <div className="flex flex-col -mx-4 -mb-4 max-h-[80dvh]">{content}</div>
      </BottomSheet>,
      document.body,
    );
  }

  const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
  const left = anchor ? Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)) : 8;
  const top = anchor ? anchor.bottom + 6 : 52;
  /*
   * Where the growth starts, in the panel's own coordinates. `left` is clamped
   * to the viewport, so measure from the trigger's centre back to the panel's
   * left edge to keep the origin under the button whether the clamp fired or not.
   */
  const originX = anchor ? Math.max(0, Math.min(width, anchor.left + anchor.width / 2 - left)) : 0;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Quick shortcuts"
      className="fixed flex flex-col rounded-lg border border-line overflow-hidden"
      style={{
        left,
        top,
        width,
        maxHeight: `calc(100dvh - ${top + 12}px)`,
        transformOrigin: `${originX}px top`,
        zIndex: POPOVER_Z,
        background: 'var(--bg-secondary)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        boxShadow: '0 12px 32px rgba(0,0,0,0.35)',
      }}
    >
      {content}
    </div>,
    document.body,
  );
}
