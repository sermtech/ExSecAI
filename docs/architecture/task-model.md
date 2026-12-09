# Task model: conventions, automations, triggers, threads

Moved verbatim from the root `AGENTS.md` on 2026-11-13 when the rail was slimmed
(owner-claudemd-v2). Read it before touching tasks, automations, triggers or workspace threads. The root `AGENTS.md` keeps the short binding summary and
wins on conflict; the child `AGENTS.md` named in each section owns its contract.

## Conventions

- Tasks are Markdown files with YAML-like frontmatter fields (Status, Priority, Agent, Schedule, etc.)
- A task or saved prompt can run INSIDE A PROJECT: `Workspace: <id>` (a key of `CONFIG/workspaces.json`) plus a required `Access: read-only|full`, read from the header only. The agent works in that folder; its files go to `<workspace>/.exsecai/outputs/`, bookkeeping stays in `TASKS/<name>_output`. Contracts: `scripts/supervisor/AGENTS.md`, `scripts/core/AGENTS.md`
- Agent roles are Markdown files in `AGENTS/` describing capabilities and personality
- All configs are JSON files in `CONFIG/`
- Memory is a mix of Markdown (core.md, SOUL.md, learnings) and structured data (subagent-registry.json, contacts.csv)
- `<DATA_ROOT>/MEMORY/TODO.md` is the owner's catch-all todo list, written by him and any agent: one line per todo (`- [ ] <what> #<route> | <why> | <date> <who>`), the manager skill's `todo` format, so `manager todo list|add|done --project <DATA_ROOT>/MEMORY` reads and writes it. Agents learn of it from one bullet in `SOUL.md` (Memory Protocol). It is NOT `TASKS/`, which is the supervisor's job queue
- Python skills each have their own directory under `qwen-skills-import/` with independent requirements
- Ralph projects each have their own directory under `RALPH/` with a PRD.md and ralph-loop.json
- `exsecai` (`node scripts/exsecai.js`) is the command-line way to run any capability action on the running dashboard: `exsecai list`, `exsecai <capability> <action> key=value`, `exsecai confirm <card>`. Exit codes and rules: `scripts/dashboard/server/lib/capabilities/AGENTS.md`

`Schedule:` times in every grammar, RRULE included, are LOCAL wall-clock time in the
server's zone (RRULE was computed in UTC on the timer path until 2026-09-28; see
`scripts/core/AGENTS.md`).

Tasks with `Schedule:` are recurring: `shouldRunRecurring` decides when the next slot after `Last Run` has arrived (the one due rule, `scripts/core/AGENTS.md`), `rearmRecurringContent` flips them back to Pending and stamps `Last Run`, and they then run like any other task. Journal mode (`Journal:`, `Always Open:`, `_output/STATE.md`) was REMOVED on 2026-08-05 along with the longrun engine that implemented it -- those fields are inert if still present in a task file.

### Automations (a task whose body is a graph, not a prompt)

`Type: automation` + `Automation: <name>` runs a GRAPH instead of an agent
session. `<name>` resolves THREE ways; none, or more than one, is refused by a
message naming every path that exists:

- `WORKFLOWS/<name>/workflow.json` -- a compiled host workflow, run through
  `runGraphWorkflow` with the run record, control plane and budget halt it
  already has.
- `AUTOMATIONS/<name>.ts` -- a HAND-AUTHORED MODULE,
  `export default defineAutomation({ id, label, build })`, run straight on the
  graph engine. `build(caps)` is called once per run and gets `{ google, sink,
  notify, state, file, agent, llm, table, publish, http, ask, account }`; `account` is the task's
  `Automation Account:` field.
- `AUTOMATIONS/<name>/graph.json` + `bodies.ts` -- a SPLIT automation (2026-09-11).
  The wiring, the configuration and `uses` are DATA in `graph.json`, which a
  canvas owns and may rewrite; the bodies are real TypeScript in `bodies.ts`,
  which you own and nothing rewrites. `bodies.ts` default-exports one
  caps-injected factory, `(caps) => ({ <nodeId>: async (ctx) => ... })`, called
  once per run exactly as `build(caps)` is. Both forms compile to the same graph
  and run through the same `execute(workflow, bodies, ...)` -- no engine concept
  was added. The module form is NOT deprecated: wiring that is genuinely computed
  cannot be finite JSON.
  - An AGENT STEP needs no body at all. `{harness, access, model, cwd, prompt}`
    on the node is enough and the host builds its body, which is what makes the
    model, the harness and the access tier editable without touching code. Its
    prompt is a LITERAL; one that must read an upstream node belongs in `bodies.ts`.
  - A `step` with neither a body nor a `config.agent` is REFUSED at load: a
    body-less step runs as a pass-through and reports success.

In both hand-authored forms, imports come from `./engine.ts` (`../engine.ts` from
inside a split directory), which the loader generates beside the automation --
with a `package.json` declaring ESM and a copy of the `graph.json` JSON Schema --
because a separate data root has no `node_modules` to resolve the engine from.
Neither is covered by any tsconfig; the JSON Schema is what gives `graph.json`
completion and inline errors in an editor.

Eleven EXAMPLE automations ship as typechecked templates under
`scripts/automation/src/automations/`, ten of them decomposed from the owner's
own tasks. `desk-check` (2026-09-11) is the newest and the first to merge SEVERAL:
it replaces three briefing prompts, which all ran every five hours, fire in
the same second, each pull Gmail + Calendar + Tasks for the SAME two accounts, and
each send their own Telegram message -- measured at 87% of all task spend for
overlapping work. It gathers once, asks ONE model call (and none at all on a quiet
tick, because the branch sits before the report), sends ONE message, and keeps a
`state` cursor so a run reports what is NEW rather than re-reporting the same
unread mail every five hours. Copy one with
`node --import tsx/esm scripts/new-automation.js <template> [<name>]`, which
handles whichever form the template is in, then edit the literals near its top --
a MODULE automation's settings are literals in its source, not a config file,
which is why `daily-brief` retires `CONFIG/briefing-config.json`. A SPLIT
automation's settings are data in `graph.json`; `credential-canary` is the first
one moved. A name may hold one template, so the module `credential-canary` was
converted rather than copied, and the original is kept as
`credential-canary.legacy.ts` -- the frozen twin the conversion is proved against,
to be deleted once every template has moved. Four are proved live
(`credential-canary`, `daily-brief`, `awaited-reply`, `queue-worker`); the rest
carry a header naming the capability they wait on, which is an LLM capability in
every remaining case but `playlist-cursor`.

`file.read(p)` / `file.write(p, text)` / `file.list(dir)` reach any path RELATIVE
to the data root and nothing outside it: `core/safe-path.js#resolveWithin` refuses
an absolute path, a `..` that escapes, and a junction that points out. `file:read`
and `file:write` are declared SEPARATELY -- reading the owner's notes and
rewriting one of his documents are not the same permission -- and the plan bounds
the ROOT while saying plainly that it cannot bound the filename, because a path is
a runtime value. Reaching a real code repository is what an agent step's `cwd` is
for.

`llm.ask(prompt)` / `llm.choose(prompt, choices)` is ONE MODEL TURN -- no tools,
no filesystem, no session to steer -- declared `llm:<backend>`, which bounds the
backend and nothing else. `choose` returns a member of `choices` or THROWS,
because `ambient-watch` picks a branch port from the answer and a prose return
would put an enum parser in every template that wants the pattern. It is the
other instrument beside `agent`, not a cheaper version of it. Contracts:
`scripts/supervisor/AGENTS.md`; design:
`docs/plans/2026-09-11-automation-llm-capability.md`.

An `agent` step runs a FULL agent session -- `pi` or `claude-code` today, another
harness later -- at one of two access tiers, `read-only` or `full`, in a working
directory it names (default: the task's own run dir). It is the one capability
`uses` cannot bound, so a `full` node makes the plan WITHDRAW its "cannot reach
the filesystem or a shell" guarantee rather than print it falsely. Read-only means
whatever the harness means by it, and the plan says whose guarantee that is.
Adding a harness is one backend module plus one entry in `AGENT_HARNESSES` and one
in `core/agent-access.js`.

`notify(key, text)` sends the owner one Telegram message, AT MOST ONCE PER KEY --
and ONLY A SEND SPENDS THE KEY, so a run with the channel switched off leaves the
message for a later run rather than silently swallowing it. `state.read()` /
`state.write(obj)` is the cross-run cursor (`automation-state.json` in the task's
state slot, below), replacing the prose `_output/STATE.md` four live tasks
hand-roll.

`ask(key, question, {choices?, timeoutMinutes?})` messages the owner on Telegram
with buttons and WAITS for his tap, one message per key (sent as
`<automationId>:<key>`). It never throws for a channel condition; it returns
`{answered:false, reason}` instead, and NO ANSWER MEANS NOT APPROVED. Declared by
bare name `ask`. Agents get the same thing as the `telegram_ask` /
`telegram_ask_check` tools, and the global `/telegram` skill as `tg.py ask`; all
go through `/api/channels/telegram/asks`, and only the dashboard receives taps.
Contracts: `scripts/supervisor/AGENTS.md`,
`scripts/dashboard/server/lib/channel-adapters/AGENTS.md`.

Idempotency is keyed on the TRIGGER, never the run: `Ctx.key(stepId)` carries the
event's own identity (email message ids, a webhook body hash, or the task's
`Last Run` occurrence), and `sink` writes one file per key under the state slot's
`automation-writes/`. Contracts:
`scripts/supervisor/AGENTS.md`; the live proof is
`test/manual/live-automation-fire.mjs`.

**ONE FOLDER PER AUTOMATION** (2026-09-28, design
`docs/plans/2026-09-28-visual-automation-builder-phase2-spec.md`). The arming file
stays a task in `TASKS/` (the scheduler, triggers and locks are unchanged);
everything an `AUTOMATIONS/<name>` automation produces or remembers lives in
`AUTOMATIONS/<name>/`: `state/<slot>/` (one slot per arming task, so two inboxes
never share a cursor) and `runs/<yyyy-MM-dd_HHmm>_<runId>/` with `run.json`,
`run-record.json`, `node-outputs.json` and `work/` (agent cwd, every produced
file), plus one line per run in `runs/INDEX.md`. The task's `_output/` keeps only
`task.log`, `trace.jsonl`, `result.json` and `_input/event.json`. The
`WORKFLOWS/<name>/workflow.json` route keeps its old layout. Old state is copied
(never moved) by `scripts/migrate-automation-state.js --data-root=<dir>
[--execute]` -- on the live root only on the owner's go.

An automation DECLARES every OUTWARD ACTION it may perform, as `uses`
(`['google:calendar-list', 'notify', 'state']`), and the host refuses anything
outside it -- fail-closed, so declaring nothing permits nothing. That is what
makes the plan below trustworthy without parsing the source: the declaration
cannot drift from the behaviour, because behaviour outside the declaration does
not run. TYPED NODES (`scripts/automation/src/nodes/`) declare their own actions,
which the loader adds to `uses`; so a live run also needs **`Approved Plan:
<hash>`** on its task -- the sha256 of the parsed graph, effective `uses`,
`bodies.ts` and module bytes. Absent or different refuses the run and notifies
once. Approve with `node --import tsx/esm scripts/plan-automation.js <name>
--approve=<task name>`; any edit to those files needs re-approval. The two
`priority-inbox` tasks are Paused and not yet approved.

**Three commands, answering different questions:**

| | |
|---|---|
| `node --import tsx/esm scripts/plan-automation.js <name>` | every path it COULD take and every action it may perform, split into reads / WRITES / sends / state. **Runs no step body.** Approve this. |
| `node --import tsx/esm scripts/check-automation-bodies.js <name> [--bodies=<file>] [--graph=<file>]` | does it TYPECHECK and LOAD, with its own or a candidate `bodies.ts` / `graph.json`? Runs against a throwaway copy, never the data root; the dashboard runs it before every code save and every topology save. |
| `node --import tsx/esm scripts/preview-automation.js <name> [--account=<email>] [--payload=<event.json>] [--state=<file>] [--until=<node>] [--llm]` | the ONE path it took against today's real data: reads real, every write, send and cursor advance captured. Sanity-check this. It is RECORDED into `AUTOMATIONS/.previews/<name>/` (never a task's `_output/runs/`), so the dashboard's node view can show each node's input and output, labelled PREVIEW. |

A captured write returns a marked synthetic result, so anything downstream of a
write ran against a value it will never see live -- preview shows the shape and
the reads, and does not prove a write path works.

**`/automations` in the dashboard** (2026-09-11) answers a third question -- what
does this thing LOOK like. On a split automation it edits configuration (below),
code (the node view) and topology (the canvas). Configuration means every scalar
key already in a node's `config`, plus an agent step's
harness, model, tier, cwd and prompt -- as real form fields where the node's
`configSchema` describes the key (label, unit, description, limits, a choice list;
2026-09-26, contract in `scripts/automation/AGENTS.md`). It cannot add, remove or rename a key, and
the SERVER refuses one too -- `bodies.ts` reads settings as `ctx.config.<key>`, so
a rename passes every load-time check and reads `undefined` at 04:00. Nodes and
edges are added, connected and removed ON THE CANVAS (E2, 2026-09-26); a save that
changes them must pass the same child-process load check as a code save. Node ids
are never renamed, a kept id never changes kind, and `uses` stays uneditable.
Double-clicking a node opens
the NODE VIEW (2026-09-26): its input, settings, code (the whole `bodies.ts`,
its span located by a server-side parse, EDITABLE on a split automation -- a save
is typechecked and loaded in a child process before anything is written) and
output, from a recorded live run
or preview picked in the toolbar -- the executor writes `node-outputs.json` beside
every `run-record.json`. "Run up to here" (node view) and "Preview" (toolbar) start
a preview from the page -- reads real, writes captured, optionally reusing a
recorded run's event -- and dragged node positions are saved to `layout.json`. Contract: `scripts/dashboard/client/src/AGENTS.md`.
(This block said "it is
READ-ONLY" until 2026-09-19; config editing had landed on 2026-09-11 and the
generic form on 2026-09-19.) One canvas renders both an
automation and a workflow, because `GET /api/workflows/:id/graph` compiles a
`workflow.json` with the same `compileWorkflow` the engine runs it through. A
SPLIT automation's graph is read as a file; a MODULE's is produced by calling
`build(caps)` with capabilities that ALL THROW, so opening a page cannot send a
message, spend an idempotency key or start an agent session. `bodies.ts` is never
imported, so a body with a syntax error still renders where it can be seen.
Editing `graph.json` in an editor moves the canvas -- the automation's own file is
what the stream topic watches, which is the point of the wiring being data.

**IT IS THE ONLY SIDEBAR DOOR ONTO BOTH SURFACES** (2026-09-18). `/automations`
and `/workflows` sat adjacent in the nav rendering the same engine through two
words, and the owner reported he could not tell them apart. `/automations`
already listed both, so it is the INDEX and `/workflows` is the workspace opened
from it -- reachable from the rail's Workflows heading, from the flow inspector's
`/workflows/:id` links, by URL, and from the command palette, but no longer a
second entry beside it. Creating, starting, stopping, the brief and the steering
still live ONLY on `/workflows`; that is why the links are load-bearing and not
decoration. Contract: `scripts/dashboard/client/src/AGENTS.md`.

### Event Triggers (fire a task on an event, not the clock)

A task can fire on an EVENT instead of (or as well as) a `Schedule:`. The trigger
daemon (`scripts/dashboard/server/lib/trigger-daemon.js`) is the event-driven
sibling of the scheduler. Flat frontmatter fields, like `Schedule:`:

- **Email (poll):** `Trigger: email` + `Trigger Account:` + `Trigger Match:` (a raw
  Gmail query) + `Trigger Poll:` (30s..1h, default 5m). Polling is the Gmail default:
  Gmail has no native webhook and true push needs Pub/Sub + watch() renewal. Each
  poll asks the google-all local store first and searches Gmail only when mail
  arrived, so the account needs a store (`store-sync --backfill`) and a match on
  changeable state (`label:`, `in:`, `is:starred`, `older_than:` ...) is refused.
- **Webhook (push):** `Trigger: webhook` + `Trigger Token:`. External services
  `POST /api/triggers/hook/<token>`.
- **Pass-through (2026-11-03):** the General Manager can subscribe a trigger task to a LIVE
  worker chat or thread (`fleet subscribe`); while it lasts, that task's events go to the
  worker as one message and no run is spawned. Contract:
  `scripts/dashboard/server/lib/AGENTS.md`, "THE GM AS ROUTER".
- **Branches:** `On Error: <task>` fires after retries are exhausted and appends to
  `MEMORY/dead-letter.jsonl` (depth-1 chain guard). `Trigger Timeout: 2d` +
  `On Timeout: <task>` fires when no event arrives in the window (60s sweep).

The payload is written to `<base>_output/_input/event.json` and injected into the
prompt as a `## Trigger Event` block -- EXCEPT on the `Type: automation` path,
which takes an early return before `loadTriggerPayload` and instead derives a
`TriggerEvent` identity from the payload (`scripts/supervisor/automation-event.js`).
Examples: `TASKS-EXAMPLES/trigger-*.md`.
Full architecture: self-architecture skill `references/level-2-trigger-system.md`;
design `docs/plans/2026-06-10-event-triggers-design.md`.

### Workspace Threads (Mission Control)

Workspaces delegate coding tasks as Threads (Codex/linear paradigm). Each thread has
its own Pi SDK agent session and an on-disk record at `<ws>/.exsecai/threads/<id>/`
(thread.json + events.jsonl). Status machine:
`draft -> queued -> planning -> awaiting_approval -> running -> needs_review -> merged|done`
(plus `failed/stopped/conflict`). Two execution modes: `local` (serialized FIFO
per workspace, because they share its working directory -- they DO run
concurrently across DIFFERENT workspaces) and `worktree` (parallel, isolated git
worktree). `ThreadManager.delegate` defaults an omitted `mode` to `worktree`; the
client's `DelegateInput.mode` is required, so only API/skill callers and
`runAsTask` take that default. (This paragraph previously said `local` was the
default. It is not, and had not been for as long as the current signature.)

**The worktree cap is GLOBAL, not per workspace** -- `max_parallel_threads`
(default 3, `scripts/core/default-settings.js`) is counted across EVERY workspace
by `_runningCounts`, so a 4th worktree thread anywhere queues until one anywhere
finishes. It got a Settings control and a validator on 2026-09-08; before that it
was editable only by hand and persisted unchecked, and since `_maxParallel()`
feeds `worktreeRunning < cap`, a non-number value queued every worktree thread
forever. `_settings()` re-reads per call, so a change applies on the next
scheduling pass with no restart.

Review is diff-first: a numstat summary and per-file patches before approving a merge,
with inline comments delivered as steering messages to the live session. A persisted
`result` summary and a `mergedDiff` snapshot are captured before the worktree is
destroyed, so a finished thread always shows its outcome and its changes. Continue-
from-transcript revives a finished thread by seeding a fresh session from events.jsonl.
Automations fire threads with `source: automation` into a triage inbox.

Design and the three extension passes: `docs/plans/2026-06-12-workspaces-mission-control-design.md`,
`2026-06-12-mission-control-extensions.md`, `2026-06-13-workspace-conversational-rethink.md`.

## Task Lifecycle

```
Pending -> In Progress -> Completed -> [Evaluation] -> (passed | failed)
                       \-> Failed -> [Failure task created for High priority]

Recurring tasks (Schedule: field) are re-armed to Pending by the supervisor once their interval has elapsed, then run through the ordinary pipeline.
```
