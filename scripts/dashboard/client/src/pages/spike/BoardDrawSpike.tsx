import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import BoardDock from '../../components/spike/board-draw/BoardDock';
import BoardInputDialog, { type BoardDialogField } from '../../components/spike/board-draw/BoardInputDialog';
import SceneGauge from '../../components/spike/board-draw/SceneGauge';
import { measureScene, type SceneSize } from '../../components/spike/board-draw/scene-size';
import { BoardStorageError, clearBoard, loadBoard, saveBoard } from '../../components/spike/board-draw/board-storage';
import type { BoardController } from '../../components/spike/board-draw/board-types';
import type { DrawingScene } from '../../lib/types/lesson';
import '../../components/spike/board-draw/board-draw.css';
import { usePageTitle } from '../../hooks/usePageTitle';

// The ~14MB Excalidraw chunk sits behind this boundary and nowhere else. Same
// rule as WorkspaceDrawPanel; breaking it puts a drawing library on the path to
// first paint (vite.config.ts manualChunks explains what that cost last time).
const BoardCanvas = lazy(() => import('../../components/spike/board-draw/BoardCanvas'));

const EMPTY: DrawingScene = { type: 'excalidraw', version: 2, source: 'exsecai-board-spike', elements: [], appState: {}, files: {} };
const EMPTY_SIZE: SceneSize = measureScene(EMPTY);

type DialogKind = 'note' | 'link' | 'video';

const DIALOGS: Record<DialogKind, { title: string; hint: string; submitLabel: string; fields: BoardDialogField[] }> = {
  note: {
    title: 'New note',
    hint: 'Lands in the middle of what you are looking at. Ctrl+Enter to add.',
    submitLabel: 'Add note',
    fields: [{ name: 'text', label: 'Note', placeholder: 'What are you thinking?', multiline: true }],
  },
  link: {
    title: 'New link card',
    hint: 'A real Excalidraw link is set on the card, so clicking the badge opens the article.',
    submitLabel: 'Add card',
    fields: [
      { name: 'url', label: 'URL', placeholder: 'https://...' },
      { name: 'title', label: 'Title', placeholder: 'Leave blank to use the hostname', required: false },
    ],
  },
  video: {
    title: 'Embed a video',
    hint: 'YouTube and Vimeo play inline. X / Twitter is refused with a reason -- this app\'s COEP header blocks its embed script.',
    submitLabel: 'Add video',
    fields: [{ name: 'url', label: 'Video URL', placeholder: 'https://www.youtube.com/watch?v=...' }],
  },
};

/** The theme Excalidraw should render in. Read from the class the app's own
 *  theme controller sets on <html> (lib/themes.ts), observed rather than polled,
 *  the pattern AmbientOverlay already uses. Mounting useTheme here would create
 *  a second controller writing the same localStorage key. */
function useRootTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (document.documentElement.classList.contains('light') ? 'light' : 'dark'));
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setTheme(root.classList.contains('light') ? 'light' : 'dark'));
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * SPIKE B -- the Excalidraw-native ideation board.
 *
 * The bet: an infinite canvas people already know how to use, with four
 * ideation verbs added on top and nothing else invented. Notes, link cards and
 * video embeds are built programmatically out of Excalidraw's own element
 * skeletons and tagged with customData, so the structure survives in the file;
 * images, arrows, freehand, shapes, frames, undo and the library are simply
 * Excalidraw's, untouched.
 *
 * Persistence is localStorage only -- no server route, no workspace write.
 */
export default function BoardDrawSpike() {
  usePageTitle('Vision board (Excalidraw spike)');
  const theme = useRootTheme();
  const controllerRef = useRef<BoardController | null>(null);
  const [ready, setReady] = useState(false);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [size, setSize] = useState<SceneSize>(EMPTY_SIZE);

  // Read once, before the canvas mounts: Excalidraw re-reads initialData only on
  // remount, so a scene arriving later would be ignored. A corrupt value in
  // localStorage surfaces as the page's FIRST error rather than as a silently
  // empty board.
  const [initial] = useState<{ scene: DrawingScene | null; error: string | null }>(() => {
    try {
      return { scene: loadBoard(), error: null };
    } catch (err) {
      return { scene: null, error: (err as Error).message };
    }
  });
  const [error, setError] = useState<string | null>(initial.error);

  // Stable identities: BoardCanvas hands the controller up from an effect, and
  // an inline arrow here would re-run it on every render of this page.
  const seeded = useRef(false);
  const onController = useCallback((controller: BoardController) => {
    controllerRef.current = controller;
    setReady(true);
    // First visit only. A cleared board still SAVES (as an empty scene), so
    // loadBoard returns a scene rather than null and the demo does not come
    // back the next morning uninvited.
    if (!seeded.current && initial.scene === null) {
      seeded.current = true;
      controller.seedDemo();
    }
  }, [initial.scene]);

  const onSceneSettled = useCallback((scene: DrawingScene) => {
    setSize(measureScene(scene));
    try {
      saveBoard(scene);
      setError((prev) => (prev && prev.startsWith('localStorage is full') ? null : prev));
    } catch (err) {
      setError(err instanceof BoardStorageError ? err.message : (err as Error).message);
    }
  }, []);

  /** Every controller call is wrapped: an unplayable video url, a clipboard with
   *  no image and a permission refusal all surface as the same visible banner
   *  rather than a console line nobody reads. */
  const run = useCallback((action: () => void | Promise<void>) => {
    setError(null);
    try {
      const result = action();
      if (result instanceof Promise) result.catch((err: Error) => setError(err.message));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const onDialogSubmit = (values: Record<string, string>) => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (dialog === 'note') run(() => controller.addNote(values.text));
    if (dialog === 'link') run(() => controller.addLinkCard({ url: values.url, title: values.title }));
    if (dialog === 'video') run(() => controller.addVideo(values.url));
  };

  const onClear = () => run(() => {
    controllerRef.current?.clear();
    clearBoard();
    setSize(EMPTY_SIZE);
  });

  return (
    <div className="flex flex-col gap-4 min-w-0 h-[calc(100vh-7rem)] min-h-[34rem]">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between shrink-0">
        <div className="min-w-0">
          <p className="text-micro uppercase tracking-[0.22em] text-[var(--text-muted)]">Spike B / Excalidraw native</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-[var(--text-primary)]">Vision board</h1>
          <p className="mt-1 text-cap text-[var(--text-secondary)] max-w-xl leading-relaxed">
            One infinite canvas. Paste images, write notes, save articles, embed video that plays,
            and join it all with arrows that stay bound when you move things. Saved to this browser only.
          </p>
        </div>
        <SceneGauge size={size} />
      </header>

      {error && (
        <div
          role="alert"
          className="board-rise shrink-0 flex items-start gap-2 rounded-xl border border-[var(--status-error)] bg-[var(--bg-secondary)] px-3 py-2 text-cap text-[var(--text-primary)]"
        >
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--status-error)' }} aria-hidden="true" />
          <span className="min-w-0 flex-1 leading-snug">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss this message"
            className="shrink-0 rounded-md p-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.96]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-primary)]">
        <Suspense fallback={<div className="h-full grid place-items-center text-cap text-[var(--text-muted)]">Loading canvas...</div>}>
          <BoardCanvas
            initialScene={initial.scene}
            theme={theme}
            onController={onController}
            onSceneSettled={onSceneSettled}
          />
        </Suspense>

        <BoardDock
          disabled={!ready}
          onAddNote={() => setDialog('note')}
          onAddLinkCard={() => setDialog('link')}
          onAddVideo={() => setDialog('video')}
          onPasteImage={() => run(() => controllerRef.current?.pasteImageFromClipboard() ?? Promise.resolve())}
          onSeedDemo={() => run(() => controllerRef.current?.seedDemo())}
          onClear={onClear}
        />
      </div>

      {dialog && (
        <BoardInputDialog
          {...DIALOGS[dialog]}
          onSubmit={onDialogSubmit}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
