# Architecture Overview

Local-first TypeScript automation engine, Windows-local with SQLite durable
steps. Code-first definitions; graphs are derived views; writes are captured
with trigger-derived idempotency. No ExSecAI imports, ever.

## Container diagram

```text
TypeScript automation module (meta literal + run function)
  normal if/else, loops, Promise.all, explicit durable steps
             |
AutomationContext facade (step, forEach, parallel, sleep, deriveKey)
             |
Runtime adapter (OpenWorkflow 0.9.2 SQLite first)  <-- only vendor import
             |
SQLite file, one worker, run inspector (scripts/inspect-run.ts)
```

## Runtime views

- **Engine** (`src/`): facade (`automation-definition.ts`, the only import
  automations use), adapter (`openworkflow-runtime.ts`, the only vendor
  import), captured capabilities (`capabilities/captured.ts`, SQLite-backed
  deterministic fakes), capability descriptors (`capabilities/capability-set.ts`,
  one definition site for plan wording / write badge / preview disposition),
  and workflows (`workflows/board-pipeline.ts`, the Board-action scenario).
- **CLI** (`scripts/inspect-run.ts`): prints the versioned run export (v:1:
  id, status, attempts, ordered steps with kinds) by reading the SQLite file
  directly; no worker is started.
- **Web workspace** (`web/src/`, fixture-backed, read-only + one constrained
  draft edit): zod contracts validate fixtures at runtime (`contracts.ts`);
  Dagre computes graph layout at render time (`graph.ts`, derived, never
  stored); source spans are computed by marker search (`spans.ts`); the
  escape-aware token scanner (`ast-draft.ts`) is the sole browser definition
  site for the supported concurrency literal edit and is pinned to the
  node-side oracle parser by `test/ast-crosscheck.test.ts`.

## Engine wiring (one definition site per rule)

| Rule | Definition site |
|---|---|
| Idempotency key shape | `deriveKey` in `automation-definition.ts` (`automationId:triggerKind:triggerIdentity:stepId`) |
| Capability wording / badge / preview | `CAPABILITY_SET` in `capability-set.ts` |
| z/od schema shapes | `web/src/contracts.ts` (types are inferred, never hand-mirrored) |
| Source spans | marker search in `web/src/spans.ts` (never hand-numbered) |
| Data root | `resolveDataRoot` in `src/runtime/data-root.ts` (flag > env > default; explicit roots must exist) |

## Invariants enforced by tests

- Definitions never import the vendor; the adapter is the only vendor import.
- Engine sources declare fs read+write only; no env (except the sanctioned
  data-root var), no network handles, no child processes or workers.
- Browser sources have no network, no mutation callbacks, and no node-only
  modules; they never import the estree oracle.
- Three drift tests: declared capabilities == actual capability set;
  fixtures parse through their own schemas byte-for-byte; every node's claimed
  source line contains its marker.
- The AST scanner agrees with the node-side oracle on value and byte range
  before and after an edit; refusals carry reasons.

## Safety model

- Drafts are inert; preview captures; enablement requires approval; enabled
  revisions are immutable in the web slice.
- Outward writes require a trigger-derived key with triggerKind as a literal
  segment; runId-based keys are refused at the store boundary.
- Completed durable steps memoize on replay; in-flight steps may re-run
  (at-least-once), proven 5x with per-step counters under forced termination.

## Source layout

```text
src/runtime/automation-definition.ts   facade v1 (the only import automations use)
src/runtime/openworkflow-runtime.ts    SQLite adapter (only vendor import)
src/runtime/data-root.ts               fail-fast root resolution
src/capabilities/captured.ts           captured writes, trigger-derived idempotency
src/capabilities/capability-set.ts     capability descriptors (one definition site)
src/workflows/board-pipeline.ts        Board-action scenario
scripts/inspect-run.ts                 run-export CLI
test/                                  fast suites (unit, scenario, boundaries, drift)
test/slow/                             forced-crash recovery (Phase 3)
test/fixtures/                         crash worker child process
web/                                   Vite + React workspace (read-only + draft slice)
.references/                           environment, license, sources
.data/                                 generated SQLite, screenshots (git-ignored)
```

See `PLAN.md` for the phase-by-phase build record and `DECISIONS.md` for the
decision log.