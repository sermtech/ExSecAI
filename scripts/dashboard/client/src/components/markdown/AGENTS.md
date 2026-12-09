# components/markdown -- markdown rendering and editing

## Purpose

- Owns markdown in both directions: how it is rendered and how it is edited.

## Ownership

- `components/markdown/**`. Nothing else in the client may hand-roll markdown
  rendering or parsing.
- Also owned here, though they live in `lib/` so they test without a DOM:
  `lib/markdown-commands.ts` (the toolbar's commands), `lib/markdown-highlight.ts`
  (the `==text==` parser extension), `lib/markdown-callouts.ts` (GitHub alert types),
  `lib/prose-decorations.ts` and `lib/markdown-source.ts`.
- Map: `MarkdownView` (render), `MarkdownEditor` (edit; PROSE = `ProseEditor`, CodeMirror 6;
  SOURCE = raw Monaco), `FormattingToolbar`.

## Local Contracts

- `MarkdownView` is the ONLY place `react-markdown` is imported and the only place
  `.prose-markdown` is applied; `MarkdownEditor` is the ONLY markdown editing surface.
- Guard tests keep the count at one: `markdown-renderer-single-source`,
  `markdown-editor-single-source` (read the tree via `import.meta.glob`, assert they can SEE it).
- Another scale (e.g. flow sticky notes) passes `bare` + `components`; a surface with its own
  syntax adds `remarkPlugins`, run AFTER ours (`lib/chat-links#remarkChatHandles`).
- `MarkdownEditor` has TWO modes: PROSE (default) and SOURCE. `loadMode` reads a stored
  `preview` or `split` as prose. `modeKey` is PER SURFACE; omitting it means "always start in
  prose" and write nothing down.
- PROSE IS REFUSED FOR ANY DOCUMENT IT CANNOT RETURN UNCHANGED, and that outranks the stored
  preference: `lib/markdown-source.ts` restores the document's own line ending; a MIXED-ending
  file opens in source with the reason on screen and Prose disabled.
- Syntax hiding is pure and tested in `lib/prose-decorations.ts#hiddenMarks`; hidden except on
  the caret's line. An UNFOCUSED editor hides everything.
- `ListMark` is NOT hidden. `TaskMarker` is replaced by a real clickable checkbox, even on the
  caret's line.
- `LinkMark` is not blanket-hidden: only a link with a destination gets tidied (`isRealLink`);
  `prd-parser.js` requires `[Priority: N]` brackets literally.
- A `URL` is hidden only as the destination of a `Link` or `Image` (`isUrlSyntax`); elsewhere
  it is the text, styled as a link (`tags.url`).
- Caret and selection take app theme colors: `.cm-cursor` = `--text-primary`, selection a
  `--status-info` wash, same selector shape as the base theme (no `!important`).
- Frontmatter: `frontmatterRange` excludes the block from heading styling and syntax hiding.
- `identity` says WHICH DOCUMENT this is; change it whenever `content` swaps files. Two guards,
  either sufficient: external dispatch carries `Transaction.addToHistory.of(false)`, and a
  changed `identity` rebuilds the editor.
- CodeMirror is lazily imported in its own chunk, off the entry path
  (`test/manual/first-load-budget-gate.mjs`).
- `filePath` names the buffer (Monaco's language and `useEditorContentSync` echo-log identity):
  pass the real path where there is one.
- The preview is never RENDERED unless visible (its node stays for scroll).
- `SimpleMonacoEditor` is fine for `.ts`, `.json` or a runtime path; the guard forbids handing
  it a LITERAL `.md` (element-scoped).
- SAVES ONLY WHEN DIRTY, DRAWS A SAVE ONLY WHEN IT CAN SAVE: toolbar Save and Ctrl+S call
  `onSave` only while dirty; no `onSave` means no toolbar Save.
- Props: `dirty` (caller decides alone; omitted = differs from last outside value or last save),
  `hideToolbarSave` (Ctrl+S still saves, gated the same), `placeholder`.
- `onSave` promise: resolve marks clean; resolve `false` or reject stays dirty. A surface with
  its ONE own Save passes no `onSave` and owns Ctrl+S.
- SOURCE mode errors after `SOURCE_LOAD_TIMEOUT_MS` (15 s). Prose shows a focus ring and the
  hint "Tab indents. Esc then Tab to leave."
- `<MarkdownView caret>`: CSS caret (`.prose-markdown-caret` in `index.css`) after the last
  block's text; none after a table or rule; stops under `prefers-reduced-motion`.
- `<MarkdownView inline>` IS LINKS ONLY: every other construct disabled at the tokenizer
  (`INLINE_DISABLED`); keeps `[label](url)`, `<url>`, bare URL. Non-http(s)/mailto links render
  as text. No `.prose-markdown`, no wrapping `<p>`.
- A link-only `li` or `p` gets `data-link-row` (decided in `linkOnly` on the hast node);
  `index.css` makes it a 44px row under `pointer: coarse`. `bare` surfaces get no marking; a
  caller's own `li`/`p` replaces the marker.
- Toolbar: one row (`FormattingToolbar` left, Save / Prose / Source right). Prose only; source
  shows Save and modes; read-only shows nothing.
- What fits is a CONTAINER QUERY (`ROW_ONLY_CLASS`), never JS measuring. Wrap a row-only control
  in `<span data-row-only className={ROW_ONLY_CLASS}>`; the More menu takes hidden ones plus
  `moreExtras`.
- The row cancels mousedown/pointerdown; `ProseEditor`'s `run(cmd)` refocuses the text.
- COMMANDS CHANGE ONLY THE CHANGE: `lib/markdown-commands.ts#formatSpec` is pure, touches only
  the selection or line prefixes, re-press restores bytes, REFUSES (null) in task frontmatter.
- Keys: Ctrl+B, Ctrl+I, Ctrl+Shift+X, Ctrl+Shift+H. NOT Ctrl+K (`Layout.tsx` command palette).
- `==text==` highlight: lezer extension in the editor, `remark-flexible-markers` with
  `actionForEmptyContent: 'keep'` in `MarkdownView`.
- GitHub alerts `> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`: `calloutType` in the editor,
  `remark-github-blockquote-alert` in `MarkdownView`.
- The side-by-side Split was removed: never asked for.
- A caller that swaps `content` without changing `identity` let Ctrl+Z revert to the PREVIOUS
  file and the next save write it there.
- Colors: `--highlight-bg`, `--text-emphasis`, `--callout-*` in `index.css`, held to 4.5:1 by
  `lib/live-contrast.test.ts`.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.
- Live gates: `test/manual/prose-editor-live-check.mjs --spawn`,
  `test/manual/markdown-modes-live-check.mjs`, `markdown-view-live-check.mjs`; corpus gate
  `test/manual/markdown-roundtrip-corpus-gate.ts`.
- Tests: `MarkdownView.test.tsx` "MarkdownView inline".

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-markdown.md`. Covers:
- Why one renderer/editor (the drift cost) and how the guard tests read the tree.
- Prose/source modes, line-ending fidelity and the corpus numbers.
- Syntax-hiding rules: ListMark, TaskMarker, LinkMark, URL, frontmatter, caret colors.
- The `identity` data-loss case and its two guards.
- Save gating, props, timeouts and the findings behind them.
- `caret`, `inline`, link-row touch sizing.
- Formatting toolbar, commands, key bindings, highlight and callout plugins.
- Live gate results and what each measures.
