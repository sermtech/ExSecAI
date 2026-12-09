// Turns board specs into real Excalidraw geometry.
//
// IMPORTS EXCALIDRAW, so it belongs to the lazy chunk and may only ever be
// reached from BoardCanvas.tsx -- never from the page. (scene-utils.ts carries
// the same warning for the same reason.)
//
// convertToExcalidrawElements is the supported way to do this: it fills seed,
// version, versionNonce, index, fractional ordering, bound-text geometry and
// arrow binding, none of which we want to hand-roll. Two things it does NOT do,
// both handled below:
//
//   1. It passes `embeddable` skeletons THROUGH UNCHANGED (verified in
//      dist/prod/index.js: `case "freedraw": case "iframe": case "embeddable":
//      { s = l; break }`), which is why the types demand a complete element for
//      that branch. So a video is built as a RECTANGLE -- letting the converter
//      fill every base field -- and re-typed afterwards. One line, and it can
//      never drift out of sync with the element schema.
//   2. It regenerates ids by default. We pass regenerateIds:false and mint our
//      own, because a spec's arrows name their endpoints by id and the demo
//      board has to be able to say "this arrow joins those two notes".
import { convertToExcalidrawElements, FONT_FAMILY, ROUNDNESS } from '@excalidraw/excalidraw';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { HEADING_FONT_SIZE, type BoardArrowSpec, type BoardItemSpec } from './board-types';
import { boardTag } from './board-custom-data';
import { displayHost, resolveEmbed } from './embed-url';

/** Unique within a scene, which is all an element id has to be. Not
 *  crypto.randomUUID: that is undefined outside a secure context, and this app
 *  answers on plain http over the LAN. */
let counter = 0;
const mintId = (): string => `bd-${Date.now().toString(36)}-${(counter += 1).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const NOTE_TEXT = { fontSize: 16, fontFamily: FONT_FAMILY.Excalifont, textAlign: 'left', verticalAlign: 'top' } as const;
const CARD_TEXT = { fontSize: 16, fontFamily: FONT_FAMILY.Nunito, textAlign: 'left', verticalAlign: 'top' } as const;

/**
 * Every CSS font shorthand this module measures text in, and the families behind
 * them.
 *
 * Excalidraw wraps a container's label at BUILD time through the canvas 2D
 * measuring API, so if the face has not loaded the browser measures a fallback.
 * Measured in Chromium: 'Paste a screenshot straight onto' is 265.4px in
 * Excalifont and 229.5px in the sans-serif fallback -- a 16% under-measure, so
 * every line wraps one word too late and is then clipped by its own card. The
 * seed board rendered its title as "Vision board -- spike ." until BoardCanvas
 * waited for these.
 *
 * BOTH exports are needed, and the second one is the trap. `FontFaceSet.check()`
 * returns TRUE for a family that is not in the set at all, and Excalidraw
 * registers its 234 faces from its own mount effect -- about 500ms after ours.
 * So a check-only gate passes instantly against a font that does not exist yet,
 * which is exactly the bug this comment exists to stop coming back. Gate on a
 * face of each FAMILY reaching status 'loaded'.
 */
export const REQUIRED_FONTS = [
  `${NOTE_TEXT.fontSize}px Excalifont`,
  `${HEADING_FONT_SIZE}px Excalifont`,
  `${CARD_TEXT.fontSize}px Nunito`,
] as const;

export const REQUIRED_FONT_FAMILIES = ['Excalifont', 'Nunito'] as const;

/** The link card's own palette: a cool, quiet box so it reads as a SOURCE
 *  rather than as one more thing somebody wrote down. */
const LINK_FILL = '#e7f5ff';
const LINK_STROKE = '#1971c2';

/** Breathing room between a card's edge and the arrow head that points at it. */
const ARROW_GAP = 8;

interface Box { x: number; y: number; width: number; height: number }

const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Where the line from `box`'s centre toward `target` crosses its edge, pushed
 *  out by `gap`. Scales the direction vector until it hits the nearer of the two
 *  half-extents, which is the standard rectangle-ray intersection. */
function edgeToward(box: Box, target: { x: number; y: number }, gap: number): { x: number; y: number } {
  const c = centre(box);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return c;
  const scale = Math.min(
    dx === 0 ? Number.POSITIVE_INFINITY : box.width / 2 / Math.abs(dx),
    dy === 0 ? Number.POSITIVE_INFINITY : box.height / 2 / Math.abs(dy),
  );
  return { x: c.x + dx * scale + (dx / length) * gap, y: c.y + dy * scale + (dy / length) * gap };
}

function boxOf(spec: BoardItemSpec): Box | null {
  if (spec.kind === 'heading') return null;
  if (spec.kind === 'video') {
    const embed = resolveEmbed(spec.url);
    if (!embed.ok) throw new Error(embed.reason);
    return { x: spec.x, y: spec.y, width: embed.width, height: embed.height };
  }
  return { x: spec.x, y: spec.y, width: spec.width, height: spec.height };
}

/**
 * Build a whole cluster in one pass, so arrows can bind to the items beside them.
 *
 * Throws on an unplayable video url -- the caller surfaces the reason. A card
 * that renders as an empty grey box is exactly the "control with nothing behind
 * it" failure this repo keeps re-learning.
 */
export function buildBoardElements(items: BoardItemSpec[], arrows: BoardArrowSpec[] = []): OrderedExcalidrawElement[] {
  const now = Date.now();
  const idFor = new Map<string, string>();
  for (const item of items) idFor.set(item.id, mintId());

  const videoLinks = new Map<string, string>();
  const skeletons: ExcalidrawElementSkeleton[] = [];

  for (const item of items) {
    const id = idFor.get(item.id) as string;

    if (item.kind === 'heading') {
      skeletons.push({
        type: 'text', id, x: item.x, y: item.y, text: item.text,
        fontSize: item.fontSize, fontFamily: FONT_FAMILY.Excalifont, strokeColor: item.color,
      });
      continue;
    }

    if (item.kind === 'note') {
      skeletons.push({
        type: 'rectangle', id, x: item.x, y: item.y, width: item.width, height: item.height,
        backgroundColor: item.fill, strokeColor: item.stroke, fillStyle: 'solid', strokeWidth: 1,
        roughness: 1, roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
        label: { text: item.text, strokeColor: '#1e1e1e', ...NOTE_TEXT },
        ...boardTag({ kind: 'note', createdAt: now }),
      });
      continue;
    }

    if (item.kind === 'link-card') {
      skeletons.push({
        type: 'rectangle', id, x: item.x, y: item.y, width: item.width, height: item.height,
        backgroundColor: LINK_FILL, strokeColor: LINK_STROKE, fillStyle: 'solid', strokeWidth: 1,
        roughness: 0, roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
        // The element's own `link`: Excalidraw draws its link badge and opens it
        // on click, with no code of ours in the path.
        link: item.url,
        label: { text: `${item.title}\n\n${displayHost(item.url)}`, strokeColor: '#1e1e1e', ...CARD_TEXT },
        ...boardTag({ kind: 'link-card', createdAt: now, title: item.title, url: item.url }),
      });
      continue;
    }

    // video: resolve first so an unplayable url fails before anything is built.
    const embed = resolveEmbed(item.url);
    if (!embed.ok) throw new Error(embed.reason);
    videoLinks.set(id, item.url);
    skeletons.push({
      type: 'rectangle', id, x: item.x, y: item.y, width: embed.width, height: embed.height,
      backgroundColor: 'transparent', strokeColor: '#1e1e1e', strokeWidth: 2, roughness: 0,
      roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
      ...boardTag({ kind: 'video', createdAt: now, url: item.url }),
    });
  }

  for (const arrow of arrows) {
    const from = items.find((i) => i.id === arrow.from);
    const to = items.find((i) => i.id === arrow.to);
    if (!from || !to) throw new Error(`Arrow names an item that is not on the board: ${arrow.from} -> ${arrow.to}`);
    const a = boxOf(from);
    const b = boxOf(to);
    if (!a || !b) throw new Error(`Arrows cannot bind to a heading: ${arrow.from} -> ${arrow.to}`);
    // Start and end ON THE EDGES, not at the centres. The binding is what keeps
    // the arrow attached when a card moves, but it does not reposition the
    // points we hand in -- a centre-to-centre arrow is drawn straight THROUGH
    // both cards, which is what the first seeded board looked like.
    const start = edgeToward(a, centre(b), ARROW_GAP);
    const end = edgeToward(b, centre(a), ARROW_GAP);
    skeletons.push({
      type: 'arrow', id: mintId(), x: start.x, y: start.y,
      width: end.x - start.x, height: end.y - start.y,
      strokeColor: '#868e96', strokeWidth: 1, roughness: 0,
      start: { id: idFor.get(arrow.from) as string },
      end: { id: idFor.get(arrow.to) as string },
    });
  }

  const built = convertToExcalidrawElements(skeletons, { regenerateIds: false });

  // Step 2 from the header: re-type the video placeholders. Everything the
  // element schema requires is already on them.
  return built.map((element) => {
    const link = videoLinks.get(element.id);
    if (!link) return element;
    return { ...element, type: 'embeddable', link } as unknown as OrderedExcalidrawElement;
  });
}

/**
 * Where a newly-added card should land: the middle of what the owner is looking
 * at, nudged a little further each time so five clicks do not make one stack.
 *
 * The formula is Excalidraw's own (viewportCoordsToSceneCoords, which is exported
 * but wants a client point) inverted for the viewport centre: appState carries
 * width/height/offsetLeft/offsetTop/scrollX/scrollY/zoom.
 */
let cascade = 0;
export function placeInView(
  appState: { width: number; height: number; scrollX: number; scrollY: number; zoom: { value: number } },
  size: { width: number; height: number },
): { x: number; y: number } {
  const zoom = appState.zoom?.value || 1;
  const step = (cascade = (cascade + 1) % 6) * 28;
  return {
    x: appState.width / 2 / zoom - appState.scrollX - size.width / 2 + step,
    y: appState.height / 2 / zoom - appState.scrollY - size.height / 2 + step,
  };
}
