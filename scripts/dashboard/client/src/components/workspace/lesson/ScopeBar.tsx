import { forwardRef } from 'react';
import { SCOPES, scopePreview, chipLabel, type Selection, type Scope } from './logic';

interface ScopeBarProps {
  sel: Selection;
  onScope: (s: Scope) => void;
  onAsk: () => void;
}

/**
 * Floating scope bar anchored to the active selection (Option C control, on the
 * content side). Positioned imperatively by the parent via the forwarded ref
 * (top/left set on the DOM node) so no per-scroll setState is needed.
 */
export const ScopeBar = forwardRef<HTMLDivElement, ScopeBarProps>(function ScopeBar({ sel, onScope, onAsk }, ref) {
  return (
    <div
      ref={ref}
      className="lv-fade fixed top-0 left-0 z-modal w-[300px] flex flex-col gap-2.5 p-3 rounded-xl bg-surface border border-line-strong shadow-lg"
      role="dialog"
      aria-label="Selection scope"
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--lv-mono)' }}>
        Course <span style={{ opacity: .4 }}>/</span> Lesson
        {sel.blockTitle && <><span style={{ opacity: .4 }}>/</span> {sel.blockTitle}</>}
        <span style={{ opacity: .4 }}>/</span> <span className="text-fg">{sel.label}</span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        {SCOPES.map(([id, label, hint]) => {
          const on = id === sel.scope;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              className={`lv-pill flex-1 min-w-[52px] px-1 py-1.5 coarse:min-h-11 rounded-lg border text-mini active:opacity-70 ${on ? 'bg-surface-2 border-line-strong text-fg font-medium' : 'border-line text-fg-2'}`}
              title={hint}
              onClick={(e) => { e.stopPropagation(); onScope(id); }}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 2 }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{scopePreview(sel)}</div>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onAsk(); }}
          className="flex items-center gap-1.5 px-3 py-1.5 coarse:min-h-11 rounded-lg bg-accent text-on-accent text-cap font-semibold transition-press duration-100 active:scale-[0.97]"
          title={`Ask the agent about: ${chipLabel(sel)}`}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.9 5.6L19.5 9l-4.6 3.1L16 18l-4-3.2L8 18l1.1-5.9L4.5 9l5.6-1.4z" /></svg>
          Ask agent
        </button>
      </div>
    </div>
  );
});
