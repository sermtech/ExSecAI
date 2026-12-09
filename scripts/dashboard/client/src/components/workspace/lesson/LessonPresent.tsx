import { useEffect, useMemo, useState } from 'react';
import { SelContext, type SelCtxValue } from './selContext';
import { LessonBlocks, type LessonRuntimeCall } from './LessonBlocks';
import type { Block, Lesson } from '../../../lib/types/lesson';

// Read-only selection context so the reused block renderer shows no selection
// chrome inside the present overlay.
const READONLY: SelCtxValue = {
  readOnly: true, mode: 'present',
  isSelected: () => false, isHighlighted: () => false,
  select: () => {}, register: () => {},
};

interface Slide { eyebrow: string; title: string; blocks: Block[]; }

// Group a lesson's flat block list into slides: a title slide, then one slide
// per heading-delimited section (blocks before the first heading ride the
// title slide).
function toSlides(lesson: Lesson): Slide[] {
  const slides: Slide[] = [{ eyebrow: lesson.eyebrow || 'Lesson', title: lesson.title, blocks: [] }];
  for (const b of lesson.blocks) {
    if (b.kind === 'heading') slides.push({ eyebrow: `Section ${slides.length}`, title: b.text, blocks: [] });
    else slides[slides.length - 1].blocks.push(b);
  }
  return slides;
}

/** Full-screen present mode for a lesson: a title slide plus one slide per section. */
export function LessonPresent({ lesson, onExit, runtimeCall, workspaceId }: { lesson: Lesson; onExit: () => void; runtimeCall?: LessonRuntimeCall; workspaceId?: string }) {
  const slides = useMemo(() => toSlides(lesson), [lesson]);
  const [idx, setIdx] = useState(0);
  const next = () => setIdx((i) => Math.min(slides.length - 1, i + 1));
  const prev = () => setIdx((i) => Math.max(0, i - 1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'Escape') onExit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onExit, slides.length]);

  const s = slides[Math.min(idx, slides.length - 1)];

  return (
    <div className="lv-fade" style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '6vh 8vw', overflow: 'auto' }}>
        <div style={{ maxWidth: 860, width: '100%', display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--accent-primary)', fontWeight: 700 }}>{s.eyebrow}</div>
          <h1 style={{ fontFamily: 'var(--lv-serif)', fontSize: 52, fontWeight: 600, color: 'var(--text-primary)', margin: 0, lineHeight: 1.08, letterSpacing: '-.02em' }}>{s.title}</h1>
          <SelContext.Provider value={READONLY}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}><LessonBlocks blocks={s.blocks} runtimeCall={runtimeCall} workspaceId={workspaceId} /></div>
          </SelContext.Provider>
        </div>
      </div>
      <div style={{ flexShrink: 0, height: 58, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px', borderTop: '1px solid var(--border-default)' }}>
        <div style={{ fontFamily: 'var(--lv-mono)', fontSize: 12, color: 'var(--text-muted)' }}>{idx + 1} / {slides.length}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <NavBtn label="Prev" onClick={prev} />
          <NavBtn label="Next" onClick={next} />
        </div>
        <button onClick={onExit} className="transition-transform duration-100 active:scale-[0.97]" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 8, background: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', fontSize: 13 }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}><path d="M18 6L6 18M6 6l12 12" /></svg>
          Exit
        </button>
      </div>
    </div>
  );
}

function NavBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="transition-transform duration-100 active:scale-[0.97]" style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--border-default)', background: 'var(--bg-tertiary)', color: 'var(--text-secondary)', fontSize: 13 }}>{label}</button>
  );
}
