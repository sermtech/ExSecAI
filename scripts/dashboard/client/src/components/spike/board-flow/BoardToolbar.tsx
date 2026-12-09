import { useEffect, useRef, useState } from 'react';
import {
  Eraser, LayoutGrid, Maximize2, Pen, Plus, Trash2,
} from 'lucide-react';

import { CARD_TYPES, cardRegistry } from './cardRegistry';
import { SPRINGS, prefersReducedMotion, springTo } from '../../../lib/motion';
import type { BoardCardType } from './types';

/** The four ink colours. All existing theme tokens, so they follow the theme. */
export const INK_COLORS = [
  { token: 'var(--accent-primary)', label: 'Accent' },
  { token: 'var(--status-warning)', label: 'Amber' },
  { token: 'var(--status-error)', label: 'Red' },
  { token: 'var(--status-info)', label: 'Blue' },
] as const;

interface BoardToolbarProps {
  cardCount: number;
  inkCount: number;
  demoCount: number;
  annotating: boolean;
  inkColor: string;
  onToggleAnnotating: () => void;
  onInkColor: (token: string) => void;
  onClearInk: () => void;
  onAddType: (type: BoardCardType) => void;
  onArrange: () => void;
  onFit: () => void;
  onClearBoard: () => void;
}

function Button({ title, onClick, active, danger, children }: {
  title: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  const base = 'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-body font-medium transition-press';
  const tone = active
    ? 'border-[var(--accent-primary)] bg-[var(--accent-subtle)] text-[var(--accent-primary)]'
    : danger
      ? 'border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--status-error)] hover:bg-[var(--status-error)]/10 hover:text-[var(--status-error)]'
      : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]';
  return (
    <button type="button" title={title} onClick={onClick} className={`${base} ${tone}`}>
      {children}
    </button>
  );
}

export default function BoardToolbar({
  cardCount, inkCount, demoCount, annotating, inkColor,
  onToggleAnnotating, onInkColor, onClearInk, onAddType, onArrange, onFit, onClearBoard,
}: BoardToolbarProps) {
  const [addOpen, setAddOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!addOpen) return;
    const el = menuRef.current;
    if (el && !prefersReducedMotion()) {
      el.style.opacity = '0';
      el.style.transform = 'scale(0.96)';
      springTo(el, { opacity: 1, scale: 1 }, { spring: SPRINGS.ui });
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAddOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen]);

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--surface-wash)] px-4 py-2.5">
      <div className="mr-1 min-w-0">
        <h1 className="text-cap font-semibold uppercase tracking-[0.18em] text-[var(--text-primary)]">
          Vision board
        </h1>
        <p className="text-micro text-[var(--text-muted)]">
          {cardCount} {cardCount === 1 ? 'card' : 'cards'}
          {inkCount > 0 && ` - ${inkCount} ${inkCount === 1 ? 'stroke' : 'strokes'}`}
          {demoCount > 0 && ` - ${demoCount} still demo`}
        </p>
      </div>

      <div className="relative">
        <Button title="Add a card at the centre of the view" onClick={() => setAddOpen((o) => !o)} active={addOpen}>
          <Plus className="h-3.5 w-3.5" /> Add
        </Button>
        {addOpen && (
          <>
            <div className="fixed inset-0 z-40" onPointerDown={() => setAddOpen(false)} />
            <div
              ref={menuRef}
              role="menu"
              className="absolute left-0 top-full z-50 mt-1.5 w-[180px] origin-top-left overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] p-1 shadow-[0_24px_48px_-24px_rgba(0,0,0,0.9)] backdrop-blur-md"
            >
              {CARD_TYPES.map((type) => {
                const meta = cardRegistry[type];
                const Icon = meta.icon;
                return (
                  <button
                    key={type}
                    type="button"
                    role="menuitem"
                    onClick={() => { onAddType(type); setAddOpen(false); }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-body text-[var(--text-secondary)] transition-press hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]"
                  >
                    <Icon className="h-3.5 w-3.5" style={{ color: meta.accent }} />
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-default)] p-0.5">
        <Button title="Draw on top of the cards" onClick={onToggleAnnotating} active={annotating}>
          <Pen className="h-3.5 w-3.5" /> Ink
        </Button>
        {INK_COLORS.map((c) => (
          <button
            key={c.token}
            type="button"
            title={`Ink: ${c.label}`}
            aria-label={`Ink colour ${c.label}`}
            aria-pressed={inkColor === c.token}
            onClick={() => onInkColor(c.token)}
            className={`h-4 w-4 rounded-full border-2 transition-press ${
              inkColor === c.token ? 'border-[var(--text-primary)]' : 'border-transparent'
            }`}
            style={{ background: c.token }}
          />
        ))}
        <Button title="Remove every stroke" onClick={onClearInk}>
          <Eraser className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <Button title="Lay the cards out along their connections" onClick={onArrange}>
          <LayoutGrid className="h-3.5 w-3.5" /> Arrange
        </Button>
        <Button title="Fit the whole board" onClick={onFit}>
          <Maximize2 className="h-3.5 w-3.5" /> Fit
        </Button>
        <Button title="Delete every card, connection and stroke" onClick={onClearBoard} danger>
          <Trash2 className="h-3.5 w-3.5" /> Clear board
        </Button>
      </div>
    </header>
  );
}
