import { TerminalSquare, Files, FolderTree } from 'lucide-react';
import type { RailStatus, RailTone } from './ide-layout';
import { COLLAPSED_RAIL_PX } from './ide-layout';

export type RailKind = 'terminals' | 'editors' | 'explorer';

export interface RailItem {
  kind: RailKind;
  status: RailStatus;
  onClick: () => void;
}

interface IdeRailProps {
  side: 'left' | 'right';
  items: RailItem[];
}

const ICONS: Record<RailKind, typeof TerminalSquare> = {
  terminals: TerminalSquare,
  editors: Files,
  explorer: FolderTree,
};

/**
 * The 48px activity bar a side pane collapses to (mock A), carrying the live
 * status of what it is hiding (mock C).
 *
 * The badge is the count AND the state: its colour comes from the tone, and the
 * button's aria-label spells the same thing out in words, so the colour is
 * never the only carrier. A section with nothing in it draws no badge rather
 * than a zero.
 */
export default function IdeRail({ side, items }: IdeRailProps) {
  return (
    <div
      data-testid="ide-rail"
      data-side={side}
      className="h-full flex flex-col items-center py-1 gap-0.5 shrink-0"
      style={{
        width: COLLAPSED_RAIL_PX,
        background: 'var(--ide-sidebar-bg)',
        [side === 'left' ? 'borderRight' : 'borderLeft']: '1px solid var(--ide-border)',
      }}
    >
      {items.map(item => {
        const Icon = ICONS[item.kind];
        return (
          <button
            key={item.kind}
            onClick={item.onClick}
            aria-label={item.status.label}
            title={item.status.label}
            className="active:scale-[0.97] relative w-11 h-11 flex items-center justify-center rounded text-[var(--ide-text-dim)] hover:text-[var(--ide-text-bright)] hover:bg-[var(--ide-row-hover)] transition-colors"
          >
            <Icon className="w-[21px] h-[21px]" />
            {item.status.count > 0 && (
              <span
                data-testid={`ide-rail-badge-${item.kind}`}
                data-tone={item.status.tone}
                className="absolute bottom-1 right-1 min-w-[15px] h-[15px] px-1 rounded-full text-micro leading-[15px] text-center font-medium tabular-nums"
                style={badgeStyle(item.status.tone)}
              >
                {item.status.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function badgeStyle(tone: RailTone): React.CSSProperties {
  switch (tone) {
    case 'running':
      return { background: 'var(--ide-dot-running)', color: 'var(--ide-editor-bg)' };
    case 'attention':
      return { background: 'var(--ide-dot-attention)', color: 'var(--ide-editor-bg)' };
    default:
      // Idle and none read the same: present, nothing wanted from you.
      return { background: 'var(--ide-row-hover)', color: 'var(--ide-text-dim)' };
  }
}
