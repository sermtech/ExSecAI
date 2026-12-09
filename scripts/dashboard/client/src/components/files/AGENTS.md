# components/files -- files, drag-and-drop, attachments, screen sharing

## Purpose

- Everything that moves a file or a frame into or out of the app: the internal
  drag contract, folder-targeted upload, composer drops, attachments, screen
  sharing and screenshots, and download URL construction.
- The ONE file viewer every explorer opens a file in (`FileViewer.tsx`).

## Ownership

- `components/files/**` (including `dragPayload.ts`), the attachment and drop
  hooks in `hooks/`, and the screen-share capability gate.
- Download URLs are built by the API modules in `lib/api/`, never hand-assembled here.
- Map: `FileViewer.tsx`, `dragPayload.ts`, `drop-target.ts`, `useOsFileDrop.ts`,
  `file-row-actions.ts` + `FileRowActions.tsx`, `multi-select.ts`, `useReveal.ts`,
  `SimpleMonacoEditor.tsx`, `editor-echo.ts`, `useEditorContentSync.ts`; hooks
  `useComposerDrop.ts`, `useAttachments.ts`, `useScreenAttach.ts`,
  `useScreenShare.ts`, `useComposerScreenShare.ts`; lib `file-types.ts`, `composer-drop.ts`,
  `captureOneFrame.ts`, `frame-capture.ts`, `chatProactiveDefaults.ts`.

## Local Contracts

- `lib/file-types.ts` is the client's only extension table (kinds `text | markdown | image | pdf
  | video | audio | binary`); a HAND MIRROR of `scripts/dashboard/server/lib/file-types.js`,
  guarded by `lib/file-types.drift.test.ts`: edit the server table first. No caller keeps its own set.
- `kindFromName` returns null for an unknown extension, never a guess; it is only the pre-fetch
  icon hint. `readFileContent` is the checked reader of a content route's JSON.
- The SERVER decides a file's kind: content routes answer JSON (text/markdown with `content`,
  other kinds metadata, NO bytes); `?raw=1` is the bytes (real MIME, HTTP Range). `OpenFile`
  carries no `viewType`.
- `FileViewer.tsx` renders by kind; ONLY text and markdown reach an editor (`renderEditable` is
  never consulted for another kind). `variant="peek"` is read-only Quick Look. `PdfViewer` takes
  only a `url`.
- Four hosts, no per-kind branches: `FileViewerPanel`, `FilePreviewModal`,
  `AgentFileEditorModal`, `FilesColumnView#QuickLookPanel`.
- `FilePreviewModal`: HTML in a sandboxed iframe with Edit toggle, JSONL as
  `ActivityCardStream` (no Save); `readOnly` drops Edit and Delete; every text file opens
  READ-ONLY behind one Edit / View switch and the modal draws the ONE Save.
- Every save sends `expectedModified` and keeps the buffer dirty on a 409. Never offer Save for a
  non-editable kind.
- `dragPayload.ts` is the ONE encoder/decoder for `application/x-exsecai-file`
  (`{scope, workspaceId?, path, name, type, absolutePath?}`); pure.
- `encodeFileDrag` ALSO sets `text/plain` to the path. `decodeFileDrag` returns `null`, never
  throws. `hasInternalFileDrag`/`hasOsFiles` read `dt.types` ONLY.
- `hasOsFiles` is the ONE definition of "drag carries OS files" (tolerates a missing
  `DataTransfer`).
- `absolutePath` is set by a WORKSPACE tree only (`absoluteDragPath()`); General leaves it out.
  "Open terminal here" only when `onOpenTerminalHere` is given.
- Drop target rule lives ONLY in `drop-target.ts#resolveDropDir(node, selectedDir)`: dir row ->
  itself, file row -> its parent, empty space -> selected folder (`''` = root).
- Per-row drag state is `useOsFileDrop.ts` (nesting counter + `stopPropagation` every phase);
  `DropZone` resets on `onDropCapture`. Rows accept ONLY OS file drags.
- `FileTreePanel` owns a SELECTED FOLDER, persisted per scope by `selectedDirKey`, reported via
  `onSelectedDirChange` -> `AgentFileRail` -> `WorkspaceExplorer` -> `WorkspaceFolderContext`
  (`WorkspaceMissionPage`, seeded from `loadSelectedDir`).
- `useFileUpload(workspaceId?)` routes to `/api/workspaces/:id/files/upload` or
  `/api/files/upload`, and names the destination from the paths the SERVER reports saving.
- ONE composer drop handler: `hooks/useComposerDrop.ts` over pure `lib/composer-drop.ts`, used by
  `ChatPanel`, `AgentLane`, `AgentDock` and nothing else. OS files are SAVED then referenced; an
  internal row drag only adds the path. A paste of files is a drop.
- `resolveUploadDir`: rail-selected folder (root when none), or `UPLOADS/` for a project composer.
- `buildFileReference` is the ONE format (the plain relative path); no `@`-mention system, do not
  reintroduce a second format. `appendReference` only ADDS.
- `partitionDroppedFiles` saves EVERY file and ALSO routes images to `useAttachments`.
- The paperclip is the same path: pickers call `acceptFiles(files)`; the hidden
  `<input type="file">` in `ChatInputBar` carries NO `accept` filter.
- A 2xx upload reporting `saved: []` is REFUSED with a toast. `dragScopeRefusal` refuses an
  internal drag from another scope with a toast naming the path.
- `useAttachments` produces exactly two kinds, `image` and `document`; `getProcessedData`
  switches exhaustively. No `pdf-fallback`; `sendPrompt` is `(text, images?, options?)`.
- No inline refusal is console-only: `useAttachments` toasts every declined file (needs a
  `ToastProvider`). Decision is pure `admitInlineAttachments`, owning `MAX_INLINE_ATTACHMENTS`
  (5) and `MAX_INLINE_FILE_BYTES` (10MB). `addFiles` does no async work inside a state updater.
- Screen sharing: SCREENSHOT (`lib/captureOneFrame.ts` + `hooks/useScreenAttach.ts`) and LIVE
  SHARE (`useScreenShare.ts` + `useComposerScreenShare.ts`), via one cluster in `ChatInputBar.tsx`.
- `captureOneFrame` RELEASES THE STREAM ON EVERY EXIT; waits for a PAINTED frame, redraws up to
  3 times, then REFUSES a blank frame.
- `canCaptureScreen()` is the ONE capability gate (tests `getDisplayMedia`); absent -> no button.
- A cancelled picker (`NotAllowedError`) is SILENT; every other failure is reported by name.
- `lib/frame-capture.ts` stays DOM-FREE. `BLANK_SPREAD_THRESHOLD` is 1, set BY MEASUREMENT
  (`test/manual/blank-threshold-measure.mjs`); never raise it on reasoning alone.
- `useScreenShare` drops a blank frame BEFORE hashing and empties the hold with it.
- `on-ask` is the default; `proactive` needs `canBeProactive` AND the per-share switch, NEVER
  remembered. Chat `proactiveFloorMs` is `CHAT_PROACTIVE_DEFAULT_MS`.
- `lib/chatProactiveDefaults.ts` is a HAND MIRROR of `scripts/core/chat-screen-contract.js`,
  guarded by `chatProactiveDefaults.drift.test.ts`.
- `takeFrames` is DELIBERATELY NOT MEMOIZED; every composer lists it in its dep array.
- `screenShareControl(share)` is the ONE rule for when share controls show and what they expose.
- `useAttachments.addImage` takes an already-encoded capture under the same
  `MAX_INLINE_ATTACHMENTS` ceiling; do not push frames back through `addFiles`.
- `useChatSocket.sendProactivePrompt` adds NO optimistic user message and does not set
  `isStreaming`.
- The workspace has ONE share (`WorkspaceAgentProvider`,
  `workspace/workspace-screen-share-context.ts`, `useWorkspaceScreenShare()`), a SEPARATE context
  from the socket; null outside the provider. `ChatPanel`'s share is its own, mounted in `Layout`.
- The REC pill in `ChatInputBar` carries Stop and the proactive checkbox.
- Download URLs come from the API modules only: `lib/api/content.ts`, `lib/api/workspaces.ts`,
  `lib/api/ralph.ts`, `lib/api/workflows.ts` (incl. the `?raw=1` URLs). Never point an
  `<img>`/`<video>`/pdf at a content URL without `raw=1`.
- A menu item that cannot be `<a href download>` calls `lib/api/base.ts#triggerDownload(url,
  suggestedName?)`.
- `FilesColumnView` ctrl/shift multi-select of FILE rows within one column (`multi-select.ts`,
  pure; directories never join). "Download selected" = staggered single downloads; selection
  cleared by any navigation.
- A file row's actions are ONE list (`file-row-actions.ts#fileRowActions`) with TWO doors
  (`FileContextMenu` right-click, `FileRowOverflow` touch "..." `fine:hidden`). Never add an item
  to one door only; `file-row-actions.test.tsx` checks both views.
- `FileTreePanel` rows keep desktop density on touch (`data-touch-dense`, `dense` -> `DENSE_HIT`,
  ruling in `ui/AGENTS.md`); `FilesColumnView` and `RalphFilesTab` rows stay 44px. The wrapper
  stops click/keydown/contextmenu propagation.
- "Open in Explorer" is ONE action, `files/useReveal.ts`; failure is an error toast.
- A destructive `FileActionDialog` focuses Cancel; harmless focuses Confirm; a prompt its field.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-files.md`. Covers:
- One file-kind table and viewer: hosts, modal extras, save rules.
- Drag payload fields and why dragover reads only `types`.
- Folder-targeted upload, selected-folder plumbing and `DropZone` nesting.
- Composer drop handler, paperclip parity, upload refusal cases.
- Retired `pdf-fallback` kind, WhatsApp upload dir, inline attachment limits.
- Screen sharing: capture release, blank-frame threshold measurements, proactive mode, workspace
  share context.
- Download URL builders, multi-select, row action doors, reveal, dialog focus.
