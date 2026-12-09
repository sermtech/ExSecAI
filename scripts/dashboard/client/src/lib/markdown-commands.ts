import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { SyntaxNode, Tree } from '@lezer/common';
import type { CalloutType } from './markdown-callouts';
import { frontmatterRange } from './prose-decorations';

/**
 * Formatting commands for the prose editor's toolbar and shortcuts.
 * Spec: docs/plans/2026-10-28-prose-editor-formatting-spec.md (D4, D9, D10).
 *
 * Pure: an EditorState in, a TransactionSpec out, so they are tested without a
 * DOM. A command changes ONLY the selected range or the touched lines'
 * prefixes; every other byte of the document is untouched by construction.
 */

export type InlineMark = 'bold' | 'italic' | 'strike' | 'code' | 'highlight';
export type LineKind = 'bullet' | 'number' | 'task' | 'quote';

export type FormatCommand =
  | { kind: 'inline'; mark: InlineMark }
  | { kind: 'heading'; level: 0 | 1 | 2 | 3 }
  | { kind: 'line'; line: LineKind }
  | { kind: 'link' }
  | { kind: 'codeBlock' }
  | { kind: 'rule' }
  | { kind: 'callout'; type: CalloutType };

/** What the toolbar lights up for the current selection. */
export type ActiveFormat = InlineMark | 'h1' | 'h2' | 'h3' | LineKind;

/** Syntax node that carries each inline mark; its first child is the opening marker. */
const INLINE_NODE: Record<InlineMark, string> = {
  bold: 'StrongEmphasis',
  italic: 'Emphasis',
  strike: 'Strikethrough',
  code: 'InlineCode',
  highlight: 'Highlight',
};
const INLINE_MARKER: Record<InlineMark, string> = {
  bold: '**', italic: '*', strike: '~~', code: '`', highlight: '==',
};

type Change = { from: number; to?: number; insert: string };

function treeOf(state: EditorState): Tree {
  // Parse only as far as the selection's line: this runs on every caret move,
  // and the nodes around the selection are all a command needs.
  const upTo = state.doc.lineAt(state.selection.main.to).to;
  return ensureSyntaxTree(state, upTo, 50) ?? syntaxTree(state);
}

/** The innermost `name` node that has the whole selection strictly inside it. */
function enclosing(tree: Tree, name: string, from: number, to: number): SyntaxNode | null {
  for (let n: SyntaxNode | null = tree.resolveInner(from, 0); n; n = n.parent) {
    if (n.name === name && n.from < from && to < n.to) return n;
  }
  return null;
}

function toggleInline(state: EditorState, mark: InlineMark): TransactionSpec {
  const { from, to } = state.selection.main;
  const node = enclosing(treeOf(state), INLINE_NODE[mark], from, to);
  if (node) {
    // The marker length is read from the tree, so `*` vs `_` and ``` `` ``` all undo exactly.
    const len = (node.firstChild?.to ?? node.from) - node.from;
    const changes = [
      { from: node.from, to: node.from + len, insert: '' },
      { from: node.to - len, to: node.to, insert: '' },
    ];
    const map = state.changes(changes);
    return { changes, selection: EditorSelection.single(map.mapPos(from, 1), map.mapPos(to, 1)) };
  }
  const m = INLINE_MARKER[mark];
  // An empty pair parses as no node, so a second press would stack another
  // pair: take back the one the first press inserted, unless it is part of a
  // longer run (the `*` pair inside `****`).
  const len = m.length;
  if (from === to && state.sliceDoc(from - len, from + len) === m + m
    && true
    && true) {
    return { changes: { from: from - len, to: from + len, insert: '' }, selection: EditorSelection.cursor(from - len) };
  }
  // Markers go inside any spaces at the selection's edges: `**beta **` is not bold.
  const text = state.sliceDoc(from, to);
  const start = from + (text.length - text.trimStart().length);
  const end = Math.max(start, to - (text.length - text.trimEnd().length));
  return {
    changes: [{ from: start, insert: m }, { from: end, insert: m }],
    selection: EditorSelection.single(start + m.length, end + m.length),
  };
}

// --- line formats --------------------------------------------------------

/** `indent` is kept on replacement; `end` is where the prefix stops and the text begins. */
type Prefix = { kind: LineKind | 'heading'; indent: number; end: number; level?: number };

function parsePrefix(text: string): Prefix | null {
  let m = /^(#{1,6})[ \t]+/.exec(text);
  if (m) return { kind: 'heading', indent: 0, end: m[0].length, level: m[1].length };
  m = /^(\s*)[-*+][ \t]+\[[ xX]\][ \t]+/.exec(text);
  if (m) return { kind: 'task', indent: m[1].length, end: m[0].length };
  m = /^(\s*)[-*+][ \t]+/.exec(text);
  if (m) return { kind: 'bullet', indent: m[1].length, end: m[0].length };
  m = /^(\s*)\d+[.)][ \t]+/.exec(text);
  if (m) return { kind: 'number', indent: m[1].length, end: m[0].length };
  m = /^(\s*)>[ \t]?/.exec(text);
  if (m) return { kind: 'quote', indent: m[1].length, end: m[0].length };
  return null;
}

type Line = { from: number; to: number; text: string };

/** The lines the main selection touches; a selection ending at a line start excludes that line. */
function touchedLines(state: EditorState): Line[] {
  const { from, to } = state.selection.main;
  const last = state.doc.lineAt(to);
  const endNumber = to > from && to === last.from ? last.number - 1 : last.number;
  const lines: Line[] = [];
  for (let n = state.doc.lineAt(from).number; n <= endNumber; n++) {
    const l = state.doc.line(n);
    lines.push({ from: l.from, to: l.to, text: l.text });
  }
  return lines;
}

/** Blank lines in a multi-line selection are left alone; a lone line is always acted on. */
function actionable(lines: Line[]): Line[] {
  return lines.length > 1 ? lines.filter(l => l.text.trim() !== '') : lines;
}

function mapSelection(state: EditorState, changes: Change[]): TransactionSpec {
  const { from, to } = state.selection.main;
  const map = state.changes(changes);
  // Text inserted exactly at a bare caret goes before it; at a range edge it stays outside.
  return {
    changes,
    selection: EditorSelection.single(map.mapPos(from, from === to ? 1 : -1), map.mapPos(to, 1)),
  };
}

function setHeading(state: EditorState, level: 0 | 1 | 2 | 3): TransactionSpec {
  const lines = actionable(touchedLines(state));
  const prefixes = lines.map(l => parsePrefix(l.text));
  // Choosing the level every line already has turns them back into text.
  const same = level > 0 && prefixes.every(p => p?.kind === 'heading' && p.level === level);
  const target = same ? 0 : level;
  const changes: Change[] = lines.map((l, i) => {
    const p = prefixes[i];
    const end = p?.kind === 'heading' ? p.end : 0;
    return { from: l.from, to: l.from + end, insert: target ? '#'.repeat(target) + ' ' : '' };
  });
  return mapSelection(state, changes);
}

function prefixFor(kind: LineKind, n: number): string {
  switch (kind) {
    case 'bullet': return '- ';
    case 'number': return `${n}. `;
    case 'task': return '- [ ] ';
    case 'quote': return '> ';
  }
}

function toggleLine(state: EditorState, kind: LineKind): TransactionSpec {
  const lines = actionable(touchedLines(state));
  const prefixes = lines.map(l => parsePrefix(l.text));
  const allKind = prefixes.every(p => p?.kind === kind);
  // Pressing Task on a task line keeps the list and drops only the checkbox.
  const target: LineKind | null = allKind ? (kind === 'task' ? 'bullet' : null) : kind;
  const isList = (k?: string) => k === 'bullet' || k === 'number' || k === 'task';
  let count = 0;
  const changes: Change[] = lines.map((l, i) => {
    const p = prefixes[i];
    // Same family only: a list prefix replaces a list prefix, a quote a quote;
    // anything else (a heading, a quote while making a list) stays as text.
    const replaces = p && (kind === 'quote' ? p.kind === 'quote' : isList(p.kind));
    const start = l.from + (replaces ? p.indent : 0);
    const end = replaces ? l.from + p.end : start;
    return { from: start, to: end, insert: target ? prefixFor(target, ++count) : '' };
  });
  return mapSelection(state, changes);
}

// --- link, blocks --------------------------------------------------------

function insertLink(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main;
  if (from === to) {
    return { changes: { from, insert: '[]()' }, selection: EditorSelection.cursor(from + 1) };
  }
  const text = state.sliceDoc(from, to);
  if (/^(https?:\/\/|mailto:|www\.)\S+$/i.test(text)) {
    return { changes: { from, to, insert: `[](${text})` }, selection: EditorSelection.cursor(from + 1) };
  }
  return {
    changes: { from, to, insert: `[${text}]()` },
    selection: EditorSelection.cursor(from + text.length + 3),
  };
}

function insertCodeBlock(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main;
  const lines = touchedLines(state);
  const open = '```\n';
  return {
    changes: [
      { from: lines[0].from, insert: open },
      { from: lines[lines.length - 1].to, insert: '\n```' },
    ],
    selection: EditorSelection.single(from + open.length, to + open.length),
  };
}

function insertRule(state: EditorState): TransactionSpec {
  // The blank line before `---` keeps the line above from becoming a setext heading.
  const line = state.doc.lineAt(state.selection.main.to);
  const insert = '\n\n---\n';
  return {
    changes: { from: line.to, insert },
    selection: EditorSelection.cursor(line.to + insert.length),
  };
}

function wrapCallout(state: EditorState, type: CalloutType): TransactionSpec {
  const changes: Change[] = touchedLines(state).map((l, i) => ({
    from: l.from,
    insert: i === 0 ? `> [!${type}]\n> ` : '> ',
  }));
  const { from, to } = state.selection.main;
  const map = state.changes(changes);
  return { changes, selection: EditorSelection.single(map.mapPos(from, 1), map.mapPos(to, 1)) };
}

/**
 * The change a command makes, or null when it must not act (e.g. a line
 * command inside a task file's frontmatter).
 */
export function formatSpec(state: EditorState, cmd: FormatCommand): TransactionSpec | null {
  // The supervisor parses frontmatter; no command may touch it.
  const fm = frontmatterRange(state.doc.toString());
  if (fm && state.selection.main.from <= fm.to) return null;

  switch (cmd.kind) {
    case 'inline': return toggleInline(state, cmd.mark);
    case 'heading': return setHeading(state, cmd.level);
    case 'line': return toggleLine(state, cmd.line);
    case 'link': return insertLink(state);
    case 'codeBlock': return insertCodeBlock(state);
    case 'rule': return insertRule(state);
    case 'callout': return wrapCallout(state, cmd.type);
  }
}

/** The formats the main selection is inside. */
export function activeFormats(state: EditorState): ReadonlySet<ActiveFormat> {
  const active = new Set<ActiveFormat>();
  const { from, to } = state.selection.main;
  const tree = treeOf(state);

  for (const mark of Object.keys(INLINE_NODE) as InlineMark[]) {
    if (enclosing(tree, INLINE_NODE[mark], from, to)) active.add(mark);
  }

  // A `- x` inside frontmatter or a code block is not a list.
  const fm = frontmatterRange(state.doc.toString());
  if (fm && from <= fm.to) return active;
  const line = state.doc.lineAt(from);
  for (let n: SyntaxNode | null = tree.resolveInner(line.from, 1); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock') return active;
  }
  const p = parsePrefix(line.text);
  if (p?.kind === 'heading') {
    if (p.level! <= 3) active.add(`h${p.level}` as ActiveFormat);
  } else if (p) {
    active.add(p.kind);
  }
  return active;
}
