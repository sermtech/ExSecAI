import type { ComponentProps } from 'react';
import MarkdownView from '../markdown/MarkdownView';

/**
 * A sticky note's text as markdown-lite: bold, italic, inline code, links, lists,
 * headings (drawn small) and blockquote.
 *
 * NO RAW HTML: react-markdown's default drops it (rendered as text), and no
 * `rehype-raw` is added -- a note's text comes from a file an agent may have written.
 * Links open in a new tab with `noopener noreferrer`. Rendered through `MarkdownView`
 * (the one markdown source) with `bare`, because its `.prose-markdown` document
 * styling is far too large for a 230px card; the COMPONENTS below style it instead.
 */
type Components = NonNullable<ComponentProps<typeof MarkdownView>['components']>;

const COMPONENTS: Components = {
  p: ({ children }) => <p className="whitespace-pre-line [&:not(:first-child)]:mt-1">{children}</p>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
      {children}
    </a>
  ),
  ul: ({ children }) => <ul className="mt-1 list-disc pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="mt-1 list-decimal pl-4">{children}</ol>,
  h1: ({ children }) => <p className="mt-1 text-mini font-bold text-fg">{children}</p>,
  h2: ({ children }) => <p className="mt-1 text-mini font-bold text-fg">{children}</p>,
  h3: ({ children }) => <p className="mt-1 text-mini font-semibold text-fg">{children}</p>,
  blockquote: ({ children }) => <blockquote className="mt-1 border-l-2 border-line-strong pl-2 italic">{children}</blockquote>,
  code: ({ children }) => <code className="rounded bg-[var(--surface-wash)] px-1 font-mono text-cap">{children}</code>,
};

export default function NoteMarkdown({ text }: { text: string }) {
  return <MarkdownView bare components={COMPONENTS}>{text}</MarkdownView>;
}
