import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { EditorState, Transaction, type Extension } from '@codemirror/state';
import {
  EditorView, keymap, drawSelection, highlightActiveLine, placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { Decoration, WidgetType, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { hiddenMarks, frontmatterRange, isRealLink, isUrlSyntax, type Span } from '../../lib/prose-decorations';
import { toEditorDoc, fromEditorDoc, type LineEnding } from '../../lib/markdown-source';
import { createEchoLog } from '../files/editor-echo';
import { Highlight, highlightTag } from '../../lib/markdown-highlight';
import { calloutType, CALLOUT_TYPES } from '../../lib/markdown-callouts';
import { formatSpec, activeFormats, type FormatCommand, type ActiveFormat } from '../../lib/markdown-commands';

/**
 * The lezer-markdown node names that are PURE SYNTAX -- the characters that
 * make markdown markdown and that you only need to see while editing the line
 * they are on. Anything not listed here is content and is never hidden.
 */
const SYNTAX_NODES = new Set([
  'HeaderMark', 'EmphasisMark', 'StrongMark', 'CodeMark', 'StrikethroughMark',
  'QuoteMark', 'HighlightMark',
]);

/**
 * LinkMark is handled separately, NOT in that set, because lezer parses any
 * bracketed run as an optimistic Link. `[Priority: 1]` in a PRD heading is not
 * a link, and hiding its brackets made them invisible while prd-parser.js
 * requires them literally -- edit the visible text and the story silently
 * drops to priority 99. Only a link with a destination gets its markers
 * hidden; see isRealLink.
 */

/**
 * URL is handled separately too: it is syntax only as a link's destination.
 * A bare `https://...` is a URL node with no link around it, and blanket
 * hiding made every bare link in a note vanish; see isUrlSyntax.
 */

/**
 * ListMark is deliberately NOT in that set. Hiding a list's `-` without
 * drawing a bullet in its place turns a list into a run of bulletless lines,
 * which reads worse than the marker did -- and drawing one means a widget
 * whose click target and caret behaviour have to be got right. A `-` is a
 * perfectly good bullet. Task checkboxes are the same argument and are the
 * obvious next thing here, since PRDs are full of them.
 */

/** Block nodes that get a class so CSS can size them like real prose. */
const BLOCK_CLASS: Record<string, string> = {
  ATXHeading1: 'cm-h1', ATXHeading2: 'cm-h2', ATXHeading3: 'cm-h3',
  ATXHeading4: 'cm-h4', ATXHeading5: 'cm-h5', ATXHeading6: 'cm-h6',
  Blockquote: 'cm-quote',
};

const hidden = Decoration.replace({});
/** Frontmatter reads as metadata, not as the document's first heading. */
const frontmatterLine = Decoration.line({ class: 'cm-frontmatter' });

/**
 * A real checkbox in place of `[ ]` / `[x]`.
 *
 * Rendered even on the caret's line, unlike the syntax markers: a checkbox is
 * a CONTROL, not noise you need out of the way to read. PRDs and task files
 * here are largely checkbox lists, and ticking one by clicking is the point.
 * The click edits the two characters between the brackets and nothing else, so
 * the document stays exactly as authored.
 */
class CheckboxWidget extends WidgetType {
  // Declared rather than taken as constructor parameter properties: this
  // project compiles with `erasableSyntaxOnly`, which forbids those.
  checked: boolean;
  from: number;
  to: number;

  constructor(checked: boolean, from: number, to: number) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }

  // Without this CodeMirror rebuilds every checkbox on each update, which
  // would throw away the one the user is mid-click on.
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.from === this.from;
  }

  // A button with role=checkbox, the DOM twin of ui/TouchCheckbox: a native
  // checkbox is a 13px target, while this one is 24px with a mouse and 44px on
  // a finger (theme below), with the drawn box inside it.
  toDOM(view: EditorView) {
    const box = document.createElement('button');
    box.type = 'button';
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    box.className = 'cm-task-checkbox';
    box.setAttribute('aria-label', this.checked ? 'Done' : 'Not done');
    const mark = document.createElement('span');
    mark.className = 'cm-task-box';
    mark.setAttribute('aria-hidden', 'true');
    if (this.checked) {
      // lucide's Check, drawn by hand: a widget builds plain DOM, not React.
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '3');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      line.setAttribute('points', '20 6 9 17 4 12');
      svg.appendChild(line);
      mark.appendChild(svg);
    }
    box.appendChild(mark);
    box.onmousedown = (e) => {
      // mousedown, not click: CodeMirror would otherwise move the caret into
      // the marker first and the change would land at the wrong offset.
      e.preventDefault();
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' },
      });
    };
    return box;
  }

  ignoreEvent() { return false; }
}

/**
 * Hides markdown syntax except on the line the caret is on.
 *
 * The decision itself lives in `lib/prose-decorations.ts` so it can be tested
 * without an editor; this walks the syntax tree to find the markers and turns
 * the answer into decorations.
 */
const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) {
      // Selection changes matter as much as document changes here: moving the
      // caret onto a line is what reveals that line's syntax.
      // focusChanged matters too: an unfocused editor hides everything, so
      // gaining or losing focus changes what is drawn.
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged) {
        this.decorations = this.build(u.view);
      }
    }

    build(view: EditorView): DecorationSet {
      const doc = view.state.doc;
      // Markdown has no concept of frontmatter: it reads the block as a setext
      // heading whose underline is the closing fence. Left alone, every task
      // file in this app opens as a giant heading with its `---` hidden. So
      // the block is identified by its own rule and excluded from both the
      // heading styling and the syntax hiding.
      const fm = frontmatterRange(doc.toString());
      const inFrontmatter = (from: number) => !!fm && from < fm.to;

      const marks: Span[] = [];
      const blocks: Array<Span & { cls: string }> = [];
      const tasks: Array<Span & { checked: boolean }> = [];
      const linkMarks: Span[] = [];
      const bareBrackets: Span[] = [];
      // A GitHub alert colors every line of its blockquote; its first line is the title.
      const calloutLines: Array<{ from: number; cls: string }> = [];
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(view.state).iterate({
          from, to,
          enter: (node) => {
            if (inFrontmatter(node.from)) return;
            if (SYNTAX_NODES.has(node.name)) {
              marks.push({ from: node.from, to: node.to });
            }
            if (node.name === 'URL') {
              const prev = node.node.prevSibling;
              const before = prev ? doc.sliceString(prev.from, prev.to) : undefined;
              if (isUrlSyntax(node.node.parent?.name, before)) {
                marks.push({ from: node.from, to: node.to });
              }
            }
            if (node.name === 'Link' && !isRealLink(doc.sliceString(node.from, node.to))) {
              // Not a link at all: leave its brackets alone. Recorded so the
              // LinkMarks inside it can be skipped below.
              bareBrackets.push({ from: node.from, to: node.to });
            }
            if (node.name === 'LinkMark') {
              linkMarks.push({ from: node.from, to: node.to });
            }
            if (node.name === 'TaskMarker') {
              tasks.push({
                from: node.from, to: node.to,
                checked: /\[[^ \]]\]/.test(doc.sliceString(node.from, node.to)),
              });
            }
            const cls = BLOCK_CLASS[node.name];
            if (cls) blocks.push({ from: node.from, to: node.to, cls });
            if (node.name === 'Blockquote' && node.node.parent?.name !== 'Blockquote') {
              const first = doc.lineAt(node.from);
              const type = calloutType(first.text);
              if (type) {
                const last = doc.lineAt(node.to).number;
                for (let n = first.number; n <= last; n++) {
                  const title = n === first.number ? ' cm-callout-title' : '';
                  calloutLines.push({ from: doc.line(n).from, cls: `cm-callout cm-callout-${type.toLowerCase()}${title}` });
                }
              }
            }
          },
        });
      }

      // A LinkMark counts as syntax only when it belongs to a genuine link.
      for (const m of linkMarks) {
        if (!bareBrackets.some(b => m.from >= b.from && m.to <= b.to)) marks.push(m);
      }

      // An editor nobody has touched should read as a finished document.
      // CodeMirror's selection defaults to offset 0, which would otherwise
      // reveal the first line's syntax on every unfocused editor on the page.
      const selection = view.hasFocus
        ? view.state.selection.ranges.map(r => ({ from: r.from, to: r.to }))
        : [];

      // Only the lines the SELECTION touches are candidates for revealing, so
      // only those need collecting. Walking the whole document here cost
      // O(total lines) on every scroll frame, on exactly the large files where
      // that hurts most, for a set hiddenMarks would immediately filter down
      // to this anyway.
      const lines: Span[] = [];
      for (const r of view.hasFocus ? view.state.selection.ranges : []) {
        const first = doc.lineAt(r.from);
        const last = r.to === r.from ? first : doc.lineAt(r.to);
        for (let n = first.number; n <= last.number; n++) {
          const l = doc.line(n);
          lines.push({ from: l.from, to: l.to });
        }
      }
      const toHide = hiddenMarks(marks, lines, selection);

      // A RangeSetBuilder demands ranges in ascending order, and these all
      // interleave, so they are merged and sorted first. Line decorations sort
      // before anything else starting at the same offset.
      const all: Array<{ from: number; to: number; deco: Decoration; line?: boolean }> = [
        ...blocks.map(b => ({ from: b.from, to: b.to, deco: Decoration.mark({ class: b.cls }) })),
        ...toHide.map(h => ({ from: h.from, to: h.to, deco: hidden })),
        ...tasks.map(t => ({
          from: t.from, to: t.to,
          deco: Decoration.replace({ widget: new CheckboxWidget(t.checked, t.from, t.to) }),
        })),
      ];

      for (const c of calloutLines) {
        all.push({ from: c.from, to: c.from, deco: Decoration.line({ class: c.cls }), line: true });
      }

      if (fm) {
        for (let n = 1; n <= doc.lines; n++) {
          const l = doc.line(n);
          if (l.from >= fm.to) break;
          all.push({ from: l.from, to: l.from, deco: frontmatterLine, line: true });
        }
      }

      all.sort((a, b) => a.from - b.from || Number(!!b.line) - Number(!!a.line) || a.to - b.to);

      const builder = new RangeSetBuilder<Decoration>();
      for (const r of all) builder.add(r.from, r.to, r.deco);
      return builder.finish();
    }
  },
  { decorations: v => v.decorations },
);

/** Inline styling. Block sizes come from the classes above, via index.css. */
const proseHighlight = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  // tags.url too: a bare `https://...` is a link with no text but its URL.
  { tag: [tags.link, tags.url], color: 'var(--status-info)', textDecoration: 'underline' },
  { tag: highlightTag, backgroundColor: 'var(--highlight-bg)', color: 'var(--text-emphasis)', borderRadius: '3px' },
  { tag: tags.monospace, fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: '0.9em' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-primary)', backgroundColor: 'transparent' },
  '.cm-content': {
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
    fontSize: '14.5px', lineHeight: '1.7', padding: '16px 0', caretColor: 'var(--text-primary)',
  },
  '.cm-scroller': { overflow: 'auto' },
  // The house focus ring (CROSS-08 / CROSS-15): the focused editor draws the
  // accent outline, inset so the rounded container cannot clip it.
  '&.cm-focused': { outline: '2px solid var(--accent-primary)', outlineOffset: '-2px' },
  '.cm-line': { padding: '0 20px' },
  '.cm-h1': { fontSize: '1.7em', fontWeight: '700', lineHeight: '1.3' },
  '.cm-h2': { fontSize: '1.35em', fontWeight: '650', lineHeight: '1.3' },
  '.cm-h3': { fontSize: '1.15em', fontWeight: '650' },
  '.cm-h4, .cm-h5, .cm-h6': { fontWeight: '650', color: 'var(--text-secondary)' },
  '.cm-quote': { color: 'var(--text-secondary)', fontStyle: 'italic' },
  '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.03)' },
  // The caret and the selection come from the app's theme. This editor never
  // declares itself dark, so CodeMirror's own defaults are its LIGHT ones -- a
  // black caret and a pale lavender selection -- which are invisible, or make
  // the selected text unreadable, on every dark theme. The selection selectors
  // repeat the base theme's shape: equal specificity, and this theme loads later.
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text-primary)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--status-info) 30%, transparent)',
  },
  '.cm-placeholder': { color: 'var(--text-muted)', fontStyle: 'italic' },
  // GitHub alerts: the type's rule and wash on every line, the title in its color.
  // A callout body is ordinary text, not the italic of a plain quote.
  '.cm-callout': { borderLeft: '3px solid transparent' },
  '.cm-callout .cm-quote': { fontStyle: 'normal', color: 'var(--text-primary)' },
  '.cm-callout-title, .cm-callout-title .cm-quote': { fontWeight: '650', fontSize: '0.85em', letterSpacing: '0.02em' },
  // `[!WARNING]` parses as a bare bracket run, which the link style would paint blue.
  '.cm-callout-title span': { color: 'inherit', textDecoration: 'none' },
  ...Object.fromEntries(CALLOUT_TYPES.flatMap((t) => {
    const k = t.toLowerCase();
    return [
      [`.cm-callout-${k}`, { borderLeftColor: `var(--callout-${k})`, backgroundColor: `var(--callout-${k}-bg)` }],
      [`.cm-callout-${k}.cm-callout-title, .cm-callout-${k}.cm-callout-title .cm-quote`, { color: `var(--callout-${k})` }],
    ];
  })),
  '.cm-frontmatter': {
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    fontSize: '12px',
    color: 'var(--text-secondary)',
    backgroundColor: 'rgba(255,255,255,0.03)',
    // Sized and coloured as metadata so it cannot be mistaken for a heading,
    // which is exactly what markdown itself thinks it is.
  },
  // The hit area is the button: 24px with a mouse (Rule H1), 44px on a finger
  // (Rule H2), so a task line grows to 44px on touch rather than letting two
  // lines' targets overlap. The negative left margin keeps the drawn box where
  // the marker was, inside the line's 20px padding.
  '.cm-task-checkbox': {
    display: 'inline-grid',
    placeItems: 'center',
    verticalAlign: 'middle',
    width: '24px',
    height: '24px',
    margin: '0 2px 0 -5px',
    padding: '0',
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
  },
  '.cm-task-checkbox:focus-visible': { outline: '2px solid var(--accent-primary)', outlineOffset: '1px', borderRadius: '6px' },
  '.cm-task-box': {
    display: 'grid',
    placeItems: 'center',
    width: '14px',
    height: '14px',
    borderRadius: '3px',
    border: '1px solid var(--border-hover)',
    backgroundColor: 'var(--bg-primary)',
    color: 'var(--on-accent)',
  },
  '.cm-task-box svg': { width: '12px', height: '12px' },
  '.cm-task-checkbox[aria-checked="true"] .cm-task-box': {
    backgroundColor: 'var(--accent-primary)',
    borderColor: 'var(--accent-primary)',
  },
  '@media (pointer: coarse)': {
    '.cm-task-checkbox': { width: '44px', height: '44px', margin: '0 -6px 0 -12px' },
    '.cm-task-box': { width: '20px', height: '20px' },
    '.cm-task-box svg': { width: '16px', height: '16px' },
  },
});

interface ProseEditorProps {
  content: string;
  onChange: (content: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
  placeholder?: string;
  /**
   * WHICH DOCUMENT THIS IS. Changing it starts a genuinely new editor: new
   * buffer, empty undo history, forgotten echoes.
   *
   * Not optional in spirit even though it has a default: callers that swap the
   * `content` prop between different FILES without changing this are the case
   * that corrupts data. `MemoryFilesView` does exactly that when you click
   * another memory tab, and before this the swap was an ordinary undoable
   * edit -- so Ctrl+Z reverted the buffer to the PREVIOUS file's text while
   * the tab still named the new one, and the next save wrote one file's
   * contents into the other. Both agent-persona files the bootstrap reads.
   */
  identity?: string;
  /** The toolbar's way in: run a formatting command on the current selection. */
  ref?: Ref<ProseEditorHandle>;
  /** Told whenever the formats around the selection change, to light the toolbar. */
  onActiveFormats?: (active: ReadonlySet<ActiveFormat>) => void;
}

export interface ProseEditorHandle {
  /** Applies the command (nothing when it refuses, e.g. in frontmatter) and keeps focus here. */
  run(cmd: FormatCommand): void;
}

/** Shortcuts (spec D8). Not Mod-K: Layout binds Ctrl+K to the command palette even in editors. */
const FORMAT_KEYS: Array<[string, FormatCommand]> = [
  ['Mod-b', { kind: 'inline', mark: 'bold' }],
  ['Mod-i', { kind: 'inline', mark: 'italic' }],
  ['Mod-Shift-x', { kind: 'inline', mark: 'strike' }],
  ['Mod-Shift-h', { kind: 'inline', mark: 'highlight' }],
];

function runFormat(view: EditorView, cmd: FormatCommand): boolean {
  const spec = formatSpec(view.state, cmd);
  if (spec) view.dispatch({ ...spec, scrollIntoView: true });
  return true;
}

const sameSet = (a: ReadonlySet<ActiveFormat>, b: ReadonlySet<ActiveFormat>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

/**
 * Markdown edited as prose: the document is rendered as you type into it, and
 * only the line under the caret shows its syntax.
 *
 * BYTE FIDELITY IS THE CONTRACT. These files are machine-read -- the
 * supervisor parses task frontmatter, ralph ticks PRD checkboxes -- so the text
 * handed back is the text that came in, unchanged except for what the user
 * typed. CodeMirror joins its lines with "\n" whatever it was given, so the
 * document's own line ending is captured on the way in and restored on the way
 * out; see lib/markdown-source.ts, and the corpus gate that proves it over
 * every real file this app owns.
 *
 * There is NO document model in between: CodeMirror edits the source text
 * directly, which is why this cannot round-trip a file into something subtly
 * different the way a block editor would.
 */
export default function ProseEditor({
  content, onChange, onSave, readOnly = false, placeholder, identity = '', ref, onActiveFormats,
}: ProseEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const endingRef = useRef<LineEnding>('\n');
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onSaveRef.current = onSave; }, [onSave]);
  const onActiveRef = useRef(onActiveFormats);
  useEffect(() => { onActiveRef.current = onActiveFormats; }, [onActiveFormats]);
  useImperativeHandle(ref, () => ({
    run(cmd) {
      const view = viewRef.current;
      if (!view || readOnly) return;
      runFormat(view, cmd);
      // A toolbar menu takes focus while it is open; give it back to the text.
      view.focus();
    },
  }), [readOnly]);
  // What this editor has emitted, so the content prop coming back round is not
  // mistaken for an external change. The SAME log the Monaco path uses, and
  // for the same reason: remembering only the LAST emission is not enough,
  // because a parent render that loses the race with typing delivers a value
  // from several keystrokes ago, and that stale echo is indistinguishable from
  // an external change without a history. See editor-echo.ts.
  const echoRef = useRef(createEchoLog());
  // Tab indents here, so the way OUT is announced (CROSS-08): CodeMirror's
  // tab-focus mode lets Tab leave within 2s of an Escape. The hint is the
  // editable surface's accessible description, drawn while it has focus.
  const hintId = useId();
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!hostRef.current) return;
    const { doc, lineEnding } = toEditorDoc(content);
    endingRef.current = lineEnding;

    const extensions: Extension[] = [
      history(),
      drawSelection(),
      highlightActiveLine(),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => { onSaveRef.current?.(); return true; } },
        // Before defaultKeymap, whose Mod-i is select-parent-syntax.
        ...(readOnly ? [] : FORMAT_KEYS.map(([key, cmd]) => ({ key, preventDefault: true, run: (v: EditorView) => runFormat(v, cmd) }))),
        ...historyKeymap,
        ...defaultKeymap,
        ...(readOnly ? [] : [indentWithTab]),
      ]),
      markdown({ base: markdownLanguage, extensions: [Highlight] }),
      syntaxHighlighting(proseHighlight),
      livePreview,
      theme,
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      EditorView.updateListener.of(u => {
        if (!u.docChanged) return;
        const text = fromEditorDoc(u.state.doc.toString(), endingRef.current);
        echoRef.current.remember(text);
        onChangeRef.current(text);
      }),
    ];
    if (placeholder) extensions.push(cmPlaceholder(placeholder));
    let lastActive: ReadonlySet<ActiveFormat> = new Set();
    extensions.push(EditorView.updateListener.of(u => {
      if (!onActiveRef.current || !(u.selectionSet || u.docChanged)) return;
      const next = activeFormats(u.state);
      if (sameSet(next, lastActive)) return;
      lastActive = next;
      onActiveRef.current(next);
    }));
    if (!readOnly) {
      extensions.push(
        EditorView.contentAttributes.of({ 'aria-describedby': hintId }),
        EditorView.updateListener.of(u => { if (u.focusChanged) setFocused(u.view.hasFocus); }),
      );
    }

    const view = new EditorView({ state: EditorState.create({ doc, extensions }), parent: hostRef.current });
    viewRef.current = view;
    echoRef.current.reset();
    return () => { view.destroy(); viewRef.current = null; };
    // Rebuilt only for a different DOCUMENT. Rebuilding on every content prop
    // would throw away the undo history and the caret on each keystroke;
    // NOT rebuilding when the document changes is what let undo cross from one
    // file into another. External content for the SAME document arrives
    // through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, readOnly, placeholder]);

  // Apply genuinely external content only.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (echoRef.current.authored(content)) return;       // our own typing, however late
    const current = fromEditorDoc(view.state.doc.toString(), endingRef.current);
    if (content === current) return;                     // already in sync

    const { doc, lineEnding } = toEditorDoc(content);
    endingRef.current = lineEnding;
    view.dispatch({
      // Dispatched as a change, not a rebuild, so CodeMirror maps the
      // selection through it instead of dropping the caret at the top.
      changes: { from: 0, to: view.state.doc.length, insert: doc },
      // NOT UNDOABLE. An external replace is not something the user did, and
      // an undo that steps back across one takes the buffer somewhere the user
      // never typed -- which, when the caller swaps documents in place, is a
      // different file's contents under this file's name.
      annotations: Transaction.addToHistory.of(false),
    });
    echoRef.current.remember(content);
  }, [content]);

  return (
    <div className="relative h-full">
      <div ref={hostRef} className="h-full overflow-hidden" data-testid="prose-editor" />
      {!readOnly && (
        <div
          id={hintId}
          className={focused
            ? 'pointer-events-none absolute bottom-2 right-3 coarse:hidden text-mini text-fg-muted bg-surface border border-line rounded px-1.5 py-0.5'
            : 'hidden'}
        >
          Tab indents. Esc then Tab to leave.
        </div>
      )}
    </div>
  );
}
