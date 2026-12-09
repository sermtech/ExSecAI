import type { Board } from './types';

/**
 * The board you land on before you have made one.
 *
 * Every card is marked `demo: true` so "Clear board" can say exactly how much of
 * what is on screen is seed content and how much is the owner's. An empty
 * infinite canvas tells you nothing about whether the idea works.
 */

/** Self-contained so the demo renders with no network at all. */
const DEMO_IMAGE = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#22c55e"/>
        <stop offset="100%" stop-color="#3b82f6"/>
      </linearGradient>
    </defs>
    <rect width="400" height="260" fill="#0d1117"/>
    <circle cx="120" cy="90" r="54" fill="none" stroke="url(#g)" stroke-width="3"/>
    <circle cx="250" cy="150" r="80" fill="none" stroke="url(#g)" stroke-width="3" opacity="0.6"/>
    <circle cx="300" cy="70" r="26" fill="url(#g)" opacity="0.35"/>
    <path d="M40 220 C 140 160, 220 250, 380 190" fill="none" stroke="url(#g)" stroke-width="2" stroke-dasharray="6 8"/>
    <text x="24" y="42" fill="#8b949e" font-family="monospace" font-size="13">pasted image card</text>
  </svg>`,
)}`;

export function demoBoard(): Board {
  return {
    schemaVersion: 1,
    cards: [
      {
        id: 'demo-thesis',
        type: 'note',
        position: { x: 0, y: 0 },
        size: { w: 340, h: 250 },
        demo: true,
        data: {
          markdown: [
            '## The board is the inbox',
            '',
            'Everything arrives by **paste**. An image, a link, a video, a',
            'half-thought -- one gesture, and the board decides what kind of',
            'card it just became.',
            '',
            '- `Ctrl+V` anywhere on the canvas',
            '- right-click for an empty card',
            '- drag a file straight in',
          ].join('\n'),
        },
      },
      {
        id: 'demo-quote',
        type: 'quote',
        position: { x: 420, y: -180 },
        size: { w: 320, h: 200 },
        demo: true,
        data: {
          text: 'A pile of notes is not a thought. The arrows between them are the thought.',
          source: 'the reason this has edges',
        },
      },
      {
        id: 'demo-link',
        type: 'link',
        position: { x: 420, y: 80 },
        size: { w: 320, h: 200 },
        demo: true,
        data: {
          url: 'https://www.anthropic.com/engineering/building-effective-agents',
          title: 'Building Effective Agents',
          domain: 'anthropic.com',
          favicon: 'https://www.anthropic.com/favicon.ico',
          excerpt: 'Title and domain are derived from the url alone -- this spike does no server-side fetching. Both fields are editable.',
        },
      },
      {
        id: 'demo-video',
        type: 'video',
        position: { x: 830, y: -190 },
        size: { w: 400, h: 300 },
        demo: true,
        data: {
          url: 'https://www.youtube.com/watch?v=LCEmiRjPEtQ',
          title: 'Intro to Large Language Models',
          provider: 'YouTube',
        },
      },
      {
        id: 'demo-image',
        type: 'image',
        position: { x: 830, y: 160 },
        size: { w: 360, h: 290 },
        demo: true,
        data: {
          url: DEMO_IMAGE,
          alt: 'Abstract shapes demonstrating an image card',
          caption: 'Ctrl+V a screenshot and you get one of these, sized to its own aspect.',
        },
      },
      {
        id: 'demo-todo',
        type: 'todo',
        position: { x: -20, y: 320 },
        size: { w: 320, h: 230 },
        demo: true,
        data: {
          items: [
            { text: 'Paste a screenshot', done: false },
            { text: 'Paste a YouTube url and press play', done: false },
            { text: 'Drag a card, then resize it', done: false },
            { text: 'Draw a connection and name it', done: false },
            { text: 'Turn on Ink and scribble, then pan', done: false },
          ],
        },
      },
      {
        id: 'demo-ink-note',
        type: 'note',
        position: { x: 380, y: 360 },
        size: { w: 340, h: 210 },
        demo: true,
        data: {
          markdown: [
            '### Ink sticks to the paper',
            '',
            'The version of this that was deleted stored strokes in *screen*',
            'coordinates, so annotations slid off their cards the moment you',
            'panned. These are stored in canvas coordinates.',
            '',
            'Pan and zoom -- the scribble stays put.',
          ].join('\n'),
        },
      },
      {
        id: 'demo-open-question',
        type: 'quote',
        position: { x: 820, y: 520 },
        size: { w: 340, h: 190 },
        demo: true,
        data: {
          text: 'Does an idea want to live next to its neighbours, or in a list?',
          source: 'the question this spike exists to answer',
        },
      },
    ],
    edges: [
      { id: 'demo-e1', source: 'demo-thesis', target: 'demo-quote', sourceHandle: 'right', targetHandle: 'left', label: 'because' },
      { id: 'demo-e2', source: 'demo-thesis', target: 'demo-link', sourceHandle: 'right', targetHandle: 'left', label: 'evidence' },
      { id: 'demo-e3', source: 'demo-quote', target: 'demo-video', sourceHandle: 'right', targetHandle: 'left', label: 'see also' },
      { id: 'demo-e4', source: 'demo-link', target: 'demo-image', sourceHandle: 'right', targetHandle: 'left', label: 'looks like' },
      { id: 'demo-e5', source: 'demo-todo', target: 'demo-ink-note', sourceHandle: 'right', targetHandle: 'left', label: 'try it' },
      { id: 'demo-e6', source: 'demo-ink-note', target: 'demo-open-question', sourceHandle: 'right', targetHandle: 'left', label: 'leads to' },
    ],
    annotations: [
      {
        id: 'demo-ink-1',
        color: 'var(--status-warning)',
        width: 2.4,
        // A loose circle drawn around the to-do card, in canvas coordinates.
        points: [
          [-46, 330], [-52, 400], [-44, 470], [-8, 534], [70, 566], [160, 572],
          [250, 558], [304, 520], [320, 460], [318, 390], [300, 336], [246, 302],
          [160, 292], [72, 298], [4, 312], [-40, 336],
        ],
      },
    ],
  };
}
