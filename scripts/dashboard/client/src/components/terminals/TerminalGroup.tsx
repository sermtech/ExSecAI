import { useState, type DragEvent, type ReactNode } from 'react';
import { X, Mic, OctagonX } from 'lucide-react';
import type { SplitLeaf } from '../../lib/split-tree';
import { TERMINAL_COLORS, TERMINAL_NAME_MAX, type TerminalRow } from '../../lib/api/terminal';
import TerminalStatusDot from './TerminalStatusDot';
import { terminalDot } from './project-terminals';

/** A terminal tab being dragged to another group: `{ id, fromLeafId }`. */
export const TERMINAL_DRAG_MIME = 'application/x-exsecai-terminal';

interface TerminalGroupProps {
  leaf: SplitLeaf<string>;
  rowById: ReadonlyMap<string, TerminalRow>;
  focused: boolean;
  unread: ReadonlySet<string>;
  voiceTarget: string | null;
  onFocus: () => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onColor: (id: string, color: string | null) => void;
  onMove: (id: string, fromLeafId: string, toLeafId: string) => void;
  onToggleVoice: (id: string, isTarget: boolean) => void;
  onCtrlC: (id: string) => void;
  renderTerminal: (row: TerminalRow, isActive: boolean) => ReactNode;
}

/**
 * One terminal group: its own tab strip over its own terminals.
 *
 * Every tab in the group stays mounted with the inactive ones hidden. Focus is
 * taken on pointer-down CAPTURE so clicking anywhere -- the shell included --
 * makes this the group a new terminal or a dropped path goes to.
 */
export default function TerminalGroup({
  leaf, rowById, focused, unread, voiceTarget, onFocus, onSelect, onClose, onRename, onColor, onMove,
  onToggleVoice, onCtrlC, renderTerminal,
}: TerminalGroupProps) {
  const rows = leaf.tabIds.map(id => rowById.get(id)).filter((r): r is TerminalRow => !!r);
  const active = leaf.activeTabId ? rowById.get(leaf.activeTabId) ?? null : null;
  const [dropHover, setDropHover] = useState(false);

  const isTerminalDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes(TERMINAL_DRAG_MIME);
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isTerminalDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!dropHover) setDropHover(true);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!isTerminalDrag(e)) return;
    e.preventDefault();
    setDropHover(false);
    const { id, fromLeafId } = JSON.parse(e.dataTransfer.getData(TERMINAL_DRAG_MIME)) as { id: string; fromLeafId: string };
    onMove(id, fromLeafId, leaf.id);
  };

  const activeIsTarget = !!active && active.id === voiceTarget;
  const ctl = 'shrink-0 w-6 h-6 inline-flex items-center justify-center rounded transition-colors hover:bg-[var(--pt-hover)] active:opacity-70 disabled:opacity-30 disabled:cursor-not-allowed';

  return (
    <div
      data-testid="terminal-group"
      data-focused={String(focused)}
      onPointerDownCapture={onFocus}
      onDragOver={onDragOver}
      onDragLeave={() => setDropHover(false)}
      onDrop={onDrop}
      className="h-full flex flex-col min-h-0"
      style={{ background: 'var(--pt-bg)', outline: dropHover ? '1px dashed var(--pt-accent)' : undefined, outlineOffset: -1 }}
    >
      <div
        role="tablist"
        className="shrink-0 flex items-center gap-0.5 px-1.5 h-[28px]"
        style={{ background: 'var(--pt-strip)', boxShadow: focused ? 'inset 0 1px 0 var(--pt-accent)' : undefined }}
      >
        <div className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto">
          {rows.map(row => (
            <TerminalTab
              key={row.id}
              row={row}
              leafId={leaf.id}
              selected={row.id === leaf.activeTabId}
              unread={unread.has(row.id)}
              isVoiceTarget={row.id === voiceTarget}
              onSelect={onSelect}
              onClose={onClose}
              onRename={onRename}
              onColor={onColor}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={() => active && onToggleVoice(active.id, activeIsTarget)}
          disabled={!active || !active.alive}
          className={ctl}
          title={activeIsTarget
            ? 'Voice target -- spoken "terminal" phrases type here. Click to release.'
            : 'Make this the voice target for spoken "terminal" phrases'}
          aria-label={active ? `${activeIsTarget ? 'Release' : 'Set'} voice target ${active.name}` : 'Set voice target'}
          aria-pressed={activeIsTarget}
          style={{ color: activeIsTarget ? 'var(--pt-accent)' : 'var(--pt-dim)' }}
        >
          <Mic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => active && onCtrlC(active.id)}
          disabled={!active || !active.alive}
          className={ctl}
          title="Send Ctrl+C (interrupt the running command)"
          aria-label={active ? `Send Ctrl+C to ${active.name}` : 'Send Ctrl+C'}
          style={{ color: 'var(--pt-dim)' }}
        >
          <OctagonX className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 relative">
        {rows.map(row => (
          <div key={row.id} className="h-full" style={{ display: row.id === leaf.activeTabId ? 'block' : 'none' }}>
            {renderTerminal(row, row.id === leaf.activeTabId)}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TerminalTabProps {
  row: TerminalRow;
  leafId: string;
  selected: boolean;
  unread: boolean;
  isVoiceTarget: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onColor: (id: string, color: string | null) => void;
}

function TerminalTab({ row, leafId, selected, unread, isVoiceTarget, onSelect, onClose, onRename, onColor }: TerminalTabProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const trimmed = draft.trim();
    if (trimmed && trimmed !== row.name) onRename(row.id, trimmed);
    setDraft(null);
  };

  const onDragStart = (e: DragEvent<HTMLDivElement>) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(TERMINAL_DRAG_MIME, JSON.stringify({ id: row.id, fromLeafId: leafId }));
  };

  return (
    <div
      role="tab"
      aria-selected={selected}
      aria-label={[row.name, terminalDot(row.activity)?.label, unread ? 'unread' : null].filter(Boolean).join(', ')}
      data-terminal-id={row.id}
      data-unread={unread ? 'true' : undefined}
      draggable={draft === null}
      onDragStart={onDragStart}
      onClick={() => onSelect(row.id)}
      title={`${row.name}${unread ? ' (finished while you were away)' : ''}`}
      className={`group flex items-center gap-1.5 pl-2 pr-1 py-[2px] rounded cursor-pointer text-cap shrink-0 transition-colors ${selected ? 'bg-[var(--pt-hover)]' : 'hover:bg-[var(--pt-hover)]'}`}
      style={{ color: selected ? 'var(--pt-text)' : 'var(--pt-dim)' }}
    >
      <TerminalStatusDot activity={row.activity} />
      {/* The terminal's own colour is a small square swatch (calm redesign: no
          coloured left border); square so it never reads as the round status dot. */}
      {row.color && (
        <span
          data-testid="terminal-color"
          aria-hidden
          className="w-2 h-2 rounded-[2px] shrink-0"
          style={{ background: `var(--term-color-${row.color})` }}
        />
      )}
      {isVoiceTarget && <Mic aria-label="Voice target" className="w-3 h-3 shrink-0" style={{ color: 'var(--pt-accent)' }} />}
      {draft === null ? (
        <span
          className={`truncate max-w-[120px] ${unread ? 'font-semibold' : ''}`}
          style={unread ? { color: 'var(--pt-text)' } : undefined}
          onDoubleClick={(e) => { e.stopPropagation(); setDraft(row.name); }}
        >
          {row.name}
        </span>
      ) : (
        <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <input
            autoFocus
            aria-label="Terminal name"
            value={draft}
            maxLength={TERMINAL_NAME_MAX}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              else if (e.key === 'Escape') setDraft(null);
            }}
            className="w-[110px] bg-transparent outline-none text-cap"
            style={{ color: 'var(--pt-text)', borderBottom: '1px solid var(--pt-accent)' }}
          />
          {/* Colour, while renaming: mouse-down is cancelled so the input keeps
              focus (a blur would commit and close this editor mid-click). */}
          {[...TERMINAL_COLORS, null].map(c => (
            <button
              key={c ?? 'none'}
              type="button"
              aria-label={c ? `Color ${c}` : 'No color'}
              aria-pressed={row.color === c}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onColor(row.id, c)}
              className="w-3 h-3 rounded-full shrink-0"
              style={c
                ? { background: `var(--term-color-${c})` }
                : { boxShadow: 'inset 0 0 0 1px var(--pt-faint)' }}
            />
          ))}
        </span>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onClose(row.id); }}
        className="opacity-60 group-hover:opacity-100 hover:bg-[var(--pt-hover)] rounded p-0.5 active:opacity-70"
        title="Close terminal (ends its shell)"
        aria-label={`Close terminal ${row.name}`}
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
}
