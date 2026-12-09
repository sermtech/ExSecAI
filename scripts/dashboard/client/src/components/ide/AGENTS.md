# components/ide -- IDE page and the Monaco editor surface

## Purpose

- The IDE page (routes `/ide` and its variants) and the Monaco editor surface:
  buffer ownership, the preview node, open-file tabs and their session backup,
  and drafts layered over server-polled text.

## Ownership

- `components/ide/**` and `pages/IdePage.tsx`, plus the editor-side hooks
  (`useOpenFiles`, `useExternalDraft`) that these components require.
- Map: `IdeTerminalPanel.tsx` (wraps shared `ProjectTerminalsView`), `IdeProjectTabs`,
  `IdePanelStrip`, `IdeStatusBar`, `SplitGroup.tsx`, `ide-layout.ts`, `ide-theme.css`;
  hooks `useIdeLayout.ts`, `useIdeEditors.ts`; `lib/split-tree.ts`.

## Local Contracts

- A draft over server-polled text goes through `hooks/useExternalDraft.ts`: a poll never
  discards unsaved work and never silently picks a winner; a collision is REPORTED via
  `remoteChanged` (`components/RemoteChangedNotice.tsx`, take-theirs / keep-mine).
- `identity` (workflow id, branch id, file path, or `''` while a modal is closed) resets draft
  and conflict. Call `markSaved(saved)` in the mutation's `onSuccess` or the echo reads as a
  conflict.
- Users: Workflows editors, Memory Files editor (`graph/MemoryFilesView.tsx`, identity = active
  tab), task detail editor (`pages/TaskDetailPage.tsx`, identity = task name).
- For any such editor: EVERY save path (toolbar, editor Save, Ctrl+S) returns early unless the
  content is LOADED and the draft is DIRTY; a remote change while dirty is a
  `RemoteChangedNotice`, never an overwrite.
- A Monaco editor OWNS ITS BUFFER; never hand it a controlled `value`
  (`files/SimpleMonacoEditor.tsx`, `files/editor-echo.ts`): `value={undefined}`,
  `defaultValue` seeds, external text applied with `forceMoveMarkers: false` plus `setSelection`.
- `createEchoLog` stores FINGERPRINTS of emitted text and refuses anything the editor authored;
  it resets on `filePath` change and after any external apply.
- Both editors share this via `files/useEditorContentSync.ts`. Call its `syncNow()` from
  `onMount`. A read-only editor takes the push through `model.applyEdits`.
- The preview NODE stays mounted but is not RENDERED unless visible
  (`showPreview ? previewContent : ''`). `ToggleMarkdownEditor` is gone; a guard test fails if
  it returns.
- `useOpenFiles`' session backup is DERIVED from open tabs and debounced (`DIRTY_FLUSH_MS`,
  500ms); it is a crash backup, not a save. Never re-serialise it inside a state updater.
  `closeFile` sets `flushNextRef`; unmount and `pagehide` flush.
- IDE theme: IDE components use `--ide-*` only (`ide-theme.css`, VSCode Dark+ on `.ide-root`),
  the ONE sanctioned raw-hex island. Do not leak `--ide-*` outside `.ide-root` or app tokens
  into new IDE chrome. The palette stays VSCode Dark+ until the owner says otherwise.
- The terminal panel renders the SHARED component (`variant="ide"`); its rules are in
  `components/terminals/AGENTS.md`. `IdePage` lifts `useProjectTerminals`. The IDE keeps only
  panel chrome: move, collapse (Ctrl+J), collapsed strip; `--pt-*` via `.pt-theme-ide`.
- `serverStt` goes to the ACTIVE terminal only, built like ChatPanel's `serverSttProps` WITH
  `captureClaim`.
- The page remounts its workspace subtree via `key={workspaceId}` (`useOpenFiles` scoped
  `'ws:<id>'` initializes from storage).
- Dragging a tree row onto the terminal types its quoted path (ABSOLUTE when the payload has
  `absolutePath`); onto the editor tab strip / empty state it opens the file.
- Position flips ONE Group's `orientation` prop; never branch into two Group trees (remounts
  every terminal). Center layout id is per position (`ide-v-<pos>`).
- Collapse belongs to the library (`Panel collapsible` + `collapsedSize`); `useIdeLayout`
  records every non-collapsed `onResize` in `ide.paneSizes`.
- A collapsed terminal panel renders ONLY its strip, terminals behind `display:none`;
  `isVisible` goes false while collapsed. Pinned by `IdeTerminalPanel.collapse.test.tsx`.
- The rail says only what the page knows: terminals `alive`, editors `isDirty`, explorer none.
  Badge is a NUMBER, `aria-label` a sentence.
- Shortcuts are ignored while focus is in a terminal (`isTerminalFocusTarget`); the status bar's
  three toggles are always visible.
- Splits: ONE pure tree (`lib/split-tree.ts`) for terminal and editor groups; it stores tab
  IDENTIFIERS, never tab objects.
- One component per tree node (`SplitGroup` -> `Branch`), each with its own `useDefaultLayout`;
  `Panel`/`Separator` wrapped in Fragments stay direct children of their `Group`.
- Accepted cost: splitting/closing a group remounts a leaf (scrollback replay); collapsing does
  NOT (pinned by a mount-counting test).
- Editor groups (`useIdeEditors.ts`): a file in two groups is ONE buffer seen twice.
  `closeInGroup` drops the buffer only when NO group shows it; OPEN EDITORS closes through
  `closeEverywhere`.
- `activeFile` / `activeFilePath` are the FOCUSED group's. Split duplicates the active file,
  refused with nothing open. `MAX_EDITOR_GROUPS` = 3. `/files` calls `useOpenFiles` directly.
- `/ide` is the FULL-BLEED route (`Layout.tsx`, `fullBleed`): page is `flex-1 min-h-0`, NO
  viewport arithmetic; never reintroduce a `vh` calc. Mobile `pb-20` stays.
- Full-bleed needs BOTH `h-screen` on the shell row and `min-h-0` on the content column, gated
  on `fullBleed`; neither alone works.
- `FileTreePanel`'s toolbar is a SCROLLING row, never `justify-between`; every child `shrink-0`.
  The IDE passes `collapseTitle`/`collapseSide`.
- Touch: every IDE control >= 24px with a mouse, 44px on `pointer: coarse`; project tab bar
  `h-[35px] coarse:h-auto`, tabs `coarse:min-h-11`, status bar `h-6 coarse:h-11`. `IdePanelStrip`
  is 24px only (`COLLAPSED_STRIP_PX` 28 wide).
- Phone: a one-line note plus a Files / Editor / Terminal segmented control (active on
  `--ide-list-inactive-sel`, never an accent fill; `aria-pressed`). Labels sentence case;
  stopped terminal is a hollow ring.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.
- `npx vitest run src/components/ide/ src/components/terminals src/hooks/useIdeLayout.test.ts src/hooks/useIdeEditors.test.ts src/lib/split-tree.test.ts`
- `npx playwright test --config test/e2e-ui/playwright.config.mjs` (boots its own dashboard on a
  throwaway data root); `test/e2e-ui/ide-height.spec.mjs` holds the height guards.
- Traps: click `#ide-terms .terminal.xterm:visible`, not `.xterm-helper-textarea`; xterm's
  `.xterm-viewport.scrollHeight` never grows; the PTY runs POWERSHELL.
- A `.md` NEVER opens Monaco (it opens `MarkdownFileEditor`): a Monaco assertion must click a
  code file.
- Other gates: `test/manual/external-draft-live-check.mjs`, `test/manual/markdown-caret-repro.mjs`
  (do not "restore" phases 4A/4B), `test/manual/project-terminals-browser-smoke.mjs`.
- Draft tests: `MemoryFilesView.test.tsx`, `MemoryFilesView.restored-tab.test.tsx`,
  `pages/TaskDetailPage.test.tsx`.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-ide.md`. Covers:
- `useExternalDraft` origins, the poll race and the P0 data-loss cases it fixed.
- Why Monaco owns its buffer: `forceMoveMarkers`, the echo-log fingerprint sizing, the blind
  `setValue` bug.
- Preview-render cost and session-backup flush rules; the caret-repro gate phases.
- Layout chrome: position, collapse, SIGWINCH on a 28px panel, rail signals, shortcuts.
- Split tree and editor groups design.
- Full-bleed height measurements and why both halves are needed.
- Toolbar overlap, touch sizing and phone layout history.
- Playwright tier setup and its instrument traps.
