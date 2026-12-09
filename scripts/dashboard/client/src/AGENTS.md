# src/ -- Dashboard Client App

## Purpose

- React 19 + Vite 7 + TypeScript + Tailwind 4 SPA served by `scripts/dashboard/server`, over REST + WebSocket + SSE at `/api` (`lib/api/base.ts`).
- Entry: `main.tsx` -> `App.tsx`: QueryClientProvider > ToastProvider > StreamHubProvider > ChatTriggerProvider > ConfirmProvider > RouterProvider.
- THE ROUTER IS A DATA ROUTER (`createBrowserRouter`, one splat route): `useBlocker` (Settings leave guard) throws under `BrowserRouter`; never go back.
- Pages are lazy-loaded via `page()` (ErrorBoundary + Suspense). TanStack Query everywhere; no ad hoc `useEffect` + `fetch`.
- Themes: CSS custom properties on `<html data-theme>`, defined ONLY in `index.css`, switched via `lib/themes.ts` / `hooks/useTheme.ts`. A theme = one `index.css` block matching both `[data-theme]` and `[data-theme-preview]` + one registry entry; `lib/themes.css.test.ts` fails if either half is missing.

## Ownership

- Owns all client UI: `pages/`, `components/` (top-level + feature subdirs), `hooks/`, `lib/` (api clients, types, pure utils), `contexts/`, `workers/` (graph layout, wake-word inference), `assets/`.
- Owns no server code. A new endpoint or WS channel lives in `scripts/dashboard/server/`; add the typed client call in `lib/api/` after it exists.
- `pages/spike/` and `components/spike/` are NOT shipped: URL-only, localStorage-only, no API. Delete them plus their lazy imports and routes in `App.tsx` once a substrate is picked.

## Local Contracts

- Function components only. Server state = react-query via `hooks/use<Domain>.ts` over `lib/api/*.ts`.
- API modules build on `lib/api/base.ts` (`fetchJSON`, `BASE`, `JSON_HEADERS`, `idUrl`, `resourceUrl` for names with `/`); never hand-build URL strings.
- Types live in `lib/types/*.ts`, imported via the barrel `lib/types.ts`. A type describes the DATA ON DISK; delete a field only when the records are gone.
- ONE EventSource for the app (`lib/stream-hub-client.ts` + `contexts/StreamHubProvider.tsx`): subscribers register a TOPIC (`lib/stream-topics.ts`, mirroring the server registry). `useSSESnapshot(topic)` / `useSSEBackedQuery({topic})` take a topic, not a url. `useStreamHubClient` throws outside the provider. The only other EventSource is `hooks/useLastLogLine.ts`.
- A hidden tab pauses the stream, EXCEPT while holding a live microphone (`lib/micLiveness.ts`).
- A bundle asking for a new topic against an older server gets a 400 for the whole stream: restart the server first.
- SSE: GET tails use `EventSource`; POST streams use `fetch` + `hooks/sseParse.ts#parseSseEvents`. Never `EventSource` on a POST.
- Pure stream reducers stay framework-free (`lib/council-stream.ts`). `components/council/council-cascade.ts` mirrors server `council-sessions.js` resolution; never send `''` as a model, send `null` for inherit.
- Theming: use CSS variable tokens (`var(--bg-primary)`, `--status-*`, `--border-*`); no raw hex/rgb. Radius: `rounded-md` controls, `rounded-lg` cards/panels/modals, `rounded-full` pills/dots.
- `react-hooks/set-state-in-effect` is a real lint error: restructure, or scope a disable/enable pair around the one effect; never blanket-disable a file.
- Route registration: a `lazy(() => import(...))` const plus a `<Route ... element={page(XxxPage)} />` in `App.tsx`. Hooks are `hooks/useXxx.ts`; tests are colocated `*.test.ts(x)`.
- A third-party `<iframe>` needs `credentialless` (COEP `require-corp`). X/Twitter can never be embedded.
- Keep heavy libraries off the entry chunk: `pdfjs-dist` is imported inside `hooks/useAttachments.ts#extractPdfText`, `TerminalView` (xterm) is `lazy` in `components/terminals/ProjectTerminals.tsx`, and `@ricky0123/vad-web` only by deep path (its root pulls a second `onnxruntime-web`; `lib/ortRuntime.ts` owns ORT).
- `lib/heartbeat-display.ts#heartbeatNextLabel` is the ONE wording of the heartbeat's next run; never print `minutesUntilNext` raw.
- Flow canvas (`pages/AutomationsPage.tsx`, `components/flow/`): ONE renderer over automation and workflow `FlowDocument`s; the URL is the selection.
- Flow: node ids never renamed, kind never changed, config key sets and `uses` not editable (typed nodes may add/remove OPTIONAL settings).
- Flow: ONE `GraphDraft` (`lib/draft-config.ts`) and ONE toolbar Save; drafts save against the mtime of their FIRST edit (`expectedMtimeMs`).
- Flow: canvas, inspector and node view get the SAME graph, `draft?.graph ?? doc.graph`; the inspector reads the live node from it by id, never `selected.data`.
- Flow: `uses` is sent VERBATIM by reference; `uses: null` is not `uses: []`. `editable`, tier prose and `effectiveUses` are server-decided; never re-derive client-side.
- Flow: run overlay (`lib/run-overlay.ts`), pins, reference lines never enter `graphToFlow` or a save.
- Flow: positions go to `layout.json` via `PUT /:name/layout`, never `graph.json`; direction rule is `flow-graph.ts#layoutDirection`.
- Flow: memoize on `doc.graph`, `doc.bodyIds`, `doc.statuses`, never on `doc`. `FlowCanvas#onSelectionChange` must keep a stable identity.
- Flow: fit floors only in `lib/canvas-zoom.ts`; tile size only in `flow-graph.ts#NODE_TILE`; statuses only in `flow/status-word.ts`.
- Flow: `lib/types/flow.ts` mirrors `scripts/automation/src/graph/schema.ts` (drift guard `lib/flow-graph.test.ts`). Body ids come from the server outline.
- `WorkflowEditor` (retiring onto `components/flow/`): a new node kind extends its `*NodeData` type and `workflow-editor-utils.test.ts` together; a workflow setting is named in all three allowlists; never send `engine`.
- `lib/nav-groups.ts`: `/automations` is the one sidebar door; `allPages` keeps `/workflows`. Every page but `/` and `/settings` is hideable.
- `lib/sidebar-layout.ts` is the ONE sidebar model; layout is server-side (`sidebar_layout`); `hidden_pages` is the ONE hide list.
- Home reads ONE snapshot (`hooks/useHome.ts`); nothing on the client polls Google. A row with a write in flight takes no second write.
- "Needs you" and "running" have ONE definition, `components/home/home-model.ts`; never recount them.
- ONE workspace explorer per project page (`WorkspaceExplorer.tsx`); surfaces use `useWorkspaceExplorer()`.
- One patch parse, `components/workspace/diff-line-numbers.ts`. Inline comments send the FILE line with `side`, never the patch index.
- An untracked file shows "new", never "+0" (`DiffFileStat.tsx`).
- A portaled layer inside `Popover` must carry `POPOVER_PORTAL_ATTR` (`data-popover-portal`).
- A `DropdownMenu` trigger shrinks only if it is `min-w-0`. `ModelPicker` placement: `components/modelPickerPlacement.ts`.
- `ExcalidrawCanvas.tsx` is the ONE `@excalidraw/excalidraw` import point. Keep the `drawing` BlockKind in sync in `lib/types/lesson.ts` and `components/workspace/lesson/logic.ts`.
- Favorites rules: `lib/favorites-model.ts`; a page favorite navigates only if `isInAppRoute` passes. A prompt with `{{variables}}` is never auto-sent unfilled.
- ONE prompt launch path, `hooks/useRunPrompt.ts`; target rule `lib/prompt-run-target.ts#planPromptRun`.
- Workflow context paths are relative; never join them.
- Deletes go through `useConfirm()`, never a bare delete on click.
- Expert page: the route param is an id, the filter is the server-resolved `agent.name`.
- The task editor is a draft over the server copy (`useExternalDraft`); one Save.
- Schedule times are local wall-clock; `lib/schedule-utils.ts` mirrors core parsers with DRIFT blocks in `schedule-utils.test.ts`.
- Memory Files editor never saves a copy it did not load.
- `WhatsAppPairingPanel.tsx` renders server wording verbatim.
- Voice assets service worker (`public/sw.js`): replacing a cached file needs a cache-name bump.
- Settings: ONE index `components/settings/settingsIndex.ts`; deep links `/settings?section=<id>` are a contract; each block saves only its slice.
- Voice settings: a new setting = `setting('<id>', ...)` + an entry in `components/voice/voiceSettingsIndex.ts`.
- `/flows` (ICM): `lib/icm-graph.ts#toIcmCanvas` is the one adapter; do not grow `AutomationsPage.tsx` for ICM.
- `components/WorkspaceAccessSelect.tsx` is the one project picker; `composeTaskFile` writes `Workspace:` and `Access:` only as a pair.

## Work Guidance

- TAILWIND 4 SKIPS GITIGNORED PATHS: anchor every client-root ignore rule (`/logs`).
- jsdom has no layout: drags, clipping, placement and identity re-lays need a real browser.
- A vitest `beforeEach(() => fn.mockReset())` returns the mock (a cleanup hook); use braces.
- Tests rendering `AutomationsPage` must call `installMatchMedia()`.

## Verification

Run from `scripts/dashboard/client/`:
- `npx tsc -b`, `npx vite build`, `npx eslint .`
- `npx vitest run src/lib/style-contract.test.ts`, `npx vitest run src/lib/motion.test.ts`
- `npx vitest run src/lib/flow-graph.test.ts src/lib/flow-run.test.ts src/components/flow/ src/hooks/useAutomations.test.tsx`
- `npx vitest run src/lib/canvas-zoom.test.ts`, `npx vitest run src/lib/nav-groups.test.ts`
- `npx vitest run src/components/workflow/WorkflowDeleteButton.test.tsx`
- `npx vitest run src/components/ralph src/pages/WorkflowsPage.detail.test.tsx`
- `npx vitest run` -- all colocated unit tests (no `test` script; not `npm test`).
- `npm run gate:phone` -- REQUIRED before rebuilding `dist/` after a UI change.
- ESLint baseline: 33 errors / 9 warnings, pre-existing; compare against that.
- Browser gates in `test/manual/` (from the REPO root, throwaway data root, most read the BUILT bundle): `apple-design-verify.mjs`, `apple-gesture-verify.mjs`, `ui-layout-gate.mjs`, `connection-budget-gate.mjs`, `mobile-layout-gate.mjs`, `touch-target-gate.mjs`, `model-picker-mobile.mjs`, voice and capture smokes. Flags and baselines: detail file.

## Child DOX Index

- `components/ambient/AGENTS.md` -- ambient (hands-free) mode
- `components/captures/AGENTS.md` -- long-form recording
- `components/chat/AGENTS.md` -- chat surfaces, composer, chat panel panes
- `components/flow/AGENTS.md` -- the one graph canvas: Automations, Workflows, `/flows`
- `components/files/AGENTS.md` -- drag-and-drop, upload, attachments, screen share, downloads
- `components/generative-ui/AGENTS.md` -- `show_ui` blocks (OpenUI)
- `components/ide/AGENTS.md` -- IDE page and Monaco editor
- `components/terminals/AGENTS.md` -- the one project-terminals component
- `components/markdown/AGENTS.md` -- markdown rendering and editing
- `components/ui/AGENTS.md` -- design system, motion, layout primitives
- `hooks/AGENTS.md` -- voice, wake word, TTS, device capture

Not yet indexed: `pages/`, unindexed `components/` subdirs, `lib/`, `contexts/`, `workers/` (see detail file).

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src.md` (BINDING). Covers:
- Flow canvas: drafts, undo, typed nodes, node creator, Tidy, node view, run overlay, touch; WorkflowEditor
- Sidebar layout, shell, phone tab bar, Home Today, the Bench
- StreamHub topics and their rules
- Workspace explorer, thread review, Changes panel, Popover/DropdownMenu/ModelPicker
- Councils, Ralph, agent dock, Draw, favorites, prompts, Expert, Skills, tasks, schedule, memory
- Settings and Voice settings, `/flows` ICM editing, project picker, YouTube, WhatsApp pairing
- Manual browser gates (flags, baselines, traps); unit-test catalogue; contexts and workers
