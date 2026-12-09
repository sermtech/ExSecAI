# Interface contracts for Automation1

Transposed 2026-09-07 from `AUTOMATION/CONTRACTS.md`. Design input for the UI
slices in PLAN.md. Nothing here authorizes live triggers, credentials, or
ExSecAI integration.

## 1. Product contract

Local-first automation workspace. An automation is a TypeScript module with
durable named steps expressing n8n-like control flow in normal code:
conditions, bounded fan-out (`forEach`), fan-in (returned arrays), parallel
work (concurrency / `Promise.all`), retries at step boundaries, short durable
sleeps, cancellation, durable run history and inspection. The interface makes
this understandable without pretending the graph is executable truth.

## 2. Source-of-truth contract

| Rule | Interface consequence |
|---|---|
| TypeScript is canonical. | Every visual links back to a source location. |
| Graph is derived from source + run history. | Read-only first; labels taken/skipped/retried from an actual run. |
| Visual editor cannot represent arbitrary TS. | Unsupported code = locked code node, never silently rewritten. |
| Definitions do not import a runtime vendor. | UI names the local facade and capabilities, not vendor internals. |
| Changed automation needs review before enable. | Draft, preview, diff, approval are first-class UI states. |

## 3. Lifecycle contract

```text
Describe -> Draft -> Static inspection -> Preview -> Approval -> Enabled
  -> Running -> Completed | Failed | Canceled | Interrupted/Recovered
```

Draft is inert (no triggers, no runs). Preview captures writes. Enabled may
accept events or manual runs. Interrupted/recovered shows which steps replayed
and which step was at-least-once; never label recovery exactly-once. Crash
reclaim shows Waiting/Recovering (observed ~30s lease), not instant restart.

## 4. Definition contract

Identity: name, stable id, revision, status
(draft/enabled/paused/archived), origin, last editor/approver.
Trigger kinds (no live adapters yet): manual, schedule, email, webhook,
telegram, whatsapp, internal. UI must show the trigger identity used for
idempotency, never a per-run id as duplicate prevention.
Limits visible before enablement: budget cap, max sends per run/day, max items,
step/run timeouts, concurrency, retry policy, catch-up policy, consume default
false for channel triggers.
Capabilities (spike set): `records.read` (read), `llm.extract` (model),
`http.get` (read), `task.create` (write), `message.send` (write). Future
descriptors unify plan wording, write badge, preview behavior, cost/quota, and
idempotency requirement in one definition site.

## 5. Durable-step contract

Unit displayed as graph node and timeline row. Requires stable id, kind
(function/sleep/child/signal/for_each/parallel/locked_code), per-run status,
duration, attempt count, source location, input/output preview (redaction/size
limits later), retry override, capability badges, idempotency indicator.
Board-action fixture nodes: `read-and-extract -> condition -> research[0..N]
(concurrency 2) -> short-pause -> task:<id>[0..N] -> notify`.

## 6. Run and recovery contract

Run: id, status, workflow attempt count, trigger identity, timestamps,
terminal output/error, ordered step history. JSON export: id, status,
attempts, steps[{name,status,kind}]. Completed steps memoize on replay;
in-flight steps may re-run (at-least-once); writes need trigger-derived keys.

## 7. Preview and approval contract

Reads/GET may be real later; LLM with budget shown; task/message/memory/HTTP
mutation captured, never performed. Before approval show: trigger description,
step outline, outward actions, limits + will-not, preview graph with taken and
skipped paths, source diff, lint warnings.

## 8. Safety contract

Draft cannot run. Preview captures. Enabled changes need human approval. Agent
repair = proposal + diff + outward-actions delta + preview/tests before
approval; no auto re-enable. Later room reserved for failure/recovery alerts,
digest + auto-mute, missed-run health, credential canary, dead-letter + replay,
send ceilings, rate limits, circuit-breaker state.

## 9. Visual-composition contract (later phase)

Only AST-supported forms editable: capability calls, literal trigger/limit
values, explicit `step`/`forEach`/`parallel` calls, stage arrays. Everything
else is a locked code node. Round trip:
source -> AST -> graph -> targeted edit -> splice -> re-parse -> semantic
compare -> draft diff. Any parse/support/mismatch failure blocks save and
preserves source.

## 10. Agent repair contract

Agent may inspect, state mismatch + location, propose smallest patch,
regenerate visual + outward summary, run preview/tests, present diff. It may
not modify an enabled automation, activate a draft, send, create tasks, or
delete.

## 11. API and streaming contracts (future host, not this build)

Base `/api/automations`, JSON, cursor pagination, writes only via action
endpoints, secrets never returned. Envelope `ApiSuccess<T>` /
`ApiError{code,message,fieldErrors?,details?,requestId}`. Value types:
AutomationStatus, RunStatus, StepStatus, StepKind, TriggerKind,
CapabilityMode, PreviewDisposition, Severity. Domain: AutomationSummary/Detail,
SourceReference, TriggerSummary/Definition, AutomationLimits,
CapabilityDescriptor, OutwardAction, AutomationHealth, DerivedPlan/PlanItem,
SourceSpan, LintFinding, DefinitionGraph/Node/Edge, RunSummary/Detail,
StepAttempt, ValuePreview, RunError, RunGraph/Node, PreviewRequest/Result,
CapturedAction, ApprovalState/Request, RepairProposal, GraphDiff.
Endpoints: list, create draft, detail, source, revise draft, preview,
approve, pause, resume, manual run, list runs, run detail, run export,
cancel, replay, repair proposal create/approve. Stream: one multiplexed topic
(automation.updated, run.created/updated, step.updated, preview.completed,
repair.proposal.updated, health.updated); clients reconcile by id against GET.
Deferred: live trigger registration, credentials/OAuth, model config,
multi-user auth, reply-wait correlation, dead-letter replay endpoints,
scheduler/retention/alert config, visual AST editing, repair application.

## 12. Mockup data (sanitized fixtures only)

Event `board-minutes-2026-09-07`; items `Review camp meeting dates`, `Confirm
treasurer report`, `Publish bulletin update`; one research retry on
`ECONNRESET`; one preview with three captured tasks + one captured Telegram
summary; one recovered run with `research[1]` in flight; one canceled run
during `short-pause` with zero writes. No real addresses, tokens, recipients,
content, or credentials.

## 13. Slice boundaries

Slice 1 (run inspector): Vite + React, fixture `RunDetail` validated at
runtime, read-only derived run graph (React Flow + Dagre), timeline with
retry/sleep states, click-to-inspect + source span, no network/mutation/
editing. Slice 2 (workspace): library, detail (trigger/limits/capabilities/
outward/health), definition graph vs run graph kept distinct, read-only source
viewer with bidirectional node/line selection. Slice 3 (draft): one supported
`forEach` concurrency literal (1-10), inert browser-state draft, re-parse +
graph diff, simulated preview/approval, enabled revision immutable.
