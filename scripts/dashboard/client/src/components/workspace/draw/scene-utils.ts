// Excalidraw scene serialization, split out of ExcalidrawCanvas.tsx so that file
// only exports a component (react-refresh rule) and so the read-only lesson
// renderer never imports the serializer. Still part of the lazy Excalidraw chunk:
// only the (lazy-loaded) Draw panel imports this.
import { serializeAsJSON } from '@excalidraw/excalidraw';
import type { DrawingScene } from '../../../lib/types/lesson';

// Minimal shape of the bits of Excalidraw's imperative API we use. The presenter
// methods are optional so tests/mocks need not provide them.
export interface ExcalidrawApi {
  getSceneElements: () => readonly unknown[];
  getAppState: () => Record<string, unknown>;
  getFiles: () => Record<string, unknown>;
  // Zoom/pan the viewport to a target element (a frame). Use fitToViewport (NOT
  // fitToContent, which mis-centers -- excalidraw issue #7365).
  scrollToContent?: (
    target?: unknown,
    opts?: { fitToViewport?: boolean; viewportZoomFactor?: number; animate?: boolean; duration?: number },
  ) => void;
  // Hide/show frame outlines + names + clipping (pair with viewModeEnabled).
  updateFrameRendering?: (opts: { enabled: boolean; name?: boolean; outline?: boolean; clip?: boolean }) => void;
  // Merge a partial appState (used to restore scroll/zoom on exit).
  updateScene?: (scene: { appState?: Record<string, unknown> }) => void;
}

// Canonicalize the live canvas into a persistable .excalidraw scene. Uses
// Excalidraw's own serializer so transient appState (collaborators, etc.) is
// stripped -- the same JSON the desktop app writes.
export function sceneFromApi(api: ExcalidrawApi): DrawingScene {
  const json = serializeAsJSON(
    api.getSceneElements() as never,
    api.getAppState() as never,
    api.getFiles() as never,
    'local',
  );
  return JSON.parse(json) as DrawingScene;
}
