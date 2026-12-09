import { useEffect, useRef } from 'react';

import { CARD_TYPES, cardRegistry } from './cardRegistry';
import { SPRINGS, prefersReducedMotion, springTo } from '../../../lib/motion';
import type { BoardCardType } from './types';

interface SummonMenuProps {
  /** Viewport coordinates of the right-click that opened it. */
  at: { x: number; y: number };
  onPick: (type: BoardCardType) => void;
  onClose: () => void;
}

/**
 * Right-click an empty patch of canvas, get a card there. Driven entirely by the
 * registry, so a new card type appears in this menu without this file changing.
 */
export default function SummonMenu({ at, onPick, onClose }: SummonMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The app's own motion vocabulary (lib/motion.ts), which drops the travel
    // -- not the feedback -- when the OS asks for less motion.
    if (!prefersReducedMotion()) {
      el.style.opacity = '0';
      el.style.transform = 'scale(0.94)';
      springTo(el, { opacity: 1, scale: 1 }, { spring: SPRINGS.ui });
    }
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      <div className="fixed inset-0 z-40" onPointerDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        ref={ref}
        role="menu"
        aria-label="Add a card"
        className="fixed z-50 w-[188px] origin-top-left overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] p-1 shadow-[0_24px_48px_-24px_rgba(0,0,0,0.9)] backdrop-blur-md"
        style={{ left: at.x, top: at.y }}
      >
        <div className="px-2 py-1.5 text-micro font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">
          Add here
        </div>
        {CARD_TYPES.map((type) => {
          const meta = cardRegistry[type];
          const Icon = meta.icon;
          return (
            <button
              key={type}
              type="button"
              role="menuitem"
              onClick={() => onPick(type)}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-body text-[var(--text-secondary)] transition-press hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]"
            >
              <Icon className="h-3.5 w-3.5" style={{ color: meta.accent }} />
              {meta.label}
            </button>
          );
        })}
      </div>
    </>
  );
}
