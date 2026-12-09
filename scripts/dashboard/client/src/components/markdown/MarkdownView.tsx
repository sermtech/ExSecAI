import type { HTMLAttributes, Ref } from 'react';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkFlexibleMarkers from 'remark-flexible-markers';
import { remarkAlert } from 'remark-github-blockquote-alert';

/** Per-element renderers (`components`), for callers outside this folder: only it imports react-markdown. */
export type MarkdownComponents = Components;

/** The slice of a hast node `linkOnly` reads (react-markdown hands it to a renderer as `node`). */
interface HastNode { type: string; tagName?: string; value?: string; children?: HastNode[] }

/** The children that render something: whitespace-only text between blocks is not content. */
const content = (n: HastNode) => (n.children ?? []).filter((c) => !(c.type === 'text' && !(c.value ?? '').trim()));

/**
 * True when a block's whole content is ONE link: `- [x](u)` or a paragraph of just
 * `[x](u)`. Text beside the link makes it prose, and the CSS selector alone cannot
 * see text nodes (`:only-child` ignores them), so the structure is decided here.
 */
function linkOnly(node: HastNode | undefined): boolean {
  const kids = node ? content(node) : [];
  return kids.length === 1 && kids[0].type === 'element' && kids[0].tagName === 'a';
}

/**
 * Marks a list item or paragraph that is nothing but a link, so `index.css` can give
 * it a 44px touch row on a coarse pointer. A link inside a sentence stays inline text
 * (WCAG 2.5.8). A loose list wraps the link in a `<p>`; that `<p>` is the marked block.
 */
const LINK_ROW_COMPONENTS: Components = {
  li: ({ node, children, ...props }) => (
    <li {...props} data-link-row={linkOnly(node as HastNode | undefined) || undefined}>{children}</li>
  ),
  p: ({ node, children, ...props }) => (
    <p {...props} data-link-row={linkOnly(node as HastNode | undefined) || undefined}>{children}</p>
  ),
};

/**
 * GFM, plus the two constructs the prose editor's toolbar writes: `==text==`
 * highlight and GitHub alerts (`> [!WARNING]`). `actionForEmptyContent: 'keep'`
 * is load-bearing: without it a `===== QUERY =====` banner in pasted output
 * renders as empty marks with its text mangled. The plugin also accepts a color
 * form (`=r=text==`); it is styled exactly like a plain highlight, because the
 * app does not offer text color (spec D7).
 */
const REMARK_PLUGINS: Options['remarkPlugins'] = [
  remarkGfm,
  [remarkFlexibleMarkers, { actionForEmptyContent: 'keep' }],
  remarkAlert,
];

/**
 * Inline mode is LINKS ONLY: every other construct is disabled at the tokenizer
 * (micromark's `disable`), so the text survives byte for byte. "1. First" in a table
 * cell is a label, not a list; `E:\dir\_x_` keeps its backslashes; `a*b*c` is not
 * italic; and `![x](url)` fetches nothing. What stays: `[label](url)`, `<url>` and a
 * bare URL (remark-gfm's autolink literal).
 */
const INLINE_DISABLED = [
  'blockQuote', 'codeFenced', 'codeIndented', 'definition', 'headingAtx', 'htmlFlow',
  'list', 'setextUnderline', 'thematicBreak', 'table', 'gfmFootnoteDefinition',
  'attention', 'characterEscape', 'characterReference', 'codeText', 'hardBreakEscape',
  'htmlText', 'labelStartImage', 'strikethrough', 'gfmFootnoteCall', 'gfmPotentialFootnoteCall',
];
function remarkInlineOnly(this: { data(): object }) {
  // remark-parse reads this key; unified's own Data type does not declare it here.
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: INLINE_DISABLED } });
}
// GFM for the bare-URL autolink; not the highlight or alert plugins, which would style text.
const INLINE_PLUGINS: Options['remarkPlugins'] = [remarkGfm, remarkInlineOnly];
const OPENABLE_HREF = /^(https?:|mailto:)/i;

/**
 * Inline text sits inside its caller's element, and a link leaves the page it is on. A
 * link that a new tab cannot open (a data-root path, a stripped `javascript:`) is text.
 */
const INLINE_COMPONENTS: Components = {
  p: ({ children }) => <>{children}</>,
  a: ({ node: _node, children, href, ...props }) => (OPENABLE_HREF.test(href ?? '')
    ? <a {...props} href={href} target="_blank" rel="noopener noreferrer" className="text-info underline underline-offset-2 hover:opacity-80">{children}</a>
    : <>{children}</>),
};

interface MarkdownViewProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The markdown source. */
  children: string;
  ref?: Ref<HTMLDivElement>;
  /**
   * Draw a blinking typing caret after the last block: the text is still being
   * written (the chat's in-flight reply). CSS, not a node, because the markdown
   * decides what the last element is and the caret must sit at the end of ITS
   * text rather than on a line of its own below it.
   */
  caret?: boolean;
  /**
   * Per-element renderers, for a surface that draws markdown at a different
   * scale from a document (a 230px sticky note). Plugins stay ours.
   */
  components?: Components;
  /**
   * Extra remark plugins, run AFTER ours (which always apply). For a surface with a
   * syntax of its own: chat replies turn `[<kind>/<project>/<chat>]` into chat
   * links (`lib/chat-links#remarkChatHandles`). Not used in inline mode.
   */
  remarkPlugins?: Options['remarkPlugins'];
  /**
   * Skip `.prose-markdown`, the document styling. Pair it with `components`
   * that supply the surface's own styling; on its own it renders browser
   * defaults, which is the failure this component exists to prevent.
   */
  bare?: boolean;
  /**
   * One line of text with its inline markdown only -- links (also bare URLs), bold,
   * code -- and no block syntax, no document styling and no wrapping paragraph. Links
   * open in a new tab. For a label inside another component (show_ui's Table cells).
   */
  inline?: boolean;
}

/**
 * THE ONE PLACE MARKDOWN IS RENDERED.
 *
 * Every surface that shows markdown -- chat messages, the file preview, skill
 * previews, prompt runs, capture notes, the editor's preview pane -- comes
 * through here, so they cannot drift apart in plugins or in styling.
 *
 * They had drifted: `.prose-markdown` in `index.css` is the project's only
 * prose rule, but the two capture surfaces asked for `prose prose-sm
 * dark:prose-invert`, which are Tailwind Typography classes for a plugin this
 * project does not install. Those classes matched nothing, so capture notes
 * rendered with browser defaults -- oversized headings, no theme colour, no
 * table borders -- and nothing reported it.
 *
 * The wrapper div is part of the component rather than the caller's job,
 * because that class IS the styling; a caller who forgets it gets the same
 * silent failure. `className` merges, and the ref and the usual div handlers
 * pass through so a scrolling, double-clickable preview pane still works.
 */
export default function MarkdownView({ children, className = '', ref, caret = false, components, remarkPlugins, bare = false, inline = false, ...rest }: MarkdownViewProps) {
  if (inline) {
    return (
      <div ref={ref} className={className} {...rest}>
        <ReactMarkdown remarkPlugins={INLINE_PLUGINS} components={INLINE_COMPONENTS}>{children}</ReactMarkdown>
      </div>
    );
  }
  return (
    <div ref={ref} className={bare ? className : `prose-markdown${caret ? ' prose-markdown-caret' : ''} ${className}`} {...rest}>
      <ReactMarkdown remarkPlugins={remarkPlugins ? [...REMARK_PLUGINS!, ...remarkPlugins] : REMARK_PLUGINS} components={bare ? components : { ...LINK_ROW_COMPONENTS, ...components }}>{children}</ReactMarkdown>
    </div>
  );
}
