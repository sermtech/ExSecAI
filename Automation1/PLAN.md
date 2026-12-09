# Plan: Automation1 clean-slate build

Status: Implemented (Phases 0-7 landed 2026-09-08; all checkboxes below done).
Phase 8 remains blocked and requires explicit approval per item.
Date: 2026-09-08 (revised: Phase 3 crash block restored, contiguous phase
numbering, idempotency key format reconciled, license re-pinned in tree,
parallel/retry scenarios, terminal handoff phase).
Scope: `Automation1/` only.

## 1. Goal

Rebuild the proven spike as a clean engine: Windows-local TypeScript
automations with SQLite durable steps, a read-only inspection workspace, one
constrained draft-edit slice, plus a permission boundary and a production
handoff. No ExSecAI imports, ever.

## 2. Product thesis (Proposal D, carried)

```text
TypeScript automation module (meta literal + run function)
  normal if/else, loops, Promise.all, explicit durable steps
             |
AutomationContext facade (step, forEach, parallel, sleep)
             |
Runtime adapter (OpenWorkflow 0.9.2 SQLite first)
             |
SQLite file, one worker, run inspector
```

Graph derives from canonical source; drafts inert; writes keyed by trigger
identity, never runId.

## 3. Phases

### Phase 0 - Baseline and gates

- [x] Create `.references/` and `.data/` (the latter git-ignored). `.data/`
      holds generated SQLite files and screenshots only.
- [x] Record Node/npm/OS/Git in `.references/environment.md`.
- [x] Re-pin OpenWorkflow 0.9.2 in THIS tree (a "carried" decision is a
      citation, not evidence). Record the pinned artifact, its SHA-256, and
      the license text in `.references/license-verification.md` before the
      first import. Apache-2.0 must be confirmed by the in-tree artifact.
- [x] Pin exact dependency versions (no ranges) in package.json.
- [x] Fail-fast test: an explicitly-set data root must already exist.
      Resolve root from flag > env > default; a set-but-missing root fails
      loudly. Assert this behavior in a test, not just in prose.

### Phase 1 - Facade v1, capabilities, board

- [x] `AutomationContext` facade: step, forEach, parallel, sleep.
  Document what a missing option means; test each absence (absence-semantics
  tests: every missing option has exactly one meaning).
- [x] `CapabilitySet` records: plan wording, write badge, preview disposition
  (one definition site). Add a capability drift test asserting that plan
  wording, the write badge, and preview disposition all read the single
  descriptor source -- the lint-rule-7 lesson applied to capabilities.
- [x] Deterministic helpers clock: a missing `concurrency` entry defaults to
  one; document it.
- [x] Idempotency key format, reconciled from DECISIONS and README into one
  definition site (`deriveKey`): `automationId:triggerKind:triggerIdentity:
  stepId`; `triggerKind` is a literal key segment, so two triggers differing
  only by kind can never collide. runId-based keys rejected. Add a matrix
  test for the trigger-kind-differing collision.
- [x] `scripts/inspect-run` CLI prints the versioned run export (id, status,
  trigger identity, ordered steps).
- [x] Permission boundary: engine scripts declare fs read+write only; deny
  everything else (env, network handles). Record as the standing test.
- [x] Sketch `docs/architecture/overview.md` from these files.

### Phase 2 - Board-action scenario (tests first)

- [x] Normal path: branch, bounded fan-out (concurrency 2), fan-in, short
      sleep, captured writes exactly once.
- [x] Empty branch: terminal success, zero writes.
- [x] 11-item bound: loud terminal failure before any write (break-test
      asserting the exact bound error).
- [x] Retry at step boundary: injected `ECONNRESET`, visible retry, one
      success; assert the retry and the single success, never silent.
- [x] `parallel`: a success path plus a partial-failure path (one branch
      rejects while another succeeds) asserting the error propagates and the
      surviving branch resolves. Parallelism must be expressed, not inferred.
- [x] `scripts/inspect-run.ts` + JSON export (id, status, attempts, steps);
      README documents it.

### Phase 3 - Crash recovery (test/slow/)

Done when: per-step counters prove first two steps exactly once and an
in-flight step re-runs (at-least-once); 5x consecutive repeats; never just
final success.

- [x] `test/slow/crash-recovery.test.ts` using `taskkill /F /T` + restart of
      a child worker; assert per-step attempt counters.
- [x] Fast/slow split: fast suite globs `test/*.test.ts` (silent-skip trap:
      never a named-file list that hides missing tests); slow tests live
      under `test/slow/`. A suite is only green if it ran the expected test
      count -- checked explicitly, not implied.
- [x] Time budget widened up front to 80s/90s (the earlier 45s flake with a
      concurrent vite build is a recorded hazard; the lease reclaim constant
      ~30s is upstream `DEFAULT_LEASE_DURATION_MS`).
- [x] Cancellation path: cancel to a visible `canceled` terminal with zero
      post-cancel writes (recorded as a fast/slow sibling of crash).

### Phase 4 - Read-only run inspector (web slice 1)

Done when: schema/mapping/span/no-mutation tests pass; build exits 0 with
zero network calls proven by test; Playwright review shows render + inspect;
TS-vs-zod-vs-fixture drift test green.

Packages: `@xyflow/react` (MIT), `@dagrejs/dagre` (MIT), chart lib of choice.
Defer Monaco/ESTree.

Gherkin:
```gherkin
Scenario: Inspect a completed run fixture (completed/retried/sleep steps)
  Then status, attempts, trigger identity, every step shown; no exactly-once claim
Scenario: Layout derived, not stored
  Then every node links a source span; Dagre computes positions
Scenario: Invalid payload fails visibly with field-level errors
```

- [x] `web/` Vite + React TS app; contract schemas + sanitized fixtures.
- [x] Failing tests: schema validation, graph mapping, source-span
      preservation, no-mutation interaction, no-network-dependency.
- [x] Drift tests (all three, enumerated): (1) declared==actual,
      (2) types==schemas==fixtures, (3) source-span content-check (each
      node's claimed line contains its marker, computed by marker search,
      not hand-numbered).
- [x] Dagre layout + read-only graph + timeline/detail.

### Phase 5 - Read-only workspace (web slice 2)

Done when: library/detail (trigger, limits, capabilities, outward, health)
render; definition graph kept distinct from run graph; bidirectional
node/line source navigation; source spans computed from source text, not
hand-maintained coordinates; no mutation control present.

- [x] Workspace: library list, automation detail with tabs
      (Overview / Definition / Source / Runs), health summary.
- [x] Distinct definition graph vs run graph; custom node type renders real
      status classes (default React Flow node ignores `data.cls`).
- [x] Click a definition node opens the Source tab at that line; selection
      state persists for the inspector and the "View in definition graph"
      return path.
- [x] Source spans computed from the source by marker search; content-drift
      test asserts each node's claimed line contains its marker.
- [x] Custom nodes keep non-connectable Handles so edges render (the
      drop-handles edge-count defect is a recorded hazard).

### Phase 6 - Constrained draft edit (web slice 3)

Done when: browser-verified against the BUILT app (`vite preview`, not the
dev server -- the dev-server `define` quirk is a recorded hazard); exactly
one AST-supported literal edited (the Board-action `forEach` concurrency,
integer 1-10 only); Monaco read-only diff; simulated preview + approval;
enabled revision immutable.

- [x] Inert draft -> concurrency select (1-10 only) -> Monaco read-only
      diff -> simulated preview (captured writes + budget, no actual
      mutation) -> approval blocked until preview -> fixture-only enablement
      with "source not saved; nothing ran" banner -> post-approval controls
      disabled.
- [x] Browser AST scanner is the sole browser definition site, anchored by
      the estree oracle: `test/ast-crosscheck.test.ts` pins the scanner to
      `typescript-estree` `parse()` run in node on the base and edited
      source, asserting identical value and byte range.
- [x] A safety test asserts no node-only module or API reaches `web/src`
      (estree, `node:path`, `process.cwd`, `require`).
- [x] Scoped to the single concurrency literal; everything else is a locked
      code node. Refusals (absent / ambiguous / dynamic / malformed
      concurrency) carry source-location reasons.

### Phase 7 - Production handoff and stop

Done when: the repo is reproducible from a clean checkout; commands in the
README work verbatim; local commit exists on a feature branch (LOCAL-ONLY:
never git push).

- [x] `npm ci` on a clean tree reproduces the locked environment; pinned
      hashes verified.
- [x] Full suite green (`npm test` = fast + slow); web build exits 0.
- [x] `docs/architecture/overview.md` current and truthful (no stale prose);
      README commands verified verbatim.
- [x] Stop at a local commit on a named branch; report the branch. No remote
      push, no remote PR.

### Phase 8 (blocked, explicit approval each)
Agent repair proposals (diff-first review, inline comments as steering
messages); broader AST composition (supported regions only, locked code
nodes, splice -> re-parse -> compare); custom kernel fallback (only on a
written exception); ExSecAI integration re-evaluated on its own plan.

## 4. Verification matrix

| Behavior | Evidence | Pass |
|---|---|---|
| Local boot, no service | smoke test | one SQLite worker, fresh temp db |
| License | re-pinned artifact + SHA-256 in tree | Apache-2.0 recorded pre-adoption |
| Data root | fail-fast test | set-but-missing root fails loudly |
| CLI scaffold | evaluate-or-refuse note | pin and adapter unaffected or refused |
| Facade freeze | absence-semantics tests | every missing option has one meaning |
| Normal path | fixture run | steps + captured writes once |
| Empty branch | empty fixture | success, zero writes |
| Bound | 11 items + break-test | exact bound error pre-excess-writes |
| Retry | injected ECONNRESET | visible retry, one success |
| Parallel | success + partial-failure paths | error propagates, survivor resolves |
| Fan-out/in | multi-item | concurrency 2, all results |
| Sleep | timed run | parks, resumes, no blocked worker |
| Idempotency | key matrix | kind-differing triggers never collide |
| Crash | taskkill + restart | per-step counters, 5x |
| Drift | three drift tests | declared==actual, types==schemas==fixtures, span-content |
| UI slices | tests + build + Playwright | legible, read-only/inert, no network |

## 5. Risks and controls

Pre-v1 upstream drift: re-pin + hash in tree, adapter isolation, behavior
tests.
Cross-test contamination: fresh db per test; fast/slow split keeps TDD
usable; fast suite globs (never a named-file list that silently skips).
False crash claims: 5x repeat, per-step counters, never just final success.
Guard exists but wrong: every guard gets a break-test asserting the exact
error (the parent design's lint-rule-7 lesson).

Replay duplicates: trigger-derived keys enforced + matrix tested, with kind
inside the hashed input.
Second copy of a rule: drift tests on declared/actual, types/schemas/
fixtures, capabilities, and span content.
Scope creep into rebuilding: out-of-scope list enforced; primitives only on
red tests.
Corruption of code: TS airity token edits only, round-trip compare,
test-before changes.
Agent repair: proposal + diff + approval, no direct apply.
Long-wait silence: short sleeps only; splits + correlation later.
Stale prose: per-phase `.references/` delta + `DECISIONS.md` append; the
overview and README are re-verified at handoff.
