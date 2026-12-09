// The board the page opens with, as DATA. No Excalidraw import: board-elements.ts
// turns these specs into geometry, so the seed can be read, diffed and edited
// without loading a 14MB chunk.
//
// Colours are Excalidraw's OWN element palette rather than the app's CSS custom
// properties, and that is not an oversight: the scene is rendered to a canvas by
// Excalidraw, which themes it with its own light/dark pair. A var(--accent-primary)
// written into an element's strokeColor would render as the literal string.
import { HEADING_FONT_SIZE, type BoardArrowSpec, type BoardItemSpec } from './board-types';

const YELLOW = { fill: '#fff3bf', stroke: '#f08c00' };
const GREEN = { fill: '#d3f9d8', stroke: '#2f9e44' };
const VIOLET = { fill: '#e5dbff', stroke: '#6741d9' };

export interface DemoBoard {
  items: BoardItemSpec[];
  arrows: BoardArrowSpec[];
}

/**
 * A small, deliberately un-tidy cluster: a title, three notes that disagree with
 * each other, two sources, and one video. It exists so the page is never empty
 * and so every card type is visible within one screen -- including the embed,
 * which is the one thing a reviewer should check first.
 */
export function demoBoard(): DemoBoard {
  return {
    items: [
      { kind: 'heading', id: 'seed-title', x: 40, y: -60, text: 'Vision board -- spike B', fontSize: HEADING_FONT_SIZE, color: '#1971c2' },

      { kind: 'note', id: 'seed-note-1', x: 40, y: 0, width: 260, height: 150, ...YELLOW,
        text: 'Paste a screenshot straight onto the canvas.\n\nCtrl+V works anywhere -- Excalidraw owns the whole image pipeline.' },
      { kind: 'note', id: 'seed-note-2', x: 40, y: 190, width: 260, height: 150, ...GREEN,
        text: 'Drag from the edge of a card to draw an arrow. It BINDS -- move the card and the arrow follows.' },
      { kind: 'note', id: 'seed-note-3', x: 360, y: 190, width: 260, height: 150, ...VIOLET,
        text: 'Freehand, shapes, text, frames: all of it is here already. Nothing below was built for this spike.' },

      { kind: 'link-card', id: 'seed-link-1', x: 360, y: 0, width: 260, height: 150,
        title: 'Excalidraw element skeletons', url: 'https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/excalidraw-element-skeleton' },
      { kind: 'link-card', id: 'seed-link-2', x: 680, y: 190, width: 260, height: 150,
        title: 'COEP: credentialless', url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Embedder-Policy' },

      { kind: 'video', id: 'seed-video', x: 680, y: -160, url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
    ],
    arrows: [
      { from: 'seed-note-1', to: 'seed-note-2' },
      { from: 'seed-note-2', to: 'seed-note-3' },
      { from: 'seed-link-1', to: 'seed-note-3' },
    ],
  };
}
