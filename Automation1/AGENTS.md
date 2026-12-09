# Purpose

Clean-slate local-first TypeScript automation engine in `Automation1/`. Proves durable code-first automation on Windows with embedded persistence, then adds a read-only inspection workspace and one constrained draft-edit slice. No ExSecAI imports, edits, or live service calls until a later integration decision.

Carried over from `AUTOMATION/` spike (2026-09-07) and parent ExSecAI automation design (2026-09-02/03, Proposal D + hardening). This folder starts empty on purpose; nothing is copied blindly, every carried rule earned its place by executable evidence.

# Ownership

- `AGENTS.md` is the local contract for this subtree.
- `DECISIONS.md` is the transposed decision log. New entries append with date.
- `CONTRACTS.md` is the interface contract the UI must reveal and respect.
- `PLAN.md` is the build plan with phases, tasks, and verification.
- `src/` will own the portable facade, runtime adapter, capabilities, and automation modules.
- `test/` will own acceptance, crash, cancellation, and UI contract tests.
- `web/` will own the local fixture-backed read-only workspace. No network calls in early slices. Real run history is projected into `web/src/live-runs.generated.ts` by `scripts/export-live-runs.ts`; with no export the Runs tab falls back to the canned fixture run.
- `scripts/` will own CLI tools (run-board-workflow, export-live-runs, inspect-run) and the pure live-run projector.
- `.references/` will own environment, license, source, and observed-result evidence.
- `.data/` will own generated SQLite files and screenshots. Git-ignored.

# Local Contracts

- Do not edit files outside `Automation1/` for this build.
- Automations are TypeScript modules, not JSON documents or a canvas-first model.
- TypeScript is canonical. Graphs are derived from source and run history, initially read-only.
- Automation definitions must not import a runtime vendor directly. They import the local facade only.
- Runs locally on Windows with embedded persistence. No hosted Postgres or external service for early increments.
- At-least-once semantics stated honestly. Completed steps memoize; in-flight steps may replay.
- Outward writes require trigger-derived idempotency keys, one format via the
  single `deriveKey` site: `automationId:triggerKind:triggerIdentity:stepId`.
  `triggerKind` is a literal key segment, so two triggers differing only by
  kind can never collide. runId alone is forbidden.
- Drafts are inert. Preview captures writes. Enablement requires explicit approval.
- Unsupported TypeScript appears as a locked code node, never silently rewritten.
- No live Gmail, Telegram, WhatsApp, ExSecAI, or external-account calls. Capabilities are deterministic fakes until an integration decision.
- ASCII only in source, tests, and docs.

# Work Guidance

- Reuse before inventing. Check `AUTOMATION/src`, `AUTOMATION/web/src`, and `AUTOMATION/test` for the proven shape before writing a new one.
- TDD red-green. Write the failing test first for facade, scenario, crash, cancel, schema, mapping, and AST slices.
- Benchmark against the same Board-action scenario: branch, empty early return, 11-item bound, bounded fan-out/fan-in, transient retry, short durable sleep, cancellation, crash recovery, captured idempotent writes.
- Treat upstream marketing and community claims as untrusted until checked against source, docs, and executable tests.
- Keep research citations as URLs and label unverified claims.
- Pin exact dependency versions. Record license evidence (name, file location, SHA-256) before adoption.
- One definition site per rule. Add a drift test when a mirror is unavoidable.

# Verification

- `npm --prefix Automation1 run typecheck` and `npm --prefix Automation1 test` after source or test changes. Full suite includes a forced-crash recovery test of about 30 seconds.
- `npm --prefix Automation1 run web:build` must exit 0 with no network/API dependency in early slices.
- Break each new guard on purpose and watch the right test fail with the right diagnosis.
- Re-run gates yourself. Never report a subagent green claim as your own.
- Playwright review for each UI slice: render, node inspect, both selection directions, no mutation control present.
- After the export CLI, `web/src/live-runs.generated.ts` exists even when empty: every live run must parse the RunDetail schema (test/live-runs-drift.test.ts), and the module is never hand-edited.

# Child DOX Index

- `.references/` -- environment baseline, license verification, source index, observed results, UI package research.
