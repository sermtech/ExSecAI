/* eslint-disable react-refresh/only-export-components */
/**
 * THE ARCHITECTURE KEPT FROM THE DELETED LEARN BOARD.
 *
 * One record per card type, holding everything the rest of the board needs to
 * know about it: how to validate its data, how to draw it, how big it starts,
 * what it is called, and which fields the edit form should offer. Nothing else
 * in this spike switches on `card.type` -- not the canvas, not the node, not the
 * edit modal, not the toolbar. Adding a card type is ONE registration here and
 * zero changes anywhere else.
 *
 * Retargeted from pedagogy (quiz / flashcard / misconception) to ideation:
 * note, image, link, video, quote, todo.
 *
 * `fields` is the one addition to the original `CardMeta`. The deleted
 * `CardEditModal` hand-rolled a form per type, which put a second switch on
 * `card.type` in the tree and broke the guarantee the registry exists to give.
 */
import type { ComponentType } from 'react';
import {
  CheckSquare, Image as ImageIcon, Link2, Play, Quote, StickyNote, ExternalLink, Globe,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import MarkdownView from '../../markdown/MarkdownView';
import type { BoardCard, BoardCardType } from './types';
import { parseVideoEmbed } from './videoEmbed';

export interface CardRendererProps {
  card: BoardCard;
  /** Patch this card's `data`. Cards that are interactive (todo) use it. */
  onPatch: (patch: Record<string, unknown>) => void;
}

/** One editable field, rendered generically by `CardEditModal`. */
export interface CardField {
  key: string;
  label: string;
  kind: 'text' | 'url' | 'multiline' | 'lines';
  placeholder?: string;
}

export interface CardMeta {
  type: BoardCardType;
  label: string;
  icon: LucideIcon;
  /** The hairline / tint colour. Always an existing theme token. */
  accent: string;
  defaultSize: { w: number; h: number };
  /** A fresh card's data. */
  blank: () => Record<string, unknown>;
  fields: CardField[];
  validate: (data: unknown) => boolean;
  Renderer: ComponentType<CardRendererProps>;
}

// ---- defensive field readers. `data` is Record<string, unknown>; never trust
// the shape, because a hand-edited localStorage blob is a real input here. -----
const isObj = (d: unknown): d is Record<string, unknown> => !!d && typeof d === 'object';
const S = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const A = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const V = (fn: (d: Record<string, unknown>) => boolean) =>
  (d: unknown): boolean => (isObj(d) ? fn(d) : false);

export interface TodoItem { text: string; done: boolean }

export function readTodoItems(data: Record<string, unknown>): TodoItem[] {
  return A(data.items).map((i) =>
    isObj(i) ? { text: S(i.text), done: i.done === true } : { text: '', done: false },
  );
}

// ---- renderers -------------------------------------------------------------

function NoteRenderer({ card }: CardRendererProps) {
  const markdown = S(card.data.markdown);
  return (
    <MarkdownView className="nowheel h-full overflow-auto text-body leading-relaxed">
      {markdown}
    </MarkdownView>
  );
}

function QuoteRenderer({ card }: CardRendererProps) {
  const text = S(card.data.text);
  const source = S(card.data.source);
  return (
    <figure className="nowheel flex h-full flex-col justify-center overflow-auto">
      <span
        aria-hidden
        className="block leading-[0.6] text-[36px] font-serif text-[var(--accent-primary)] opacity-45"
      >
        &ldquo;
      </span>
      <blockquote className="mt-1 text-note font-medium italic leading-[1.55] text-[var(--text-primary)]">
        {text}
      </blockquote>
      {source && (
        <figcaption className="mt-2.5 text-mini uppercase tracking-[0.14em] text-[var(--text-muted)]">
          {source}
        </figcaption>
      )}
    </figure>
  );
}

function TodoRenderer({ card, onPatch }: CardRendererProps) {
  const items = readTodoItems(card.data);
  const done = items.filter((i) => i.done).length;

  return (
    <div className="nowheel flex h-full flex-col gap-1.5 overflow-auto">
      {items.length === 0 && (
        <p className="text-mini text-[var(--text-muted)]">No items yet. Edit the card to add some.</p>
      )}
      {items.map((item, i) => (
        <label
          key={i}
          className="nodrag flex cursor-pointer items-start gap-2 rounded-md px-1 py-0.5 text-body leading-snug transition-press hover:bg-[var(--nav-hover-bg)]"
        >
          <input
            type="checkbox"
            checked={item.done}
            onChange={() => {
              const next = items.map((it, j) => (j === i ? { ...it, done: !it.done } : it));
              onPatch({ items: next });
            }}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent-primary)]"
          />
          <span className={item.done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}>
            {item.text}
          </span>
        </label>
      ))}
      {items.length > 0 && (
        <div className="mt-auto pt-1.5 text-micro uppercase tracking-[0.14em] text-[var(--text-muted)]">
          {done} of {items.length} done
        </div>
      )}
    </div>
  );
}

function ImageRenderer({ card }: CardRendererProps) {
  const url = S(card.data.url);
  const alt = S(card.data.alt, 'Pasted image');
  const caption = S(card.data.caption);

  return (
    <figure className="flex h-full min-h-0 flex-col">
      {url ? (
        <img
          src={url}
          alt={alt}
          draggable={false}
          className="min-h-0 w-full flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-tertiary)] object-contain"
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-dashed border-[var(--border-hover)] bg-[var(--bg-tertiary)]">
          <ImageIcon className="h-7 w-7 text-[var(--text-muted)]" />
        </div>
      )}
      {caption && (
        <figcaption className="mt-2 shrink-0 text-mini leading-snug text-[var(--text-muted)]">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}

function LinkRenderer({ card }: CardRendererProps) {
  const url = S(card.data.url);
  const title = S(card.data.title, url);
  const domain = S(card.data.domain);
  const favicon = S(card.data.favicon);
  const excerpt = S(card.data.excerpt);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2">
        {/*
          The site's OWN favicon, which may legitimately 404 -- plenty of sites
          have none. Swapping the broken <img> for the glyph is what the onError
          does; there is no second network guess and no favicon service.
        */}
        {favicon ? (
          <img
            src={favicon}
            alt=""
            width={16}
            height={16}
            className="h-4 w-4 shrink-0 rounded-[3px]"
            onError={(e) => { e.currentTarget.style.display = 'none'; }}
          />
        ) : (
          <Globe className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="truncate text-mini uppercase tracking-[0.12em] text-[var(--text-muted)]" title={domain}>
          {domain}
        </span>
      </div>
      <h3 className="mt-2 text-note font-semibold leading-snug text-[var(--text-primary)]">{title}</h3>
      {excerpt && (
        <p className="nowheel mt-1.5 min-h-0 flex-1 overflow-auto text-body leading-relaxed text-[var(--text-secondary)]">
          {excerpt}
        </p>
      )}
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="nodrag mt-auto inline-flex w-fit items-center gap-1.5 pt-2 text-mini font-medium text-[var(--accent-primary)] transition-press hover:underline"
      >
        <ExternalLink className="h-3 w-3" /> Open
      </a>
    </div>
  );
}

function VideoRenderer({ card }: CardRendererProps) {
  const url = S(card.data.url);
  const title = S(card.data.title, 'Video');
  const provider = S(card.data.provider);
  const embed = parseVideoEmbed(url);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {/*
        `nodrag nowheel` is load-bearing: without them React Flow swallows the
        pointer and the wheel, so the player's own scrubber and volume cannot be
        used. This is what "plays inline" costs on a pannable canvas.
      */}
      <div className="nodrag nowheel min-h-0 flex-1 overflow-hidden rounded-md border border-[var(--border-default)] bg-[var(--bg-primary)]">
        {embed.kind === 'video' && (
          <video src={embed.src} controls className="h-full w-full" />
        )}
        {embed.kind === 'iframe' && (
          <iframe
            src={embed.src}
            title={title}
            allow="fullscreen; encrypted-media; picture-in-picture"
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-full w-full border-0"
            /*
              REQUIRED, not optional. The dashboard serves
              `Cross-Origin-Embedder-Policy: require-corp`, and YouTube and Vimeo
              send no CORP header, so without this the frame is refused outright
              with ERR_BLOCKED_BY_RESPONSE and the card renders blank. Measured in
              headless Chromium by the board-draw spike, which hit it first.
              `credentialless` loads the frame in an ephemeral, cookie-less
              context, which is why it satisfies require-corp -- and why the
              player is always signed out. `crossOriginIsolated` stays true, so
              nothing else on the page loses its isolation.
              Not in React's IframeHTMLAttributes yet; React 19 passes unknown
              lowercase attributes through, so it is spread rather than typed.
            */
            {...({ credentialless: '' } as Record<string, string>)}
          />
        )}
        {embed.kind === 'none' && (
          <div className="flex h-full items-center justify-center">
            <Play className="h-7 w-7 text-[var(--text-muted)]" />
          </div>
        )}
      </div>
      <div className="shrink-0">
        <div className="truncate text-body font-medium text-[var(--text-primary)]" title={title}>{title}</div>
        {provider && (
          <div className="text-micro uppercase tracking-[0.14em] text-[var(--text-muted)]">{provider}</div>
        )}
      </div>
    </div>
  );
}

// ---- the registry ----------------------------------------------------------

export const cardRegistry: Record<BoardCardType, CardMeta> = {
  note: {
    type: 'note',
    label: 'Note',
    icon: StickyNote,
    accent: 'var(--accent-primary)',
    defaultSize: { w: 300, h: 210 },
    blank: () => ({ markdown: '## New note\n\nWrite the idea here.' }),
    fields: [{ key: 'markdown', label: 'Markdown', kind: 'multiline', placeholder: '## Heading\n\nText, **bold**, lists...' }],
    validate: V((d) => typeof d.markdown === 'string'),
    Renderer: NoteRenderer,
  },
  image: {
    type: 'image',
    label: 'Image',
    icon: ImageIcon,
    accent: 'var(--chart-3)',
    defaultSize: { w: 320, h: 260 },
    blank: () => ({ url: '', alt: '', caption: '' }),
    fields: [
      { key: 'url', label: 'Image url', kind: 'url', placeholder: 'https://... or a pasted data url' },
      { key: 'alt', label: 'Alt text', kind: 'text' },
      { key: 'caption', label: 'Caption', kind: 'text' },
    ],
    validate: V((d) => typeof d.url === 'string'),
    Renderer: ImageRenderer,
  },
  link: {
    type: 'link',
    label: 'Link',
    icon: Link2,
    accent: 'var(--status-info)',
    defaultSize: { w: 300, h: 180 },
    blank: () => ({ url: '', title: '', domain: '', favicon: '', excerpt: '' }),
    fields: [
      { key: 'url', label: 'Url', kind: 'url', placeholder: 'https://...' },
      { key: 'title', label: 'Title', kind: 'text', placeholder: 'Derived from the url -- edit it' },
      { key: 'domain', label: 'Domain', kind: 'text' },
      { key: 'excerpt', label: 'Your note on it', kind: 'multiline' },
    ],
    validate: V((d) => typeof d.url === 'string'),
    Renderer: LinkRenderer,
  },
  video: {
    type: 'video',
    label: 'Video',
    icon: Play,
    accent: 'var(--status-error)',
    defaultSize: { w: 360, h: 260 },
    blank: () => ({ url: '', title: '', provider: '' }),
    fields: [
      { key: 'url', label: 'Video url', kind: 'url', placeholder: 'YouTube, Vimeo, or a direct .mp4' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'provider', label: 'Provider', kind: 'text' },
    ],
    validate: V((d) => typeof d.url === 'string'),
    Renderer: VideoRenderer,
  },
  quote: {
    type: 'quote',
    label: 'Quote',
    icon: Quote,
    accent: 'var(--status-warning)',
    defaultSize: { w: 300, h: 190 },
    blank: () => ({ text: '', source: '' }),
    fields: [
      { key: 'text', label: 'Quote', kind: 'multiline' },
      { key: 'source', label: 'Attribution', kind: 'text' },
    ],
    validate: V((d) => typeof d.text === 'string'),
    Renderer: QuoteRenderer,
  },
  todo: {
    type: 'todo',
    label: 'To-do',
    icon: CheckSquare,
    accent: 'var(--flow-gate)',
    defaultSize: { w: 280, h: 200 },
    blank: () => ({ items: [] }),
    fields: [{ key: 'items', label: 'One item per line', kind: 'lines' }],
    validate: V((d) => Array.isArray(d.items)),
    Renderer: TodoRenderer,
  },
};

export const CARD_TYPES: BoardCardType[] = Object.keys(cardRegistry) as BoardCardType[];

export function registerCard(meta: CardMeta): void {
  cardRegistry[meta.type] = meta;
}

export function getCardMeta(type: string): CardMeta | null {
  return (cardRegistry as Record<string, CardMeta>)[type] ?? null;
}
