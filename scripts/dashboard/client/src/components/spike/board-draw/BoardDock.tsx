import { ClipboardPaste, Eraser, Link2, Sparkles, StickyNote, Youtube } from 'lucide-react';

export interface BoardDockProps {
  disabled: boolean;
  onAddNote: () => void;
  onAddLinkCard: () => void;
  onAddVideo: () => void;
  onPasteImage: () => void;
  onSeedDemo: () => void;
  onClear: () => void;
}

interface DockAction {
  key: string;
  label: string;
  hint: string;
  icon: typeof StickyNote;
  run: () => void;
  tone: 'primary' | 'quiet' | 'danger';
}

/**
 * A dock of ideation verbs, floating over the canvas.
 *
 * Excalidraw's own toolbar is a DRAWING toolbar -- rectangle, ellipse, arrow,
 * text -- and none of the four things this board is for ("write a note", "save
 * that article", "put the video here", "paste what I just screenshotted") is one
 * click on it. The dock adds those four and nothing else; every shape tool,
 * every colour, freehand, frames and the library stay exactly where Excalidraw
 * put them, which is the whole argument for building on it.
 */
export default function BoardDock(props: BoardDockProps) {
  const actions: DockAction[] = [
    { key: 'note', label: 'Note', hint: 'Write a sticky note', icon: StickyNote, run: props.onAddNote, tone: 'primary' },
    { key: 'link', label: 'Link card', hint: 'Save an article as a card with a real link', icon: Link2, run: props.onAddLinkCard, tone: 'primary' },
    { key: 'video', label: 'Video', hint: 'Embed a YouTube or Vimeo video that plays here', icon: Youtube, run: props.onAddVideo, tone: 'primary' },
    { key: 'paste', label: 'Paste image', hint: 'Paste the image on your clipboard (Ctrl+V works anywhere on the canvas)', icon: ClipboardPaste, run: props.onPasteImage, tone: 'primary' },
    { key: 'demo', label: 'Demo board', hint: 'Drop the seed cluster back in', icon: Sparkles, run: props.onSeedDemo, tone: 'quiet' },
    { key: 'clear', label: 'Clear', hint: 'Remove everything, including saved images', icon: Eraser, run: props.onClear, tone: 'danger' },
  ];

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-3">
      <div
        className="board-rise pointer-events-auto flex flex-wrap items-center justify-center gap-1 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-secondary)] p-1.5 shadow-2xl"
        style={{ backdropFilter: 'blur(20px)' }}
        role="toolbar"
        aria-label="Board actions"
      >
        {actions.map((action, i) => {
          const Icon = action.icon;
          const tone = action.tone === 'danger'
            ? 'text-[var(--text-secondary)] hover:text-[var(--status-error)] hover:bg-[var(--nav-hover-bg)]'
            : action.tone === 'quiet'
              ? 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--nav-hover-bg)]'
              : 'text-[var(--text-primary)] hover:bg-[var(--nav-active-bg)]';
          return (
            <button
              key={action.key}
              type="button"
              onClick={action.run}
              disabled={props.disabled}
              title={action.hint}
              aria-label={action.hint}
              className={`board-rise touch-compact inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-cap ${tone} disabled:opacity-40 disabled:hover:bg-transparent transition-press duration-100 active:scale-[0.96]`}
              style={{ animationDelay: `${60 + i * 45}ms` }}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{action.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
