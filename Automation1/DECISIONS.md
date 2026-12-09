# Decisions carried into Automation1

Transposed 2026-09-07 from the `AUTOMATION/` spike and the parent ExSecAI
automation design (Proposal D + hardening, 2026-09-02/03). Each entry keeps its
original reasoning and evidence pointer. New decisions append below with date.

## 2026-09-07 - Code-first, not canvas-first (carried)

Automations are TypeScript modules: a `meta` literal plus a `run` function on a
durable step runtime. A run graph is derived for inspection; a graph is never the
authoring source of truth.

Reasoning (measured): n8n template 7160 rebuilt as code went from 1,310 JSON
lines to 84 lines; `code` appears in 55.0% of 3,000 sampled real workflows
(median 25 lines). Roughly half of Code-node content disappears into language
features (.map/.filter/.reduce/template literals). Fan-in re-measured
structurally at 39.7% of workflows, and both common rejoin shapes are cheaper in
code (`Promise.all`, statement sequencing). Genuine cost of code: parallelism
must be expressed, not inferred; the journal-based lint answers that.

## 2026-09-07 - No hosted Postgres requirement (carried)

Early increments use embedded persistence only. DBOS Transact TypeScript
excluded: official docs require PostgreSQL.

## 2026-09-07 - OpenWorkflow 0.9.2 retained behind the adapter (carried)

Observed evidence on Windows/Node v22.17.0: local SQLite boot, complex
branch/iteration/retry/sleep/write flow, cancellation, captured-write
idempotency, forced `taskkill /F /T` recovery (first two steps exactly once,
in-flight third step twice = at-least-once), vendor-import boundary,
machine-readable run inspection. Suite: 10 passed, ~31s, crash test ~30s from
the upstream worker lease.

Known limits carried: `node:sqlite` experimental warning; ~30s crash reclaim;
one-worker SQLite only; short sleeps only proven; narrow facade type surface.

Re-verified 2026-09-07 in this session: `npm view openworkflow` = 0.9.2,
license Apache-2.0, Node v22.17.0. Upstream shows a new `@openworkflow/cli`
scaffold path; unadopted until its own license + crash gates pass.

## 2026-09-07 - Idempotency key derives from trigger identity (carried)

`hash(automationId, triggerIdentity, stepId)`. `(runId, stepId)` protects
within-run replay only; re-runs and backfills get new runIds and double-send.
Lint must fail keys reading `ctx.runId`. Trigger identities: email = provider
message id; webhook = delivery id/signature; telegram/whatsapp = chat + message
id; schedule = SCHEDULED fire time, never actual; manual = id minted at trigger
time and pinned into the run.

## 2026-09-07 - Read-only inspector before any visual composition (carried)

First UI increment is a fixture-backed read-only run inspector
(`@xyflow/react` + `@dagrejs/dagre` layout + `zod` validation, all MIT).
Then a read-only automation workspace (library, detail, definition graph,
source, runs) with bidirectional source/node navigation. No Monaco, no AST
editing, no mutation controls until those slices prove legible.

## 2026-09-07 - Constrained draft authoring is concurrency-only (carried)

First authoring slice edits exactly one AST-supported literal: the Board-action
`forEach` concurrency value (integer 1-10). Draft lives in browser/fixture
state only. Simulated preview and approval; no source save, no endpoint, no
real run, no task/message mutation. `monaco-editor` + `typescript-estree`
(MIT) only for source/diff display and the single-literal splice + re-parse.

## 2026-09-07 - Long waits are hybrid (carried)

Under 60s plain `await`; 60s-1h `ctx.sleep()`; over 1h or any external-reply
wait splits into two automations with a correlation store. Source is copied
into the run dir at start (not a hash pin); running executions continue on
their own copy.

## 2026-09-07 - Seven operational gaps ship as requirements (carried)

Poison-input quarantine + replay; expected-run registry + external dead-man
heartbeat; credential canary (the existing `check_auth` detector pattern);
catch-up policy default `coalesce`; step timeouts + AbortController + kill;
send ceilings (`maxSends` default 20/run + per-day counters); Retry-After +
token buckets + circuit breaker reusing existing retry policy (never a third
backoff); journal retention tiers; notify-on-state-change alert discipline.
Not all built in early increments; all constrain the design.

## 2026-09-07 - Isolation posture (carried)

`node --permission` child process measured locally: blocks fs/child_process/
worker_threads outside the allow-list, does NOT block outbound TCP. Adequate
against careless agent-drafted code (owner + agents are the only authors); not
containment against hostile code. No QuickJS isolate until authorship widens.

## 2026-09-07 - Phase 1 build order and two instrument findings

**Decision:** Phase 1 executed strict red-green. Six test files written first
(16 tests, all RED on missing modules), then facade, adapter, captured store,
and Board pipeline source. Facade v1 frozen: `defineAutomation`, `forEach`
(bounded, index-stable names), `DurableStep` (run/sleep), trigger-derived key
matrix for all five trigger kinds, run export versioned `v:1`.

**Instrument finding 1 (silent skip):** the first `test:fast` script listed
test files by name; three not-yet-existing files were silently skipped and the
suite still reported green (12/4 instead of 16/6). Fixed to glob
`test/*.test.ts`; slow tests move under `test/slow/`. A green suite must be
checked for what it did not run.

**Instrument finding 2 (wrong assertion):** the first smoke test asserted a
fresh run's status as `running`; OpenWorkflow creates runs as `pending` until
a worker picks them up. Replaced with the honest assertion: await result,
then inspect terminal `completed` plus durable-step presence. An assertion
written from assumption, not observation, is a false instrument.

**Type-boundary note:** openworkflow 0.9.2 does not export its spec/fn types;
the adapter casts at the boundary and behavior is asserted by tests (same
pattern as the proven spike). Captured store API is nested
(`task.create`, `message.send`) matching CONTRACTS capability vocabulary.

## 2026-09-07 - Phases 2-3 pass; OpenWorkflow retained on measured evidence

**Decision:** OpenWorkflow 0.9.2 is retained as the runtime behind the
adapter for the web slices. Evidence from this clean build, not the spike:
Board scenarios (normal/empty/bound/retry), run-export v:1 with CLI,
cancellation to a visible `canceled` terminal with zero post-cancel writes,
and forced `taskkill /F /T` crash recovery passing 5x consecutive with
per-step counters (first=1, second=1, third=2 = at-least-once).

**Lease answer (recorded, not footnoted):** the ~30s reclaim is a hardcoded
upstream const (`DEFAULT_LEASE_DURATION_MS = 30 * 1000`), not configurable
via `WorkerOptions` (only `concurrency`). Accepted for desktop-local use;
revisit via upstream issue/PR or patched fork at integration time.

**Retain conditions carried:** pin 0.9.2, adapter is the only vendor import,
behavior asserted by tests not types (spec/fn unexported), one SQLite worker.

## 2026-09-07 - Review pass: two defects found and fixed

Full re-verification of all gates first (35/35 fast incl. new web suites,
crash 5x earlier, web build green). Source audit against the contracts found:

1. **Second definition site for idempotency keys.** board-pipeline.ts
   hand-formatted `board-actions:<eventId>:...` keys at two call sites while
   `deriveKey` existed with a different format. Both passed the store's
   >=3-segment prefix check, so nothing failed. Fixed: the pipeline now takes
   `triggerIdentity` and derives every key through `deriveKey` -- one format,
   one site. Workflow tests updated to pass the trigger; behavior unchanged.
2. **Graph-node click dead zone.** Grouped nodes (task-writes,
   research-fan-in) had no stable step-id match in the click handler. Fixed
   with a tested pure resolver `selectStepForNode`: exact step id, then
   `id[index]` child, then source-line fallback; unknown -> undefined (no
   wrong selection). Verified live per path via playwright-cli.

Instrument note: a playwright click on `read-and-extract` initially appeared
broken; cause was the fitView transform placing the node at x=-27 (off the
clipped pane), so the harness click missed. Larger viewport put nodes in
view and all clicks resolved. Harness artifact, not an app bug; recorded so
future graph-click failures ask "is the element in view" first.

## 2026-09-07/08 - Phase 5 landed; three UI defects caught during build

**Delivered:** read-only workspace (library -> detail tabs Overview /
Definition / Source / Runs), AutomationDetail contract with computed
source spans, bidirectional node/line selection, distinct definition and run
graphs, run summaries + health. 41/41 tests, build green, console 0/0.

Three defects the browser review caught and fixed in-slice:

1. **Fixture span drift, then root fixed.** Hand-numbered spans pointed to
   wrong lines (short-pause 63 vs actual 65). Fixed by computing spans from
   the source text by marker search, plus a content-drift test asserting each
   node's claimed line contains its marker. A test that forces consistency
   beats hand-maintained coordinates.
2. **Node status classes never rendered.** React Flow's default node ignores
   data.cls, so graph status colors silently never existed (timeline only).
   A custom node type renders the real classes.
3. **Custom nodes dropped edge handles.** The first custom node removed
   React Flow's built-in handles: 115 edge-creation warnings and NO edges
   rendered. Fixed with non-connectable Handles; verified edge count in DOM
   (5 nodes / 4 edges on the definition graph).

Also: one slow-suite flake (crash test missed its 45s budget while a full
vite/rolldown build ran concurrently). Budget widened to 80s/90s; the lease
reclaim measurement is unchanged. The crash test's value is per-step counter
assertions, not the time budget.

**Design decision kept:** clicking a definition node opens the Source tab at
that line (CONTRACTS review-navigation rule); Definition-tab selection state
persists for the inspector and the "View in definition graph" return path,
where the selected node visibly highlights.

## 2026-09-08 - Phase 6 landed: one supported edit; estree replaced in the browser

**Delivered:** the full draft loop, browser-verified against the built app:
inert draft -> concurrency select (integers 1-10 only) -> Monaco read-only
diff (line 62 `concurrency: 2` -> `3` verified in the checker and DOM) ->
simulated preview (3 would-create tasks + 1 would-send message, budget shown
"no actual task, message, file, or automation run occurred") -> approval
blocked until preview -> approval marks fixture-only enablement with the
"source not saved; nothing ran" banner -> post-approval controls disabled.
All refusal break-tests green; the AST layer refuses absent / ambiguous /
dynamic / malformed concurrency with source-location reasons.

**The decisive defect this phase: estree cannot load in the browser.**
`@typescript-eslint/typescript-estree`'s module graph (fdir, picomatch,
typescript) reads `process.platform`, `process.cwd()` and node built-ins at
module scope; the vendor bundle crashed the browser app. The vite `define`
fix only reaches app code (rolldown-vite does not apply app-level define to
pre-bundled deps; optimizeDeps.esbuildOptions was tried and the served dep
still contained raw `process`). The parent spike's equivalent draft slice
never had a browser-verified estree path either -- this was the first real
attempt.

**Decision: one parser per surface, anchored by an oracle.** The browser
uses a small, escape-aware token scanner (`web/src/ast-draft.ts`: comments,
strings, templates with ${} nesting, balanced argument splitting, trailing
comma handling, source-location reporting). `test/ast-crosscheck.test.ts`
pins the scanner to `typescript-estree` `parse()` run in node on the fixture
base and an edited source, asserting identical value and byte range. The
scanner is now the sole browser definition site; the estree oracle prevents
it from drifting. A safety test asserts no node-only module or API reaches
web/src (estree, node:path, process.cwd, require).

**Scanner defects caught by its own tests:** a trailing comma after the
options object produced a phantom empty 6th argument (read as
"missing-option"); property offsets were computed relative to a re-sliced
string; the body offset forgot the opening `{` (+1); a dirty intermediate
state pointed at the space before `2`. Every one was a wrong control, and
each surfaced only through the executable evidence — exactly the defect
shape this strategy exists to catch.

**Also recorded:** the dev server quirk above means browser-run verification
of draft slices targets the built app (`vite preview`), not the dev server;
the build's `define` covers all code. Screenshots in `.data/`.

## 2026-09-08 - Plan review for the from-scratch build; key format reconciled

**Decision:** Revised `PLAN.md` into a contiguous Phase 0-8 sequence before
writing any code. The folder previously held only the five docs; the described
src/web/test had never been scaffolded here. The review closed these gaps:

1. **Phase 3 (crash recovery) restored.** The plan's own verification matrix
   and README claimed a crash gate and `test/slow/`, but no phase built it.
   Restored with per-step counters, 5x repeat, and an 80s/90s budget recorded
   up front (the earlier 45s flake under a concurrent vite build is a hazard).
2. **Idempotency key format reconciled.** DECISIONS 2026-09-07 and the README
   disagreed: the hash form was `hash(automationId, triggerIdentity, stepId)`
   (no kind), while the README prefix was `automationId:triggerKind:
   triggerIdentity:stepId`. If kind sits outside the key, two triggers differing
   only by kind could collide. **Chosen:** `deriveKey` produces the plaintext
   four-segment key `automationId:triggerKind:triggerIdentity:stepId`, with
   `triggerKind` as a literal key segment -- stronger than hashing, since the
   segment itself makes kind-differing collisions impossible, and keeps keys
   human-readable for inspection. A matrix test asserts kind-differing
   triggers never collide. This is the lint-rule-7 wake-up applied to an
   existing-but-wrong-looking control.
3. **License re-pinned in tree.** A "carried" OpenWorkflow 0.9.2 decision is a
   citation, not evidence. Phase 0 now re-pins the artifact + SHA-256 + license
   text in `.references/` before the first import.
4. **`parallel` and `retry` got concrete scenarios.** `parallel` was in the
   facade but had no matrix row; added a partial-failure path (error
   propagates, survivor resolves). `retry` was in the matrix but in no phase;
   it is now a Phase 2 boundary test.
5. **Enumerated the three drift tests** (declared==actual, types==schemas==
   fixtures, span-content marker check) and added a capability drift test so
   plan wording / write badge / preview disposition read one descriptor source.
6. **Terminal Phase 7 handoff named.** Reproducible `npm ci`, full suite green,
   README commands verified verbatim, and a LOCAL-ONLY local commit on a named
   branch (no push).

**Deferred (blocked, approval each) is now Phase 8.** No code written in this
review; PLAN.md and README updated, DECISIONS appended.

## 2026-09-08 - Phases 1-7 landed in Automation1 (clean-slate build)

**Decision:** the from-scratch build is complete through the production
handoff. 57 fast + 1 slow test green (58 total), crash suite green 5x with
per-step counters, web build exits 0, Playwright full-slice review passes with
zero console errors, `npm audit` 0 vulnerabilities. Everything built strictly
in `Automation1/`; nothing copied blindly from the spike.

**Phase 1-2 (engine):** facade v1 with absence semantics (missing
`concurrency` defaults to 1, tested), `parallel` with partial-failure path,
`deriveKey` as the one definition site (`automationId:triggerKind:
triggerIdentity:stepId`, kind as a literal segment), CapabilitySet with drift
tests, data-root fail-fast, permission boundary standing tests. The spike's
hand-formatted keys at call sites are gone; the pipeline threads `triggerIdentity`
through `deriveKey` everywhere.

**Phase 3 (crash):** `taskkill /F /T` + restart proves per-step counters
first=1, second=1, third=2 (at-least-once). Url bug found and fixed: the slow
test's `../node_modules` tsx-loader URL was resolved relative to `test/slow/`,
not the root -- one level deeper than the spike, silent child failure. Recorded
a `CRASH_REPEAT=5` closeout gate that passed; standing suite runs 1x.

**Phases 4-6 (web):** fixture-backed workspace with zod contracts (types
inferred, never hand-mirrored), marker-computed source spans (the fixture
initially hand-numbered lines -- replaced with `computeSourceSpans` marker
search + content-drift test, per the recorded decision), Dagre-derived layout,
distinct definition/run graphs, click resolver `selectStepForNode`.

**The decisive Phase 6 fix: the escape-aware browser token scanner
(`web/src/ast-draft.ts`).** The spike's DECISIONS describe this scanner but
the spike never actually shipped it (`web/src/ast-draft.ts` and the
crosscheck test do not exist in `AUTOMATION/`). Built here from scratch and
pinned to the node-side oracle (`test/ast-crosscheck.test.ts`) -- parsing the
base and an edited source and asserting identical value AND byte range. Four
scanner defects were caught by the oracle: (1) `findCloseParen` ran against
code-token boundaries only, cutting the call range at the first string;
(2) trailing comma after the options object produced a phantom empty argument;
(3) argument offsets were recomputed from trimmed segment lengths, missing
leading whitespace; (4) a controlled input snapped back after refusal, so
retyping the committed value fired no change event (UI dead-end). Each was a
wrong control, surfaced only by executable evidence.

**UI defects found in Playwright review:** chose to drive selection highlight
from app state, not React Flow's internal `.selected` (the mini-map already
did this); the verify script initially checked the wrapper class instead of
the inner `.step-node`, a harness artifact. Draft slice verified end-to-end:
inert draft -> refusal on 11 -> valid 3 -> Monaco diff -> preview (captured,
"no actual mutation" banner) -> approval blocked until preview -> post-approval
controls disabled. Graph click dead-zone lesson from the spike (fitView node
off-pane) re-checked with a 1480x1000 viewport.

**Phase 7 (handoff):** README commands verified verbatim (npm ci, typecheck,
test:fast, test:slow, inspect-run, web:build, audit). `docs/architecture/
overview.md` written. Deps pinned exact, 0 vulnerabilities. LOCAL-ONLY; commit
is the required stop. estree remains dev-only (oracle), never in web/src
(safety test guards it).

## 2026-09-08 - Web UI restyle: dark instrument panel

Rebuilt `web/src/styles.css` wholesale and reworked markup in `web/src/
main.tsx` (graph toolbar grid, legend, sidebar, stat strip), flipping the
inherited light spike styling to a cohesive dark **instrument panel**:
graphite surfaces, acid-lime signal accent (retuned from the brand for dark),
serif display headings + mono data, hairline borders, faint grid atmosphere,
status-tinted graph nodes with glow-on-selection. Monaco flipped to `vs-dark`
(`MonacoDiff.tsx`); page title -> "Automation Studio".

**Invariants held:** every gate green, no behavior drift. `typecheck` clean;
`npm test` 57/57 fast + 1/1 slow (the first combined run showed a transient
slow-test cancel under the just-stopped preview server's resource
contention; a clean rerun passes 58/58); `web:build` exits 0; `audit` 0
vulnerabilities. The web-safety scanner (no `fetch(`/WebSocket/EventSource/
node: imports/onNodesChange/mutation tokens) still passes unchanged. All data
attributes, aria-labels, click handlers, and the contracts/fixtures/graph/
workspace/ast-draft modules were untouched.

**Playwright against `vite preview` (1560x1000, 0 console errors):** capture
shots of all five tabs confirmed the new look; behavior re-verified after the
restyle -- definition-node click-select glow, source-jump highlight,
run retry alert, zero draggable nodes, draft refusal on 11, preview, approval
blocked until preview, post-approval disabled. Debug scripts and screenshots
deeded after verification.

## 2026-09-08 - Real workflow test + Runs tab reads real runs

(a) `scripts/run-board-workflow.ts`: the real Board-action pipeline now runs to
completion against a persistent store. Default `.data/workflow.sqlite` +
`.data/captured/captured-writes.sqlite`; the DB is never deleted so the run can
be inspected afterward. `--trigger` and `--fail-item` control the trigger
identity and a deterministic transient research failure.

(b) Real runs now reach the browser through a build-time bridge. web/src is
network-free and node-free by design (web-safety test) and the preview serves
no API, so the Runs tab cannot read the store at runtime. `scripts/
export-live-runs.ts` reads workflow_runs + step_attempts, projects each
terminal run through the drift-tested definition into a RunDetail, validates
it with runDetailSchema.parse (a malformed projection fails the export), and
writes web/src/live-runs.generated.ts. main.tsx renders that module when it
lists runs and falls back to the canned fixture otherwise; the sidebar badge
flips to RUNS FROM LOCAL STORE.

Ground truth probed before writing the projector: a retried step is stored as
one row per attempt (failed then completed); the run-level attempt counter
increments on reschedules; runWorkflow accepts an idempotencyKey, which now
carries the trigger identity on the run (one run per trigger event). The
projector maps recorded names onto definition nodes (research[i] expands to
research-<i>, task:<id> aggregates into tasks), re-roots the skipped branch
decision with its outcome edge kind preserved, and renders the recorded retry
error verbatim instead of a canned message. 63 fast tests + 1 slow green
(typecheck clean, web build 1.4s), Playwright against the built bundle showed
the two real runs with their trigger identities and the retried research-0
node carrying its recorded ECONNRESET error, 0 console errors.
