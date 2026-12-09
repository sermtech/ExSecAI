# scripts/dashboard/server/routes/ -- DOX

## Purpose

- Express REST routers + WebSocket handlers for the dashboard server, in 7 domain subdirs.
- Each file exports a factory (`export default function xRouter(...)`) taking its deps and returning an `express.Router()`.

## Ownership

- HTTP/WS surface only: path/param parsing, validation, status mapping, SSE wire format, dep wiring. Business logic lives in `../lib/*-service.js` / `../lib/*-store.js`, imported, not reimplemented.
- `agent/` -- agents CRUD + Expert Page (`agents.js`), skills (`skills.js`), skill registry (`registry.js`).
- `content/` -- files, memory, logs, events, templates, prompts, verses, favorites, voice (`voice.js`), youtube, `/dl` portal (`downloads.js`), captures.
- `orchestration/` -- ralph loops, workflows, councils, automations, icm, rooms (`/api/rooms`).
- `realtime/` -- chat (`chat.js`, `chat-tts-handlers.js`, `chat-history-handlers.js`), live-assist, terminal, channels, telegram-asks, tts, triggers, workspace-agent, workspace-threads.
- `system/` -- settings, scheduler, heartbeat, location, models, notifications, projects, workspaces, commands, calendars, home, hooks, ai-expand, harnesses, reveal, phoenix-diag, capabilities.
- `task/` -- tasks, chains. `workspace/` -- schedule, threads, lessons, drawings (mounted `/api/workspaces/:id/...`), plus top-level `chat-projects.js`, `fleet.js`, `chat-search.js`.

## Local Contracts

- Every route file's default export is a factory `(deps...) => Router()`, never a bare `Router()`; deps are injected by `../../index.js`.
- Wrap handlers in `withErrorHandler(action, fn)` (`../../lib/route-helpers.js`); use `handleServiceError(res, err)` for a `ServiceError` subclass.
- Workspace sub-resource routers use `Router({ mergeParams: true })` under `/api/workspaces/:id/<domain>`; top-level routers mount flat under `/api/<domain>`.
- Return the exact status, never default to 500: 400 bad input, 404 missing, 409 state conflict, 422 invalid domain object, 501 capability not wired, 503 with a `code` when a dependency is busy or gone.
- A service error's own status passes through (`registry.js#clawhubRoute`).
- AN UNLISTED SETTINGS KEY PERSISTS UNCHECKED: `validateSettings` walks `FIELD_VALIDATORS`; adding a settings key means adding its validator in the same change.
- `vision_config` settings keys delegate to `validateVisionConfig`; PASS THE FIELD NAME.
- SSE: run all validation and 4xx/501 checks before `res.flushHeaders()`; track `closed` via `res.on('close')`, not `req.on('close')`; `res.end()` in `finally`. Snapshot SSE uses `setupSnapshotSSE`; never hand-roll a file-watch SSE loop.
- EVERY SNAPSHOT STREAM IS DEFINED ONCE, AS A DESCRIPTOR (`{ name, compute, watch, emitters, debounceMs }`), registered on the injected `{ hub }` and served by its own `/stream` via `descriptorOptions(d, param)`. New push rides `GET /api/stream?topics=`. The per-topic `/stream` routes stay.
- No descriptor watches `TASKS/`: `tasks` and `schedule` recompute on the task catalog's `events`; `tasksRouter` REQUIRES `{ taskChanges }`, `projectsRouter` REQUIRES the task catalog.
- THE LEDGER ROUTES READ THE SHARED PROJECTION, NEVER THE FILE: `content/events.js` and `workspace/chat-projects.js` take the one `createLedgerProjection` and refuse to be built without it.
- List routes do not block: councils `listAsync`, ralph `listLoopsAsync`, `/activities` async walk.
- Path-traversal guards are mandatory: use a pre-rooted `FileService` or `core/safe-path.js#resolveWithin`, never a hand-rolled `startsWith`.
- A CLIENT-SUPPLIED UPLOAD FILENAME IS NEVER SAFE TO JOIN: route a `FileService` at the root and call `writeUpload`.
- Multipart middleware comes from `../../lib/upload-middleware.js`, directory zips from `../../lib/zip-download.js#sendDirectoryZip`; do not re-inline `multer` or `archiver`. `uploadStagingDir(downloadsDir)` is the ONE derivation of the staging dir.
- Every file-content route speaks ONE contract (`lib/file-content-route.js`): JSON per kind, `?raw=1` bytes with Range, `?lines=N`. A client that wants bytes MUST send `raw=1`.
- Every content WRITE goes through `file-service.js#writeTextFileAt` (415 non-text, `expectedModified` -> 409 with `current`).
- Downloads use `sendDownload` / `sendFileServiceDownload` only.
- `youtube.js` passes one `downloadsDir` to both the executor and the listing; keep the hand-off.
- `sweepDownloads` deletes only GENERATED media (`GENERATED_RE`, the `yti` naming shape) and is FLAT; widening either silently deletes user data.
- `/dl` route order is a contract: flat `GET`/`DELETE /dl/:name` are declared LAST; the tree is `/dl/f/<path>`. `/dl/preview` serves INERT types only (no `.html`, `.htm`, `.svg`), 415 the rest. `GET /dl/list.json` returns a directory node through `hideSidecars`.
- `content/memory.js`: memory-index routes go through `memoryRoute` (503 `memory_busy` / `memory_unavailable`). Read gate (`isReadable`) and write gate (`getAllowedFiles`) are two functions on purpose: DO NOT UNIFY THEM. `GET /knowledge/:domain` stays before `/:file(*)` and returns metadata only.
- `content/voice.js`: `POST /system-paste` mode comes from `routing.systemPaste` read per request, never the body (absent = `'off'` = 409); text is sanitised server-side with `toTerminalInput`; Ctrl+V is skipped when the dashboard has focus. `GET /cues/:file` and `/wake-heads/:file` match a strict pattern, never a raw join.
- `content/captures.js` is thin: rules live in `lib/capture-store.js` / `lib/capture-sweeper.js`; the `code` travels in every refusal body; limits read per request; `organizerAgent` REQUIRED; audio via `resolveSegmentPath`.
- `prompts.js` PUT PATCHES: only fields the request carries change.
- `agentsRouter` REQUIRES `memoryDir`, `projectRoot`, `wsManager` and throws without them. A bad expert profile answers 200 with `profile: null, profileError`. ONE `## Section` regex (`sectionRe` / `setSection`); do not re-inline.
- `agents.js` / `skills.js`: one catalog cache each; every write calls `cache.invalidate()`. `DELETE /:name` QUARANTINES.
- `agents.js` wake routes: pause/play/pause-all/play-all, run-now (one-off Queued task, serialized
  per agent) and wake-state; the generic task and project routes answer 409 for an `Agent Wake:` task.
- `agents.js` also: `GET /:name/memory`; `POST /:name/skills/:skill/approve|reject` (a valid proposal only; reject removes just that skill's folder).
- `orchestration/rooms.js` (`/api/rooms`): list/open, `trash` + restore, `PATCH|DELETE /:slug`, `/:slug/messages|deliberate|close|stream`; rules in `lib/room-service.js`.
- `chat-projects.js`: `POST /:projectId/chats/:chatId/move` moves a workspace chat only (General and agent chats answer 400); `POST /:projectId/read` marks the project read.
- `orchestration/automations.js`: takes BOTH roots; imports `resolveAutomationForms` from `core/automation-paths.js`, NEVER `supervisor/automation-module.js`; `GET /` MUST `await svc.list()`. `PUT /:name/graph` enforces on the server: `editable: false` (module) refused, `uses` may not change, `expectedMtimeMs` REQUIRED, written via `atomicWrite`.
- `workflows.js` `GET /:id/graph`: `compileWorkflow`, `editable: false`, `uses: null`, never `[]`.
- `triggersHookRouter` MUST mount before Basic Auth (`dashboardAuth` in `index.js`, defined once in `lib/dashboard-auth.js` and used for HTTP and WebSocket upgrades).
- `realtime/channels.js` takes WhatsApp through a LAZY `getWhatsApp`; `POST /whatsapp/send` (and delete/edit/react/delete-for-me) is the ONLY door to the socket, every guard in `lib/whatsapp-send-guard.js`, guard built ONCE per router.
- `realtime/chat.js`: frames behind a `new_session` wait for it (`ORDERED_FRAME_TYPES`).
- `realtime/telegram-asks.js` reaches its service through a LAZY `getTelegramAsks`; there is NO answering route on purpose.
- `realtime/chat.js`: the WS `message` handler has no enclosing try/catch, so nothing in it may re-throw.
- A `prompt` MUST NAME ITS CHAT (`chatId`) and runs in that chat; the socket's view is never consulted. Missing -> `chat_required`, unknown -> `chat_missing`, both before anything is persisted.
- Each main-chat socket shows one chat; stream events go only to sockets on that chat (`sendToChat`). `sendChatStateTo` is the one definition of "give a socket its chat". `chat_history` is sent BEFORE `chat_status` on a move.
- `set_backend` is THE ONE HARNESS RULE (`moveToHarness`): empty chat converts in place, used chat continues in a new chat; it NEVER writes `chat_backend`. An unknown harness is refused.
- A prompt for a busy chat is held (`MainChatPool#submit`); held prompts are listed in `chat_history.queued`.
- `POST /api/chat/control` is validated by `lib/chat-control.js#planChatControl` and runs only once the chat stops answering, never mid-turn.
- The user message is persisted under the client's `messageId` when it matches `msg-[A-Za-z0-9_-]{1,64}`.
- Screen reads: `readChatScreen` -> `planAndReadScreen`; forward only `screen.images`.
- `abort` is always answered (`turn_stopped`) on both chat sockets.
- `/ws/chat` answers `ping` with `pong` before any routing.
- `realtime/workspace-agent.js` is ONE CHAT PER SOCKET (`?ws=<id>&chat=<chatId>`); nothing consults `manager.defaultChatId`. `agent_history` carries `turnActive` and `streamText`, read unguarded; every mutating case answers with a fresh `agent_history`.
- `realtime/terminal.js`: terminals are created over REST ONLY; the WS only ATTACHES BY ID. `resolveProject(key)` is the ONE cwd resolver; the client never sends an absolute path.
  Voice: `PUT /voice-target { name, project? }` resolves a spoken NUMBER by position in `project` (404 `out_of_range` with `count` and the line to speak), otherwise by name; every 200 carries `project`. `PUT /last-viewed { sessionId|null }` (404 for a non-live id); `lastViewedSessionId` rides `GET /sessions` and `sessions-updated` beside `voiceTargetSessionId`. `POST /input` and `GET /voice-read` take an explicit `sessionId` before the voice target.
- `chat-tts-handlers.js`: a push or end not naming the OPEN stream is DROPPED.
- `capabilities.js` only maps `CapabilityError`; rules live in `lib/capabilities/`.

## Work Guidance

Global conventions (fail-fast, no fallback code, TDD/BDD, Windows path handling, ast-grep usage) live in the root `AGENTS.md` -- follow those; this file only states route-layer-specific contracts.

- `channels.js` / `telegram-asks.js` mount before their channel/bot exists: keep the lazy accessors.
- Route order: `/knowledge/:domain` before `/:file(*)`; captures `/devices`, `/digest(s)` before `/:id`; `/dl/:name` last.
- `agent_history`: a field on only one path (subscribe vs mutating) blanks the indicator; pin both.

## Verification

A route test that SPAWNS the real `index.js` must pin `env.EXSECAI_DATA_DIR` to a temp root it seeds itself.

```
node --import tsx/esm --test test/*.test.js
```

Route-focused tests: `test/model-catalog-refresh.test.js`, `test/stream-hub.test.js`, `test/snapshot-sse.test.js`, `test/automation-service.test.js`, `test/workspace-threads-routes.test.js`, `test/workspace-lessons-routes.test.js`, `test/files-download-route.test.js`, `test/downloads-route.test.js`, `test/chat-socket-parallel.test.js`, `test/workspace-agent-ws.test.js`, `test/chat-control-route.test.js`, `test/terminal-projects.test.js`, `test/whatsapp-send-route.test.js`, plus the co-located `scripts/dashboard/server/routes/system/commands.test.js` and `realtime/chat-tts-handlers.test.js` (run directly with `node --import tsx/esm --test <path>`). Per-route tests are named in the detail file.

## Child DOX Index

Not yet indexed (no AGENTS.md present) -- candidates:
- `agent/`
- `content/`
- `orchestration/`
- `realtime/`
- `system/`
- `task/`
- `workspace/`

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-server-routes.md`. Open it for:
- Per-router endpoints, status codes, request shapes.
- Voice: cues, wake heads, system-paste, desk dictation/delivery/shortcuts.
- Chat socket: harness moves, chat_control, set_agent, prompt queue, rewind, interjections, TTS.
- Workspace agent socket, terminals, fleet, chat-projects, chat-search.
- Automations write refusals; ICM exit codes.
- Uploads, `/dl` sweep/preview; captures devices and late drain.
- WhatsApp, Telegram asks, memory gates, settings validators.
- Reasons, history and the test pinning each rule.
