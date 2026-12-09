import { useState } from 'react';

// The two client-interactive lesson blocks (a quiz and a flashcard) rendered
// directly as React. Salvaged from the Lesson View port; the demo CSP-calculator
// widget is gone -- interactive `widget`/`embed` blocks render sandboxed via the
// relocated WidgetFrame (Phase 4), not as bespoke React.

export interface QuizOption { text: string; correct?: boolean; }

/** Single- or multi-select quiz block. Answering does not select the block. */
export function Quiz({ no = 'Question', sub, question, options, multi }: {
  no?: string; sub?: string; question: string; options: QuizOption[]; multi?: boolean;
}) {
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const subLabel = sub ?? (multi ? 'select all that apply' : 'single choice');
  const toggle = (i: number) => {
    setChosen((prev) => {
      const next = new Set(multi ? prev : []);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });
  };
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: 12 }}>
        {no} <span style={{ fontWeight: 500, letterSpacing: 0, textTransform: 'none', color: 'var(--text-muted)' }}>/ {subLabel}</span>
      </div>
      <div style={{ fontSize: 16, color: 'var(--text-primary)', marginBottom: 14, fontWeight: 500 }}>{question}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {options.map((o, i) => {
          const on = chosen.has(i);
          const good = on && o.correct;
          const bad = on && !o.correct;
          const border = good ? 'var(--accent-primary)' : bad ? 'var(--border-hover)' : 'var(--border-default)';
          const bg = good ? 'var(--accent-subtle)' : bad ? 'var(--nav-active-bg)' : 'var(--bg-tertiary)';
          const color = good ? 'var(--text-primary)' : 'var(--text-secondary)';
          return (
            <button key={i} type="button" className="lv-quiz-opt transition-transform duration-100 active:scale-[0.97]"
              onClick={(e) => { e.stopPropagation(); toggle(i); }}
              style={{ display: 'flex', alignItems: 'center', gap: 11, textAlign: 'left', padding: '11px 13px', borderRadius: 9, border: `1px solid ${border}`, background: bg, fontSize: 14, color }}>
              <span style={{ width: 16, height: 16, borderRadius: multi ? 5 : '50%', border: `1.5px solid ${good ? 'var(--accent-primary)' : 'var(--border-hover)'}`, background: good ? 'var(--accent-primary)' : 'none', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {good && <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#0a0a0a" strokeWidth={3.5}><path d="M20 6L9 17l-5-5" /></svg>}
              </span>
              {o.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Click-to-flip flashcard. */
export function Flashcard({ front, back }: { front: string; back: string }) {
  const [flipped, setFlipped] = useState(false);
  return (
    <div onClick={(e) => { e.stopPropagation(); setFlipped((f) => !f); }}
      className="transition-transform duration-100 active:scale-[0.97]"
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, textAlign: 'center', cursor: 'pointer', minHeight: 120 }}>
      <div style={{ fontFamily: 'var(--lv-mono)', fontSize: 10, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Flashcard / click to flip</div>
      <div style={{ fontFamily: 'var(--lv-serif)', fontSize: 19, lineHeight: 1.4, color: flipped ? 'var(--accent-primary)' : 'var(--text-primary)' }}>{flipped ? back : front}</div>
    </div>
  );
}
