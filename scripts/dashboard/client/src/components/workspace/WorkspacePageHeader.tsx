import { ChevronLeft, CalendarClock, Repeat2, MessageCircleQuestion, Terminal as TerminalIcon, MessageSquare, BookOpen, PenTool, Users, MoreHorizontal, type LucideIcon } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { OverflowMenu } from '../ui/OverflowMenu';

export type WorkspaceSurface = 'agent' | 'terminal' | 'lessons' | 'draw';
export type WorkspaceDrawer = 'automations' | 'ralph' | 'councils';

export interface WorkspacePageHeaderProps {
  /** null while the workspace record is still loading (the page does not wait for it). */
  name: string | null;
  color: string;
  directory: string;
  surface: WorkspaceSurface;
  onSurfaceChange: (surface: WorkspaceSurface) => void;
  rightDrawer: WorkspaceDrawer | null;
  onToggleDrawer: (drawer: WorkspaceDrawer) => void;
  ralphCount: number;
  onBack: () => void;
  onOpenChat: () => void;
  /** useIsCompact(): icon-only tabs and one overflow menu for the actions. */
  compact: boolean;
}

const SURFACES: Array<{ id: WorkspaceSurface; label: string; icon: LucideIcon }> = [
  { id: 'agent', label: 'Agent', icon: MessageCircleQuestion },
  { id: 'terminal', label: 'Terminal', icon: TerminalIcon },
  { id: 'lessons', label: 'Lessons', icon: BookOpen },
  { id: 'draw', label: 'Draw', icon: PenTool },
];

// A segmented tab: 30px with a mouse, a 44px box on a finger. The square
// before: layer is the WebKit rounded hit-test fix (ui/AGENTS.md). Calm
// (2026-10-27): the active segment is bg-surface-2 text-fg, never an accent fill.
// Icon-only tabs keep a 32px box with a mouse too: at 820 they had shrunk to
// 16px icons that touched (CODE-10).
const TAB_BASE =
  "relative inline-flex items-center justify-center gap-1.5 h-7 rounded-md text-cap font-medium " +
  "before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11 " +
  'transition-press duration-100 active:scale-[0.97]';

/**
 * The workspace page's slim header: back, the workspace's colour dot, name and
 * folder, then the surface tabs and the workspace-wide drawers (Automations,
 * Ralph loops, Councils) plus the chat entry point (there is no floating chat
 * button; this header is the page's own way in).
 *
 * The row never wraps and the page is overflow-hidden, so on a compact width
 * the tabs drop their words (each keeps its name as aria-label and title), the
 * folder path hides, and the four actions fold into one overflow menu. Before
 * that the actions sat past the right edge of a phone, unreachable.
 *
 * The NAME wins over the path (CODE-09): the path gives way first and hides
 * below a 56rem header (a container query on the header's own wrapper, so a
 * docked chat panel counts), where it used to keep its width while the name
 * shrank to "co...".
 */
export default function WorkspacePageHeader({
  name, color, directory, surface, onSurfaceChange, rightDrawer, onToggleDrawer,
  ralphCount, onBack, onOpenChat, compact,
}: WorkspacePageHeaderProps) {
  const ralphLabel = ralphCount > 0 ? `Ralph loops (${ralphCount})` : 'Ralph loops';
  const shownName = name ?? 'Loading...';
  return (
    // @container on this wrapper only: the page root holds fixed drawers, and a
    // container would become their containing block (DESIGN-SYSTEM rule A3).
    <div className="@container shrink-0 relative z-sticky">
    <div className="h-12 coarse:h-14 flex items-center gap-2 px-3 coarse:px-1 border-b border-line bg-bg">
      <IconButton icon={ChevronLeft} label="Back to workspaces" size="sm" onClick={onBack} className="shrink-0" />
      <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
      <span
        className={`min-w-[3rem] truncate font-semibold ${name === null ? 'text-fg-muted' : 'text-fg'} ${compact ? 'text-title' : 'text-body'}`}
        title={name ?? undefined}
      >
        {shownName}
      </span>
      {!compact && directory && (
        <span className="min-w-0 shrink-[1000] text-cap text-fg-muted font-mono truncate @max-[56rem]:hidden" title={directory}>{directory}</span>
      )}

      <span className="ml-auto" />

      <div
        className="shrink-0 inline-flex items-center gap-0.5 coarse:gap-1 p-0.5 rounded-lg border border-line bg-bg"
        role="tablist"
        aria-label="Workspace surface"
      >
        {SURFACES.map((s) => {
          const active = surface === s.id;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={compact ? s.label : undefined}
              title={compact ? s.label : undefined}
              onClick={() => onSurfaceChange(s.id)}
              className={`${TAB_BASE} ${compact ? 'px-0 min-w-8' : 'px-2.5'} ${
                active ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg-2'
              }`}
            >
              <Icon icon={s.icon} size={compact ? 'auto' : 'sm'} />
              {!compact && s.label}
            </button>
          );
        })}
      </div>

      {compact ? (
        <OverflowMenu
          label={name ?? 'Workspace actions'}
          icon={MoreHorizontal}
          size="sm"
          panelClassName="w-48"
          actions={[
            { label: rightDrawer === 'automations' ? 'Hide automations' : 'Automations', icon: CalendarClock, onSelect: () => onToggleDrawer('automations') },
            { label: rightDrawer === 'ralph' ? `Hide ${ralphLabel.toLowerCase()}` : ralphLabel, icon: Repeat2, onSelect: () => onToggleDrawer('ralph') },
            { label: rightDrawer === 'councils' ? 'Hide councils' : 'Councils', icon: Users, onSelect: () => onToggleDrawer('councils') },
            { label: 'Open chat', icon: MessageSquare, onSelect: onOpenChat },
          ]}
        />
      ) : (
        <div className="shrink-0 flex items-center gap-0.5 coarse:gap-2">
          <IconButton icon={CalendarClock} label="Toggle automations" size="sm" pressed={rightDrawer === 'automations'} onClick={() => onToggleDrawer('automations')} />
          <span className="relative inline-flex">
            <IconButton icon={Repeat2} label="Toggle Ralph loops" size="sm" pressed={rightDrawer === 'ralph'} onClick={() => onToggleDrawer('ralph')} />
            {ralphCount > 0 && (
              <span className="pointer-events-none absolute top-0 right-0.5 text-micro font-mono tabular-nums leading-none text-fg-2">
                {ralphCount}
              </span>
            )}
          </span>
          <IconButton icon={Users} label="Toggle councils" size="sm" pressed={rightDrawer === 'councils'} onClick={() => onToggleDrawer('councils')} />
          <IconButton icon={MessageSquare} label="Open chat" size="sm" onClick={onOpenChat} />
        </div>
      )}
    </div>
    </div>
  );
}
