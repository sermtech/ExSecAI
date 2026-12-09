// The ONE module in this spike that imports @excalidraw/excalidraw. Everything
// else React.lazy-loads THIS file, so the ~14MB Excalidraw chunk never enters
// first paint -- the rule ExcalidrawCanvas.tsx states and vite.config.ts's
// manualChunks comment exists to protect.
//
// Owns: the CSS import, the self-hosted asset path, the imperative controller
// the page drives, and the credentialless <iframe> that makes an embed actually
// play under this app's COEP header (see embed-url.ts for the measurements).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CaptureUpdateAction, Excalidraw, serializeAsJSON } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawEmbeddableElement, NonDeleted } from '@excalidraw/excalidraw/element/types';
import type { DrawingScene } from '../../../lib/types/lesson';
import type { BoardController, BoardItemSpec } from './board-types';
import { buildBoardElements, placeInView, REQUIRED_FONT_FAMILIES, REQUIRED_FONTS } from './board-elements';
import { demoBoard } from './demo-board';
import { displayHost, resolveEmbed, validateBoardEmbeddable } from './embed-url';

// Same reason as ExcalidrawCanvas.tsx: the fonts are copied into public/ by the
// vite excalidrawAssets plugin, because the CDN fetch is cross-origin and our
// COEP require-corp header blocks it.
(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';

/** How long the canvas must be quiet before we serialize. Excalidraw's onChange
 *  fires on every pointer move of a drag; serializing megabytes of base64 at
 *  that rate is how a canvas starts dropping frames. */
const SETTLE_MS = 400;

/** Excalidraw registers its font faces from its own mount effect, so the faces
 *  do not exist on the FIRST tick after ours. Poll rather than await once, and
 *  give up after this long so a missing font can never leave the toolbar dead
 *  forever -- badly-wrapped text is a far smaller failure than a board that
 *  never accepts a card. */
const FONT_WAIT_MS = 5000;
const FONT_POLL_MS = 100;

/** True once a face of every required family has reached status 'loaded'.
 *  Deliberately NOT document.fonts.check(), which answers true for a family that
 *  is not in the set -- see the REQUIRED_FONT_FAMILIES comment. */
function familiesLoaded(): boolean {
  const loaded = new Set<string>();
  document.fonts.forEach((face) => {
    if (face.status === 'loaded') loaded.add(face.family.replace(/^["']|["']$/g, ''));
  });
  return REQUIRED_FONT_FAMILIES.every((family) => loaded.has(family));
}

const NOTE_SIZE = { width: 240, height: 150 };
const CARD_SIZE = { width: 260, height: 150 };
const NOTE_PALETTE = [
  { fill: '#fff3bf', stroke: '#f08c00' },
  { fill: '#d3f9d8', stroke: '#2f9e44' },
  { fill: '#e5dbff', stroke: '#6741d9' },
  { fill: '#ffe3e3', stroke: '#e03131' },
  { fill: '#d0ebff', stroke: '#1971c2' },
];
let paletteCursor = 0;

export interface BoardCanvasProps {
  initialScene: DrawingScene | null;
  theme: 'light' | 'dark';
  onController: (controller: BoardController) => void;
  /** Fires once the canvas has been quiet for SETTLE_MS, with the scene
   *  Excalidraw's own serializer produces (same JSON the desktop app writes). */
  onSceneSettled: (scene: DrawingScene) => void;
}

export default function BoardCanvas({ initialScene, theme, onController, onSceneSettled }: BoardCanvasProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const settleTimer = useRef<number | null>(null);
  // The settle callback is read at TIMER time, not at render time, so it lives
  // in a ref kept current by an effect -- otherwise the debounce would close
  // over whichever page render happened to schedule it.
  const settledRef = useRef(onSceneSettled);
  useEffect(() => { settledRef.current = onSceneSettled; }, [onSceneSettled]);

  useEffect(() => () => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
  }, []);

  // See REQUIRED_FONTS: text is measured at build time, so nothing may be built
  // until the faces Excalidraw draws with are actually loaded.
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const deadline = Date.now() + FONT_WAIT_MS;
    const tick = async () => {
      // load() is a no-op until Excalidraw has registered the faces, so it has
      // to be re-issued each tick rather than awaited once.
      await Promise.all(REQUIRED_FONTS.map((font) => document.fonts.load(font)));
      if (cancelled) return;
      if (familiesLoaded() || Date.now() > deadline) {
        setFontsReady(true);
        return;
      }
      window.setTimeout(tick, FONT_POLL_MS);
    };
    void tick();
    return () => { cancelled = true; };
  }, []);

  /**
   * Push new elements in as ONE undoable step, so Ctrl+Z takes an add back.
   *
   * `select` is false for the demo cluster on purpose: Excalidraw opens its
   * element-properties panel whenever anything is selected, and selecting a
   * dozen seeded cards covered the left third of the board the moment the page
   * opened. A single added card still selects, because there the panel is the
   * point -- it is how you recolour the note you just made.
   */
  const commit = useCallback((added: readonly { id: string }[], select: boolean) => {
    const api = apiRef.current;
    if (!api) throw new Error('The board canvas is not ready yet.');
    api.updateScene({
      elements: [...api.getSceneElements(), ...added] as never,
      appState: { selectedElementIds: select ? Object.fromEntries(added.map((e) => [e.id, true])) : {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, []);

  const addSpec = useCallback((spec: BoardItemSpec) => {
    commit(buildBoardElements([spec]), true);
  }, [commit]);

  const controller = useMemo<BoardController>(() => ({
    addNote(text: string) {
      const api = apiRef.current;
      if (!api) throw new Error('The board canvas is not ready yet.');
      const colour = NOTE_PALETTE[(paletteCursor = (paletteCursor + 1) % NOTE_PALETTE.length)];
      const at = placeInView(api.getAppState(), NOTE_SIZE);
      addSpec({ kind: 'note', id: 'new-note', ...at, ...NOTE_SIZE, text, ...colour });
    },

    addLinkCard({ url, title }) {
      const api = apiRef.current;
      if (!api) throw new Error('The board canvas is not ready yet.');
      const at = placeInView(api.getAppState(), CARD_SIZE);
      addSpec({ kind: 'link-card', id: 'new-card', ...at, ...CARD_SIZE, title: title || displayHost(url), url });
    },

    addVideo(url: string) {
      const api = apiRef.current;
      if (!api) throw new Error('The board canvas is not ready yet.');
      // Resolve BEFORE placing, so an unplayable link throws its own reason
      // instead of leaving a grey rectangle on the board.
      const embed = resolveEmbed(url);
      if (!embed.ok) throw new Error(embed.reason);
      const at = placeInView(api.getAppState(), { width: embed.width, height: embed.height });
      addSpec({ kind: 'video', id: 'new-video', ...at, url });
    },

    async pasteImageFromClipboard() {
      // Deliberately NOT our own image pipeline. Excalidraw's paste handler
      // resizes to 1440px, hashes the bytes into a stable file id (so the same
      // screenshot pasted twice costs one copy) and makes the insert undoable.
      // Re-implementing any of that would be a second copy of a rule, and the
      // two copies would start disagreeing. So we fetch the bytes and hand them
      // to its own document-level 'paste' listener.
      if (!navigator.clipboard?.read) {
        throw new Error('This browser exposes no clipboard read API. Press Ctrl+V on the canvas instead.');
      }
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], `clipboard-${Date.now()}`, { type }));
        primeCanvasForPaste(hostRef.current);
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
        return;
      }
      throw new Error('There is no image on the clipboard. Copy one first (Win+Shift+S grabs a region).');
    },

    seedDemo() {
      const api = apiRef.current;
      if (!api) throw new Error('The board canvas is not ready yet.');
      const { items, arrows } = demoBoard();
      const built = buildBoardElements(items, arrows);
      commit(built, false);
      api.scrollToContent(built as never, { fitToViewport: true, viewportZoomFactor: 0.75, animate: true, duration: 400 });
    },

    clear() {
      const api = apiRef.current;
      if (!api) throw new Error('The board canvas is not ready yet.');
      api.resetScene();
    },
  }), [addSpec, commit]);

  // Hand the controller up only once BOTH the imperative API and the fonts are
  // there. The page uses its arrival as the toolbar's enable signal, so a card
  // can never be built against fallback text metrics.
  const [apiReady, setApiReady] = useState(false);
  useEffect(() => {
    if (apiReady && fontsReady) onController(controller);
  }, [apiReady, fontsReady, controller, onController]);

  const onChange = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      const api = apiRef.current;
      if (!api) return;
      const json = serializeAsJSON(api.getSceneElements(), api.getAppState() as never, api.getFiles(), 'local');
      settledRef.current(JSON.parse(json) as DrawingScene);
    }, SETTLE_MS);
  }, []);

  return (
    <div ref={hostRef} style={{ width: '100%', height: '100%' }}>
      <Excalidraw
        initialData={initialScene ? (initialScene as never) : null}
        theme={theme}
        excalidrawAPI={(api) => {
          apiRef.current = api;
          setApiReady(true);
        }}
        onChange={onChange}
        validateEmbeddable={validateBoardEmbeddable}
        renderEmbeddable={renderCredentiallessEmbed}
      />
    </div>
  );
}

/**
 * Satisfy the two preconditions Excalidraw's own paste handler checks before it
 * will look at an image, so a button click behaves the way Ctrl+V does.
 *
 * Read out of dist/prod/index.js#pasteFromClipboard, which returns early unless
 * (a) document.activeElement is inside the Excalidraw container and (b)
 * elementFromPoint(lastViewportPosition) is a <canvas>. Those are real
 * conditions of the library, not guesses: a button press leaves focus on the
 * button and leaves lastViewportPosition wherever the cursor last was, so
 * without this the paste silently does nothing -- which is exactly what it did
 * when measured before this function existed.
 *
 * The pointermove is a genuine PointerEvent with bubbles:true so React's
 * delegated listener on the root picks it up, which is what moves
 * lastViewportPosition onto the canvas.
 */
function primeCanvasForPaste(host: HTMLDivElement | null): void {
  const container = host?.querySelector<HTMLElement>('.excalidraw-container');
  const canvas = container?.querySelector<HTMLCanvasElement>('canvas.interactive');
  if (!container || !canvas) throw new Error('The board canvas is not on screen yet.');
  container.focus();
  const rect = canvas.getBoundingClientRect();
  canvas.dispatchEvent(new PointerEvent('pointermove', {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    bubbles: true,
    pointerType: 'mouse',
  }));
}

/**
 * The reason a video plays here at all.
 *
 * Excalidraw 0.18.1 renders an embeddable as a plain cross-origin <iframe>, and
 * this app sends `Cross-Origin-Embedder-Policy: require-corp` on every response
 * (server/index.js:166, vite.config.ts:125). Measured in Chromium against those
 * exact headers: YouTube and Vimeo both fail with net::ERR_BLOCKED_BY_RESPONSE
 * and the frame lands on chrome-error://chromewebdata/. Adding `credentialless`
 * to the iframe -- and nothing else -- loads both, mounts a real player, and
 * leaves window.crossOriginIsolated true, so the STT worker's SharedArrayBuffer
 * is untouched.
 *
 * Returning null hands the element back to Excalidraw's default rendering, which
 * is right for every provider this board has not measured: it is the library's
 * behaviour, not a fallback of ours.
 *
 * The one cost, stated plainly: a credentialless frame carries no cookies, so
 * the player is always signed out. No watch history, no age-gated video, no
 * private Vimeo link.
 */
function renderCredentiallessEmbed(element: NonDeleted<ExcalidrawEmbeddableElement>) {
  const embed = resolveEmbed(element.link ?? '');
  if (!embed.ok) return null;
  return (
    <iframe
      title={`${embed.provider} player`}
      src={embed.src}
      // `credentialless` is not in React's IframeHTMLAttributes yet; React 19
      // passes unknown lowercase attributes straight through to the DOM, and an
      // empty string renders as a bare presence attribute.
      {...({ credentialless: '' } as Record<string, string>)}
      style={{ width: '100%', height: '100%', border: 'none', borderRadius: 'var(--embeddable-radius, 6px)' }}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      allowFullScreen
      referrerPolicy="no-referrer-when-downgrade"
      sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-downloads"
    />
  );
}
