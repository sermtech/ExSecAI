# scripts/core -- DOX

## Purpose

- Shared foundation imported by `scripts/supervisor*` and `scripts/dashboard/server/*`: task parsing,
  file/lock primitives, the LanceDB memory index + knowledge graph, the Pi SDK adapter, agent-runtime
  adapters, trigger/retry/schedule parsing, cost tracking, voice config.
- Map (by domain):
  - memory: `memory-index.js`, `memory-graph.js`, `entity-extractor.js`, `entity-resolver.js`,
    `memory-temporal.js`, `memory-file-scanner.js`, `embed-worker-client.js`, `memory-index-worker.js`, `rrf.js`
  - agent packs: `agent-*.js`, `memory-scope.js`, `memory-scoped-write.js`, `room-store.js`, `workspace-owners.js`,
    `workspace-map.js` (workspace descriptions, links and the [Workspaces] block every agent gets)
  - tasks: `parse-task.js`, `task-scanner.js`, `task-eligibility.js`, `parse-events.js`, `ledger-projection.js`
  - schedule/trigger: `schedule-parser.js`, `rrule-adapter.js`, `retry-policy.js`, `trigger-parser.js`,
    `task-fire.js`, `trigger-sources/email.js`
  - agent runtime: `pi-sdk-adapter.js`, `model-catalog.js`, `agent-backend.js`, `agent-role.js`,
    `agent-harness.js`, `expert-profile.js`, `extension-providers.js`, `judge-runner.ts`, `agent-activity.js`
  - voice: `voice-config.js`, `voice-routing.js`, `voice-wake-set.js`, `voice-chat-number.js`, `voice-terminal-number.js`, `voice-cue-lint.js`,
    `endword.js`, `terminal-dictation.js`, `tts-engines.js`, `desk-hotkeys.js`, `desk-shortcuts.js`
  - prompt blocks: `phoenix-contract.js`, `chat-screen-contract.js`, `skill-suggest.js`, `rich-ui.js`,
    `fast-mode.js`, `ui-library.js`, `prompt-catalog.js`
  - primitives: `file-ops.js`, `safe-path.js`, `automation-paths.js`, `jsonl.js`, `csv.js`, `locks.js`, `utils.js`,
    `service-error.js`, `spawn-utils.js`, `env-loader.js`, `ensure-workspace.js`, `data-root.js`,
    `default-settings.js`, `cost-tracking.js`, `skill-agent-catalog.js`, `skill-agent-trash.js`, `places.js`, `kill-tree.js`,
    `workspace-registry.js`, `workspace-output.js`, `live-deadline.js`, and others

## Ownership

- Cross-cutting primitives only. No Express routes, no React/UI, no supervisor orchestration loop.
- A helper used by only one consumer that needs orchestration-specific state stays in that consumer.
- `judge-runner.ts` is the only TypeScript module (plus `spawn-utils.d.ts`); everything else is plain ESM `.js`.

## Local Contracts

- Leaf rule: nothing here imports from `../supervisor` or `../dashboard`; such an import is a layering bug.
- ESM only (`import`/`export`, no `require`).
- Fail fast: `parseDelayMs`, `parseTriggerConfig` throw on bad input; `agent-pack-validate.js` reports every pack error.
- `safe-path.js#resolveWithin(root, relPath)` is the ONE containment rule: realpaths both sides, refuses
  absolute paths (incl. `C:foo`) and the root itself, throws `PathEscapeError` (400). Test `test/safe-path.test.js`.
- `file-ops.js#atomicWrite` / `atomicWriteAsync` (tmp + fsync + rename) for any new on-disk state; never
  `writeFileSync` over a file another process may read, and never a hand-written tmp + rename (no fsync: a power
  loss zeroed `.chat-activity.json`, 2026-12-02). Test `test/file-ops-atomic-write-durable.test.js`.
- `data-root.js#resolveDataRoot`: `--data-root=` > `EXSECAI_DATA_DIR` > `codeRoot`; an explicit root must exist.
- `ensure-workspace.js` is a sanctioned data-path definition site; seeds on a fresh root, NEVER overwrites;
  new data dirs go in `DATA_DIRS`.
- `automation-paths.js` is the ONE answer to where `Automation: <name>` points; name is an allow-list
  (`^[A-Za-z0-9][A-Za-z0-9._-]*$`, `engine` reserved); `resolveAutomationsDir` is a third data-path site,
  guarded by `test/automation-module-loader.test.js`.
- `pi-sdk-adapter.js` is the ONLY importer of `@mariozechner/pi-coding-agent` / `pi-ai`.
- `createAgentSession` refuses a missing model; sessions with bash get a 300 s default bash timeout.
- Always end a session with `await disposeAgentSession(session)`, never bare `session.dispose()`.
- `model-catalog.js#resolveConfiguredModel` is THE one model cascade; `refreshModelCatalog` clears the SDK infra
  cache first; refresh only on explicit user action, never a timer or GET.
- `agent-harness.js` owns `AGENT_HARNESSES` (literal copy fails `test/harness-single-source.test.js`).
  The harness and model belong to each chat; agents carry neither.
- Agent packs: `agent-pack.js` is the ONE builder of agent paths (`test/agent-paths-guard.test.js`);
  `agent-pack-validate.js` the ONE set of rules; `agent-file.js` parses; `agent-role.js#loadAgentRole`
  loads `AGENTS/<slug>/agent.md` only -- missing, old flat file, or any validation error throws.
  A folder starting with `_` or a dot is not a pack (`agent-pack-validate.js#isPackFolderName`, the
  one rule; sync readers filter with `agent-pack.js#isPackFolder`). `agent-wake-sync.js` never
  touches the wake tasks of a pack that has errors (deleting them would lose its pause and Last Run).
- A generated wake task is NEVER `Pending` at rest (a sweep runs every Pending task): born idle
  (`agent-wake.js#wakeIdleContent`), resumed by `agent-wake-pause.js#resumedContent`; only its own
  trigger writes `Pending`. Recovery, abort and the generic task/project routes never re-pend a wake
  (`task-eligibility.js#recoveredStuckContent`). Last run = `agent-wake.js#lastRunOf` (runs/INDEX.md).
  Guard: `test/agent-wake-born-idle.test.js`. Rules: `docs/architecture/agent-pack.md`.
- `run-outbox.js`: the ONE path of a finished-run report (`TASKS/.run-outbox/`). The supervisor
  writes the file, the dashboard drains; a file is claimed (`.claimed`) before delivery and a
  claimed file is never delivered again: a report goes out once, or stays `.claimed` and is logged.
- Task frontmatter is flat `Key: Value` (`parse-task.js`); AGENT/SKILL files use a flat `---` block; no YAML dep.
- `schedule-parser.js#isScheduleDue` is the ONE due rule (`test/schedule-due.test.js`); unrecognized schedule
  throws; schedules validated where written (`assertSchedule`); `computeNextRun` may return a past time.
- `rrule-adapter.js`: BYHOUR/BYMINUTE are LOCAL time on floating dates; never pass real Dates to
  `rule.after`/`rule.between`; `DTSTART` in a Schedule RRULE throws.
- `task-scanner.js`: `scanTasksAsync`/`scanEnabledTasksAsync` return exactly what the sync twins return (`test/task-scanner-async.test.js`).
- `jsonl.js#findRunSessionFile` returns the run's declared session file or null, never an earlier run's.
- `parse-events.js#eventTime` is the ONE event-time rule; a chat turn is not a run in `computeAnalytics`.
- `ledger-projection.js` is the ONE reader of `MEMORY/events.jsonl` in a long-lived process;
  `cost-tracking.js#ledgerPath` is the one path definition; `chatCostTotalsFrom` is pure.
- Memory: ONE writer per data root (`MemoryIndex` `mode: 'writer'|'reader'`, `.index-writer.lock` lease);
  the dashboard's writer runs in a forked child; `MEMORY_INDEX_METHODS` is drift-tested.
- `live-deadline.js#armLiveDeadline`: the ONE hang deadline on a freezable loop; stalls are not charged, each extension <= one budget.
- `memory-index.js` has a deliberate NUL byte: grep/rg skip it silently; use `-a`/`--text` or Read.
- All FTS goes through `memory-index.js#ftsSearch`; never inline `.search()`.
- Upserts go through `dedupEntityRecords` / `dedupRelationshipRecords` before `mergeInsert`.
- Relationship deletes MUST go through `_deleteRelationshipPairs`; never loop single-pair deletes.
- `compact()` skips null tables: a caller must bind the graph tables itself; `deleteUnverified` stays false.
- Graph load: `graphSearch` THROWS while a sync runs and the tables are not loaded, never returns an empty
  graph; loaders read up to `GRAPH_LOAD_LIMIT` (1,000,000); the incremental rebuild skips a row whose vector is
  reused and whose persisted fields equal the stored row. Tests: `test/memory-index-graph-load-limits`,
  `-graph-open-on-changed-sync`, `-incremental-writes-changed-only` (`.test.js`).
- Incremental graph path MUST preserve `valid_to`/`superseded_by` from `existingRelsMap`; `graphSearch` with no
  `asOf` is guarded by `test/graphsearch-byte-identical.test.js`.
- `search()` fuses three lists (vector, FTS, curated arm); keep `CURATED_SOURCES` <= 6.
- `memory-file-scanner.js#makeWatcherIgnore` is the ONE watcher ignore (a FUNCTION; receives forward slashes).
- `memory-graph.js#approxBetweenness` is the ONE betweenness measure.
- `embed-worker-client.js`: call `terminateMemoryIndexWorker()` on server shutdown only.
- `default-settings.js` `context_profiles` is THE definition of profile injection; client fallback must not drift.
- Single-source prompt blocks: `phoenix-contract.js` (no markup: TTS reads it), `chat-screen-contract.js`
  (`CHAT_SCREEN_NOOP` never prefixes/prefixed by `LIVE_ASSIST_NOOP`), `fast-mode.js`, `rich-ui.js`, `skill-suggest.js`.
- Client mirrors are pinned by drift tests (`chat-activity-window.js`, `agent-activity.js`, `voiceDefaults.ts`).
- `ui-library.js` is the ONE component definition for `show_ui` and imports NOTHING.
- Re-exported to the client (not mirrored): `endword.js`, `terminal-dictation.js`, `voice-routing.js`,
  `voice-wake-set.js`, `voice-cue-lint.js`, `tts-engines.js` (hand-written `.d.ts`).
- `voice-routing.js#finalizeRoutedTranscript` is THE helper every delivery site calls;
  `hasDeliverableTurn` is the one delivery gate; reserved ids are checked via `isReservedTarget(id)`.
- `voice-config.js` coherence checks run on `withDefaults(next)`, never the patch.
- `terminal-dictation.js#toTerminalInput` is the ONE keystroke sanitiser; do not add `TERMINAL_CONTROL_KEYS` casually.
- `voice-cue-lint.js#wakePhraseIn` is the ONE wake-phrase matcher; phrases are a required argument.
- `desk-hotkeys.js` is the ONE desk key table; `desk-shortcuts.js` the ONE terminal-shortcut validator.
- `workspace-registry.js#resolveWorkspaceDir` is the ONE place a `Workspace:` id becomes a folder; throws.
- `prompt-catalog.js#getPromptOutputDir` is the ONE place that knows a prompt's output dir.

## Work Guidance

- Global dev standards live in the root `AGENTS.md`; do not duplicate them.
- Prefer extending an existing domain file to adding a new one.
- Bump `CHUNK_SCHEMA_VERSION` whenever chunk output changes; BACK UP `<DATA_ROOT>/.index/MEMORY.lancedb` first.
- A chunk migration starts lazily on first index access and shows no row-count progress until it ends.
- `downloads_retention_days`: raise, deploy and RESTART before moving files into `DOWNLOADS/`, never after.
- `skill-agent-trash.js` quarantines, never unlinks; `removeLink` never recursive-rms a junction.
- `acquireTaskLock`'s release function MUST be called; `acquireFileLock` is fail-fast.

## Verification

- Scoped: `npm test -- test/<file>.test.js`; full suite (refactor gate only): `npm run test:all`.
- Tests live in `test/` at repo root (full list in the detail file).
- No lint/build step.

## Child DOX Index

- `scripts/core/trigger-sources/` -- not yet indexed (one file: `email.js`, `pollStoreSeq` + `pollEmail`).

## Detail

Full contracts, history and measurements: `docs/architecture/dox/scripts-core.md`. Covers:

- rrule local-time rules and human labels
- skill/agent catalog, cache and soft-delete trash
- Phoenix confirm block; schedule grammar, due rule, active hours, `computeNextRun`
- proactive chat screen contract and its timings
- workspace seeding; model catalog refresh and per-harness model checks
- agent-activity recorder, caps, `record.ui`
- `ui-library.js`, `rich-ui.js`, `fast-mode.js`, `places.js` (never retry advice in a tool error)
- session file lookup, safe-path, automation-paths; atomic writes, task scan, cost ledger, ledger projection
- embed worker, writer lease, FTS gating, curated arm, RRF weights
- graphSearch scores, betweenness, relationship deletes, compaction history, de-indexing
- graph load and incremental writes, watcher ignore, temporal graph
- bash timeout, session disposal, locks, csv
- default-settings: context profiles, screen_vision, workflow budget, TTS idle, downloads retention
- task frontmatter, agent-role loader, endword matcher and drift bounds
- terminal-dictation, voice-routing (lead-in, aliases, chat N, bindings, actions, near-miss, system paste,
  reserved ids), voice-config sections (routing, cues, terminal, wake, desk, STT device), wake set, cue lint
- tts-engines, desk hotkeys/shortcuts, harness model lanes, expert-profile segment rules
- workspace-run tasks, chunking and migration, prompt output dir, full test list
