# Automation1

Clean-slate local-first TypeScript automation engine. Windows-local, SQLite
durable steps, code-first definitions. No ExSecAI dependencies.

## Commands

```text
npm ci                     install pinned dependencies
npm run typecheck          tsc --noEmit over src/test/scripts
npm run test:fast          unit + scenario suite (no crash test), ~5s
npm run test:slow          forced-crash recovery test (test/slow/), ~30s+
npm test                   both suites
npm run run-workflow -- [--data-root=<dir>] [--fail-item=<id>] [--items=<n>] [--trigger=<id>]
                           execute the real Board-action workflow into the store
npm run export-live-runs -- [--data-root=<dir>] [--limit=<n>]
                           project real runs into the web workspace
npm run inspect-run -- <sqlite-path> <run-id>   print v:1 run export JSON
npm run audit              npm audit --omit=dev
```

## Run a real workflow and view it in the web UI

```text
npm run run-workflow            # executes board-action-research into .data/workflow.sqlite
npm run export-live-runs        # projects real runs -> web/src/live-runs.generated.ts
npm run web:build               # rebuild the bundle so the Runs tab sees them
```

The Runs tab is fixture-backed by design (web/src is network-free and
node-free; the preview serves no API). The export CLI is the sanctioned
bridge: it reads the real persisted run rows, projects them through the
drift-tested definition into schema-validated RunDetail records, and writes
`web/src/live-runs.generated.ts`. When the module lists runs the Runs tab
renders them (with the real recorded retry reasons and timings); when it
lists none it falls back to the canned fixture run.

## Inspect a persisted run

```text
npm run inspect-run -- E:\path\to\db.sqlite <run-id>
```

Output is the versioned run export (v:1): id, status, attempts, and each
durable step's name, status, and kind. No worker is started; the script reads
the SQLite file directly.

## Layout

```text
src/runtime/automation-definition.ts   facade v1 (the only import automations use)
src/runtime/openworkflow-runtime.ts    SQLite adapter (only vendor import)
src/capabilities/captured.ts           captured writes, trigger-derived idempotency
src/workflows/board-pipeline.ts        Board-action scenario (CONTRACTS section 5)
test/                                  fast suites (unit, scenario, boundaries)
test/slow/                             forced-crash recovery (Phase 3)
scripts/inspect-run.ts                 run-export CLI
scripts/run-board-workflow.ts          execute the real workflow CLI
scripts/export-live-runs.ts            real-run -> web workspace exporter
scripts/live-run-projector.ts          pure DB-row -> RunDetail projection
web/src/live-runs.generated.ts         generated real-run data (Runs tab)
web/                                   read-only inspector (Phase 4+)
.references/                           environment, license, sources, results
.data/                                 generated SQLite (ignored)
```

## Contracts

- TypeScript is canonical; graphs are derived views.
- Completed durable steps memoize on replay; an in-flight step may re-run
  (at-least-once). Outward writes require a trigger-derived idempotency key
  `automationId:triggerKind:triggerIdentity:stepId`; `triggerKind` is a
  literal key segment so two triggers differing only by kind never collide.
  runId-based keys are rejected.
- Drafts inert; preview captures; enablement needs approval.

See `PLAN.md` for the phase-by-phase build order and `DECISIONS.md` for the
decision log.

See `PLAN.md`, `CONTRACTS.md`, `DECISIONS.md`, and `AGENTS.md` for the
binding contract chain.
