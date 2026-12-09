import { ChevronsUpDown } from 'lucide-react';
import { COLLAPSED_STRIP_PX, type PanelPos } from './ide-layout';
import type { TerminalRow } from '../../lib/api/terminal';

interface IdePanelStripProps {
  pos: PanelPos;
  rows: TerminalRow[];
  /** Expand the panel and focus this terminal. */
  onSelect: (id: string) => void;
  /** Expand without changing which terminal is active. */
  onExpand: () => void;
}

/**
 * What the terminal panel collapses to: a 28px strip that still says which
 * shells are alive.
 *
 * The panel it belongs to keeps every TerminalView MOUNTED behind
 * `display: none` -- a laid-out but tiny panel would let the ResizeObserver
 * fit xterm to about one row and send that resize to the PTY, which is a
 * SIGWINCH into whatever is running. Hidden is the only safe collapsed state.
 */
export default function IdePanelStrip({ pos, rows, onSelect, onExpand }: IdePanelStripProps) {
  const vertical = pos === 'right';

  return (
    <div
      data-testid="ide-panel-strip"
      data-pos={pos}
      className={`shrink-0 flex items-center ${vertical ? 'flex-col h-full py-2 gap-2' : 'w-full px-3 gap-2'}`}
      style={{
        [vertical ? 'width' : 'height']: COLLAPSED_STRIP_PX,
        background: 'var(--ide-sidebar-bg)',
        [vertical ? 'borderLeft' : 'borderTop']: '1px solid var(--ide-border)',
      }}
    >
      <button
        onClick={onExpand}
        aria-label="Show terminals"
        title="Show terminals"
        className="active:opacity-70 flex items-center gap-1.5 min-w-6 min-h-6 text-mini font-semibold text-[var(--ide-text-dim)] hover:text-[var(--ide-text-bright)] transition-colors shrink-0"
        style={vertical ? { writingMode: 'vertical-rl', transform: 'rotate(180deg)' } : undefined}
      >
        <ChevronsUpDown className="w-3 h-3" />
        Terminal
      </button>

      <div className={`flex items-center gap-1 min-w-0 ${vertical ? 'flex-col' : ''}`}>
        {rows.map(row => (
          <button
            key={row.id}
            onClick={() => onSelect(row.id)}
            title={`${row.name} -- ${row.alive ? 'shell running' : 'stopped'}`}
            aria-label={`${row.name}, ${row.alive ? 'shell running' : 'stopped'}`}
            className={`active:opacity-70 flex items-center gap-1.5 rounded text-mini font-medium text-[var(--ide-text-dim)] hover:text-[var(--ide-text-bright)] hover:bg-[var(--ide-row-hover)] transition-colors shrink-0 ${vertical ? 'w-6 h-6 justify-center' : 'px-1.5 h-6'}`}
            style={{ fontFamily: 'var(--ide-font-mono)' }}
          >
            <span
              className="w-[6px] h-[6px] rounded-full shrink-0"
              style={row.alive
                ? { background: 'var(--ide-dot-running)' }
                : { boxShadow: 'inset 0 0 0 1px var(--ide-dot-idle)' }}
            />
            {!vertical && <span className="truncate max-w-[70px]">{row.name}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
