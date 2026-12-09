# Verification commands -- full notes

Moved verbatim from the root `AGENTS.md` on 2026-11-13 when the rail was slimmed
(owner-claudemd-v2). Every gate and test command with its traps. The root `AGENTS.md` keeps the short binding summary and
wins on conflict; the child `AGENTS.md` named in each section owns its contract.

## Verification Commands

| Check | Command | Notes |
|-------|---------|-------|
| Client build | `cd scripts/dashboard/client && npx tsc -b && npx vite build` | TypeScript + Vite. The build also writes `.br`/`.gz` beside each asset and each voice file in `ort/`, `models/` and the Silero model (`precompress-assets` in `vite.config.ts`, ~21 s), which `server/lib/static-assets.js` serves |
| Client lint | `cd scripts/dashboard/client && npx eslint .` | ESLint |
| Phone gate | `cd scripts/dashboard/client && npm run gate:phone` | REQUIRED before rebuilding `dist/` after a UI change (design system P4, 2026-10-19). WebKit at 430 and 375 against the dashboard on :3001: `mobile-layout-gate.mjs` (shell chrome, G1-G8) then `touch-target-gate.mjs --gate` (page content on 31 routes -- seven are the Voice settings panel's groups, opened from `/settings?section=voice` -- plus the chat panel, every limit at 0: under 44 / under 24 / overlaps / inputs under 16px / hover-only / overflow). It measures the BUILT bundle, so build to a throwaway `--outDir` and serve it, or run both scripts with `--origin http://127.0.0.1:5173` against `npx vite`. ~4 min. Exit 1 names the route and metric. Against a FRESH throwaway root, `--chat-tab 1` errors "only 0 open chats": it needs an open chat (2026-11-25) |
| Client dev | `cd scripts/dashboard/client && npx vite` | Dev server on port 5173 |
| Server start | `node --import tsx/esm scripts/dashboard/server/index.js` | HTTP on port 3001, HTTPS on port 3002 (if SSL certs in `ssl/`). Plain `node` still BOOTS -- the graph engine is loaded on demand -- but a workflow with `engine: "graph"` then fails at start naming the flag. `run_dashboard.bat` passes it; `tsx` is a runtime dependency so it is always present |
| Supervisor dry-run | `node --import tsx/esm scripts/supervisor.js [--task=<file>]` | Processes pending tasks. The loader is REQUIRED for a `Type: automation` task: plain `node` fails it with `Unknown file extension ".ts"` (measured 2026-09-28). The dashboard's scheduler and trigger daemon already spawn with it (`supervisor/roots.js#supervisorArgv`) |
| Automation typecheck | `npm run typecheck:automation` | `scripts/automation/` is STRICT and excluded from the root tsconfig, so the root typecheck does not cover it |
| App map regeneration | `node --import tsx/esm scripts/gen-app-map.mjs [--check]` | Writes `<DATA_ROOT>/MEMORY/APP-MAP.md` and the `APP-MAP:BEGIN/END` block in `<DATA_ROOT>/CLAUDE.md`. `--check` reports disagreement with the live root and exits 1; a differing generation TIMESTAMP is not drift. Needs `EXSECAI_DATA_DIR` or `--data-root=`. The dashboard also runs it once at every start (`server/lib/app-map-refresh.js`). `--check` is a REPORT, run by hand -- NOT the pre-commit gate, because the counts it compares move every time a chat is opened |
| App self-knowledge coverage gate | `npx tsx --test test/app-map-coverage.test.js` | Every directory `createWorkspaceContext` defines must be mapped to an `app_index` kind or listed as unmapped WITH A REASON. This is what the pre-commit hook runs: coverage drifts silently and permanently, counts drift constantly and harmlessly |
| Pre-commit hook (once per clone) | `git config core.hooksPath githooks` | `githooks/pre-commit` runs the coverage gate ONLY when a file on the self-knowledge surface is staged (about 2s); other commits pay nothing. `.gitattributes` pins `githooks/**` to LF -- `core.autocrlf` is true here and a CRLF shebang fails as `bad interpreter: /bin/sh^M`, silently disabling the gate. Bypass with `git commit --no-verify` |
| Sync-IO ratchet (also a pre-commit gate) | `npx tsx --test test/no-new-sync-io.test.js` | Counts synchronous fs / child_process calls (`readFileSync`, `existsSync`, `execSync`, ... as a call, comments and strings stripped) per file under `scripts/dashboard/server` and `scripts/core` against `test/fixtures/sync-io-baseline.json`. FAILS when a count rises (use `fs/promises` on any request path; sync is for boot, the crash path `crash-log.js#logFatal` and CLI-only code) AND when it falls without the baseline being lowered. `node scripts/update-sync-io-baseline.js` rewrites the baseline; a legitimate increase must be justified in the commit message. Counting rules: `scripts/sync-io-scan.js`. Runs in the pre-commit hook when a staged file is under those trees |
| Layer ratchet (also a pre-commit gate) | `npx tsx --test test/layer-boundaries.test.js` | The layer rule as code (`scripts/layer-scan.js`): core imports nothing above it, automation is self-contained, the supervisor sits on core + automation, server lib on those, routes on server lib within their own domain, the client reaches core only through a module with a `.d.ts` beside it. Edges that break it today (26 on 2026-10-30, 17 of them the supervisor importing dashboard server lib) are listed in `test/fixtures/layer-baseline.json`; a NEW edge fails, and a listed one that is gone fails until `node scripts/layer-scan.js --write-baseline` lowers it. `node scripts/layer-scan.js` lists them (`+` = not in the baseline). About 2s |
| Automation tests | `npm run test:automation` | 660 tests (measured 2026-09-29), a few seconds |
| Memory index compaction | `node --import tsx/esm scripts/compact-memory-index.js --data-root=<dir> [--retain-days=N] [--dry-run]` | MAINTENANCE, not a gate. STOP THE DASHBOARD FIRST -- it now REFUSES while a live writer lease (`MEMORY/.index-writer.lock`) exists, naming the holder. Merges LanceDB fragments and prunes superseded versions; refuses to report success if any table's ROW COUNT changed. Fragment count -- not row count -- is what costs: measured at 12,000 constant rows, 1 fragment vs 1,600 is 8.4ms vs 125.4ms to search and 337ms vs 95,091ms to write. Run `--dry-run` first to see the file count and size |
| Graph engine (the only engine) | `npx tsx --test test/workflow-graph-runner.test.js` | 23 tests. The equivalence gate that authorised deleting the legacy orchestrator was retired with it on 2026-09-11 -- with one engine there is nothing to compare against, so what the twins bought is preserved as FROZEN expectations in this file (the lecture branch order and the full phase status shape, captured from `runWorkflow` before deletion) |
| Graph runner and its crash recovery | `npx tsx --test test/workflow-graph-runner.test.js` | 20 tests, ~7s. Covers the drop-in adapter, the `entry.commands` control plane, and BOOT RECONCILE -- which spawns a real child, kills it with SIGKILL mid-branch, and resumes from the zombie |

**Server/supervisor tests** (`scripts/run-tests.js`; 602 files on 2026-11-08):

| Scope | Command | Time |
|-------|---------|------|
| Named files (the default) | `npm test -- test/task-service.test.js` | seconds |
| What you changed since HEAD | `npm run test:changed` (`-- --list` prints the selection) | seconds to a minute |
| Full suite -- real gates only | `npm run test:all` | see MEMORY.md (minutes) |

Run every suite with `EXSECAI_DATA_DIR=<temp dir>`: `test/smoke.test.js` boots the real server with the
inherited env, and `logError` writes `CONFIG/dashboard-error.log` of the resolved root -- both hit the LIVE
root on 2026-11-25. `test/browser-*.test.js` drive `playwright-cli` (global npm install) through `test/helpers/playwright-cli-harness.js`.

Bare `npm test` prints usage and exits 2: the full suite runs one file at a
time and includes the slow `test/browser-*.test.js` end-to-end runs.
`test:changed` picks the changed test files plus every test whose source
imports a changed file by basename; it names code no test imports and client
files (their own suite) on stderr. `test:all` is `test/*.test.js` plus
`scripts/automation/test/*.test.ts` (added 2026-09-09 so the engine's tests
cannot rot unrun).

Trap: the five tests living beside their sources under
`scripts/dashboard/server/**` are outside `test:all`'s glob; run those by path.

A third, specific to the workflow orchestrator: **`pollMs` passed to
`runWorkflow` is INERT.** `workflow-orchestrator.js#runWorkflow:715` passes seven arguments
and no options object, so `runWorkflow(dir, service, { pollMs: 1 })` silently
keeps the production 5-second branch poll -- a test asking for a fast poll gets a
slow green run that reads as if it had asked. The same omission is why
`opts.evaluateGate` is reachable only by calling `executePhase` directly. Use
`opts.executePhase` to wrap the real `executePhase` with an options object.

(This section previously read "No root-level test suite exists. Root `npm test`
is a stub." That was false and had been for a long time; it is the kind of
stale prose this file warns about elsewhere.)

## Linux

- Tests that type into a terminal use `test/fixtures/shell-commands.js` (the one place that knows
  PowerShell vs bash syntax); a test for a Windows-only feature skips off Windows with a reason.
- Known flaky on Linux under load: `terminal-projects` "idle at the first prompt" (passed on rerun).
