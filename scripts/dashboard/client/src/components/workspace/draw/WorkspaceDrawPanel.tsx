import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, FolderOpen, Save, Trash2, PencilLine, Play } from 'lucide-react';
import { listDrawings, getDrawing, saveDrawing, deleteDrawing } from '../../../lib/api/drawings';
import { useToast } from '../../../hooks/useToast';
import { useConfirm } from '../../../contexts/confirm-context-value';
import { listFrames, type FrameSlide } from './frames';
import { nextIndex, prevIndex } from './presenter-nav';
import { useFullscreen } from './useFullscreen';
import PresenterOverlay from './PresenterOverlay';
import { sceneSignature } from './scene-signature';
import type { DrawingScene } from '../../../lib/types/lesson';
import type { ExcalidrawApi } from './scene-utils';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Icon } from '../../ui/Icon';
import { HOVER_REVEAL } from '../../ui/touch';

const ExcalidrawCanvas = lazy(() => import('./ExcalidrawCanvas'));

const EMPTY: DrawingScene = { type: 'excalidraw', version: 2, source: 'exsecai', elements: [], appState: {}, files: {} };

// The workspace "Draw" surface: a full Excalidraw editor beside a rail of saved
// .excalidraw drawings. Open from the workspace or from a local file; save (or
// not) into <ws>/.exsecai/drawings/. File-as-handoff with agents: an agent that
// writes a drawing here shows up in this list on refetch.
export default function WorkspaceDrawPanel({ workspaceId }: { workspaceId: string }) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const apiRef = useRef<ExcalidrawApi | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [activeName, setActiveName] = useState<string | null>(null);
  const [initial, setInitial] = useState<DrawingScene | null>(EMPTY);
  const [mountKey, setMountKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  // The scene as loaded or last saved. Dirty = the live elements differ from it,
  // not "Excalidraw fired onChange" -- it fires on its own first render and on
  // every scroll or selection, which put "Untitled *" on a blank drawing (CODE-22).
  const baselineRef = useRef(sceneSignature(EMPTY.elements));
  const [busy, setBusy] = useState(false);

  // Presenter (frames-as-slides). frameCount gates the Present button; slides is
  // the snapshot taken at present-start (mid-present frame edits are ignored).
  const [frameCount, setFrameCount] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const [slides, setSlides] = useState<FrameSlide[]>([]);
  const [slideIndex, setSlideIndex] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const savedViewRef = useRef<Record<string, unknown> | null>(null);
  const fsGrantedRef = useRef(false);
  // True for the whole present session (incl. the async exit-restore tail): the
  // presenter's own imperative calls (updateFrameRendering/scrollToContent/
  // updateScene) fire Excalidraw's onChange, which must NOT mark the drawing dirty.
  const presentingRef = useRef(false);
  const fullscreen = useFullscreen();

  const { data: drawings = [] } = useQuery({
    queryKey: ['drawings', workspaceId],
    queryFn: () => listDrawings(workspaceId),
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['drawings', workspaceId] });

  // Recompute how many frames the open drawing has (button gate). Called when the
  // api handle arrives and on every canvas change.
  const refreshFrameCount = useCallback(() => {
    const api = apiRef.current;
    setFrameCount(api ? listFrames(api.getSceneElements()).length : 0);
  }, []);

  const exitPresent = useCallback(() => {
    const api = apiRef.current;
    setPresenting(false);
    if (api) {
      api.updateFrameRendering?.({ enabled: true });
      if (savedViewRef.current) api.updateScene?.({ appState: savedViewRef.current });
    }
    fsGrantedRef.current = false;
    void fullscreen.exit();
  }, [fullscreen]);

  async function enterPresent() {
    const api = apiRef.current;
    if (!api) return;
    const fs = listFrames(api.getSceneElements());
    if (!fs.length) { showToast('info', 'Add a frame (press f) to present.'); return; }
    const s = api.getAppState();
    savedViewRef.current = { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom };
    setSlides(fs);
    setSlideIndex(0);
    setPresenting(true);
    fsGrantedRef.current = await fullscreen.request(stageRef.current);
  }

  // Drive the canvas per slide: hide frame chrome, zoom the current frame to fit.
  useEffect(() => {
    if (!presenting) return;
    const api = apiRef.current;
    const slide = slides[slideIndex];
    if (!api || !slide) return;
    api.updateFrameRendering?.({ enabled: false });
    const el = api.getSceneElements().find((e) => (e as { id?: string }).id === slide.id);
    if (el) api.scrollToContent?.(el, { fitToViewport: true, viewportZoomFactor: 0.7, animate: true, duration: 300 });
  }, [presenting, slideIndex, slides]);

  // If fullscreen was granted then lost (browser Esc / F11), end present mode too.
  useEffect(() => {
    if (presenting && fsGrantedRef.current && !fullscreen.isFullscreen) exitPresent();
  }, [fullscreen.isFullscreen, presenting, exitPresent]);

  // Own the presenting guard: true while presenting; on exit, clear it only on
  // the NEXT frame so the async onChange from the exit-restore is still suppressed.
  useEffect(() => {
    if (presenting) { presentingRef.current = true; return; }
    const id = requestAnimationFrame(() => { presentingRef.current = false; });
    return () => cancelAnimationFrame(id);
  }, [presenting]);

  // Confirm before discarding unsaved edits, then load a scene into a fresh canvas.
  async function loadInto(name: string | null, scene: DrawingScene) {
    if (dirty && !await confirm({
      title: 'Discard unsaved changes to the current drawing?',
      message: 'The edits you have not saved are lost.',
      confirmLabel: 'Discard',
    })) return;
    setActiveName(name);
    setInitial(scene);
    setMountKey((k) => k + 1); // remount so Excalidraw re-reads initialData
    baselineRef.current = sceneSignature(scene.elements);
    setDirty(false);
  }

  const newDrawing = () => loadInto(null, EMPTY);

  async function openFromList(name: string) {
    try {
      const { scene } = await getDrawing(workspaceId, name);
      await loadInto(name, scene);
    } catch (e) {
      showToast('error', `Could not open "${name}": ${(e as Error).message}`);
    }
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    try {
      const scene = JSON.parse(await file.text()) as DrawingScene;
      if (!Array.isArray(scene.elements)) throw new Error('not an Excalidraw scene (no elements[])');
      await loadInto(null, scene); // name null -> Save imports a copy into the workspace
      showToast('info', `Opened "${file.name}". Save to import it into this workspace.`);
    } catch (err) {
      showToast('error', `Not a valid .excalidraw file: ${(err as Error).message}`);
    }
  }

  async function save() {
    const api = apiRef.current;
    if (!api) return;
    setBusy(true);
    try {
      const { sceneFromApi } = await import('./scene-utils');
      const scene = sceneFromApi(api);
      let name = activeName;
      if (!name) {
        const entered = window.prompt('Name this drawing:', 'untitled');
        if (!entered || !entered.trim()) { setBusy(false); return; }
        name = entered.trim();
      }
      const res = await saveDrawing(workspaceId, name, scene, !!activeName);
      if (res.name !== name) showToast('info', `"${name}" existed -- saved as "${res.name}".`);
      else showToast('success', `Saved "${res.name}".`);
      setActiveName(res.name);
      baselineRef.current = sceneSignature(scene.elements);
      setDirty(false);
      invalidate();
    } catch (e) {
      showToast('error', `Save failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove(name: string) {
    if (!await confirm({
      title: `Delete drawing "${name}"?`,
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
    })) return;
    try {
      await deleteDrawing(workspaceId, name);
      if (activeName === name) await newDrawing();
      invalidate();
      showToast('success', `Deleted "${name}".`);
    } catch (e) {
      showToast('error', `Delete failed: ${(e as Error).message}`);
    }
  }

  return (
    // Below lg the rail stacks ABOVE the editor: side by side, its 224px left a
    // phone about 200px of canvas and Excalidraw's own toolbar overran the rail.
    <div className="flex-1 min-w-0 self-stretch flex max-lg:flex-col min-h-0 overflow-hidden">
      {/* Rail: saved drawings + actions */}
      <aside className="w-56 max-lg:w-full max-lg:max-h-[35%] shrink-0 border-r max-lg:border-r-0 max-lg:border-b border-line bg-surface flex flex-col min-h-0">
        <div className="p-2 flex flex-col max-lg:flex-row gap-1 max-lg:gap-2 border-b border-line">
          <Button variant="ghost" icon={FilePlus2} onClick={newDrawing} className="justify-start">
            New drawing
          </Button>
          <Button variant="ghost" icon={FolderOpen} onClick={() => fileRef.current?.click()} className="justify-start">
            Open file...
          </Button>
          <input ref={fileRef} type="file" accept=".excalidraw,application/json" onChange={onPickFile} className="hidden" />
        </div>
        {/* Draw is desktop-first: say so plainly on a compact width rather than
            let a phone discover it. Nothing is removed there. */}
        <p className="lg:hidden px-3 py-2 text-cap text-fg-muted border-b border-line">
          Drawing is easier on a desktop. On a phone, open a drawing to view or present it.
        </p>
        <div className="flex-1 min-h-0 overflow-y-auto p-1">
          {drawings.length === 0 && <div className="px-2 py-3 text-cap text-fg-muted">No drawings yet.</div>}
          {drawings.map((d) => (
            <div key={d.name}
              className={`group flex items-center gap-1 rounded-md px-2 py-1.5 coarse:py-0 coarse:min-h-11 text-body cursor-pointer transition-press duration-100 active:scale-[0.97] ${activeName === d.name ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2'}`}
              onClick={() => openFromList(d.name)}>
              <Icon icon={PencilLine} size="xs" className="opacity-60" />
              <span className="flex-1 truncate" title={d.name}>{d.name}</span>
              {/* Hover-revealed with a mouse; always shown on a finger (Rule H4). */}
              <span className={`${HOVER_REVEAL} transition-opacity`}>
                <IconButton icon={Trash2} label={`Delete ${d.name}`} size="sm"
                  onClick={(e) => { e.stopPropagation(); remove(d.name); }} />
              </span>
            </div>
          ))}
        </div>
      </aside>

      {/* Editor */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        <div className="h-10 coarse:h-12 shrink-0 flex items-center gap-2 px-3 border-b border-line bg-surface">
          <span className="text-body text-fg-2 truncate">
            {activeName ? activeName : 'Untitled'}{dirty && <span className="text-fg-muted"> *</span>}
          </span>
          <div className="flex-1" />
          <Button variant="ghost" size="sm" icon={Play} onClick={enterPresent} disabled={frameCount === 0}
            title={frameCount === 0 ? 'Add frames (press f) to present' : `Present ${frameCount} frame${frameCount === 1 ? '' : 's'} as slides`}>
            Present
          </Button>
          <Button variant="primary" size="sm" icon={Save} onClick={save} loading={busy}>
            {busy ? 'Saving...' : 'Save'}
          </Button>
        </div>
        <div ref={stageRef} className="flex-1 min-h-0 relative bg-bg">
          <Suspense fallback={<div className="h-full grid place-items-center text-body text-fg-muted">Loading canvas...</div>}>
            <ExcalidrawCanvas
              key={mountKey}
              initialScene={initial}
              viewMode={presenting}
              onApi={(api) => { apiRef.current = api; refreshFrameCount(); }}
              onChange={() => {
                const api = apiRef.current;
                if (api && !presentingRef.current) setDirty(sceneSignature(api.getSceneElements()) !== baselineRef.current);
                refreshFrameCount();
              }}
            />
          </Suspense>
          {presenting && slides.length > 0 && (
            <PresenterOverlay
              index={slideIndex}
              total={slides.length}
              onNext={() => setSlideIndex((i) => nextIndex(i, slides.length))}
              onPrev={() => setSlideIndex((i) => prevIndex(i, slides.length))}
              onExit={exitPresent}
            />
          )}
        </div>
      </div>
    </div>
  );
}
