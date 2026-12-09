import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { keyToAction } from './presenter-nav';

// The present-mode chrome: a bottom control bar (Prev / counter / Next / Exit)
// plus a global keydown handler mapping arrows/space/PageUp-Down/Escape to
// actions. Rendered INSIDE the fullscreened pane container so it shows in
// fullscreen. Bounds-disabling is derived from index/total.
export default function PresenterOverlay({ index, total, onNext, onPrev, onExit }: {
  index: number;
  total: number;
  onNext: () => void;
  onPrev: () => void;
  onExit: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = keyToAction(e.key);
      if (!action) return;
      e.preventDefault();
      if (action === 'next') onNext();
      else if (action === 'prev') onPrev();
      else onExit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onNext, onPrev, onExit]);

  const btn = 'inline-flex items-center justify-center w-9 h-9 rounded-md text-white/90 hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-press duration-100 active:scale-[0.97]';

  return (
    <div
      role="toolbar"
      aria-label="Presenter controls"
      className="absolute bottom-4 left-1/2 -translate-x-1/2 z-modal flex items-center gap-1 rounded-full bg-black/70 backdrop-blur px-2 py-1 shadow-lg"
    >
      <button type="button" aria-label="Previous slide" className={btn} disabled={index <= 0} onClick={onPrev}>
        <ChevronLeft className="w-5 h-5" />
      </button>
      <span className="px-2 text-sm tabular-nums text-white/90 select-none">{index + 1} / {total}</span>
      <button type="button" aria-label="Next slide" className={btn} disabled={index >= total - 1} onClick={onNext}>
        <ChevronRight className="w-5 h-5" />
      </button>
      <span className="mx-1 h-5 w-px bg-white/20" aria-hidden="true" />
      <button type="button" aria-label="Exit presentation" className={btn} onClick={onExit}>
        <X className="w-5 h-5" />
      </button>
    </div>
  );
}
