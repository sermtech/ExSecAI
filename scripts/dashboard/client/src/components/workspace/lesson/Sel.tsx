import { useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { SelContext, type SelCtxValue, type SelMeta } from './selContext';

function useSelCtx(): SelCtxValue {
  const ctx = useContext(SelContext);
  if (!ctx) throw new Error('Sel must be used inside a SelContext provider');
  return ctx;
}

interface SelProps extends SelMeta {
  id: string;
  /** The element tag to render, e.g. 'p' | 'h2' | 'div' | 'ol' | 'figure' | 'a'. */
  as?: keyof React.JSX.IntrinsicElements;
  style?: CSSProperties;
  className?: string;
  children: ReactNode;
  /** Extra props forwarded to the tag (e.g. href for an anchor). */
  extra?: Record<string, unknown>;
}

/**
 * A selectable lesson element. Renders `as` with the design's styling and,
 * when not read-only, wires hover ring + click-to-select + a "..." affordance.
 * The ring styling is applied inline (it toggles per selection state) on top of
 * the passed style. In read-only mode (Present) it renders a plain element.
 */
export function Sel({ id, kind, label, blockTitle, as = 'div', style, className, children, extra }: SelProps) {
  const ctx = useSelCtx();
  const [hover, setHover] = useState(false);
  const meta: SelMeta = { kind, label, blockTitle };
  const Tag = as as React.ElementType;

  if (ctx.readOnly) {
    return <Tag style={style} className={className} {...extra}>{children}</Tag>;
  }

  const selected = ctx.isSelected(id);
  const highlighted = ctx.isHighlighted(id);

  let ring: CSSProperties = {};
  if (selected) ring = { boxShadow: 'inset 0 0 0 1.5px var(--accent-primary)', background: 'var(--accent-subtle)' };
  else if (highlighted) ring = { boxShadow: 'inset 0 0 0 1px var(--lv-ring)', background: 'var(--accent-subtle)' };
  else if (hover) ring = { boxShadow: 'inset 0 0 0 1px var(--border-hover)', background: 'var(--surface-wash)' };

  return (
    <Tag
      ref={(el: HTMLElement | null) => ctx.register(id, el, meta)}
      data-kind={kind}
      className={`lv-sel${className ? ` ${className}` : ''}`}
      style={{ ...style, ...ring }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={(e: React.MouseEvent) => {
        if (as === 'a') e.preventDefault();
        e.stopPropagation();
        ctx.select(id, meta, e.shiftKey);
      }}
      {...extra}
    >
      {children}
      <button
        type="button"
        className="lv-aff active:opacity-70"
        title={ctx.mode === 'edit' ? 'Edit element' : 'Actions'}
        aria-label="Element actions"
        onClick={(e) => { e.stopPropagation(); ctx.select(id, meta, false); }}
      >
        {ctx.mode === 'edit' ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M11 4H4v16h16v-7" /><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none">
            <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
          </svg>
        )}
      </button>
    </Tag>
  );
}
