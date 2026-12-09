---
name: exsecai-operate
description: Operate the running ExSecAI app (dashboard on port 3001) by API or file - create/run tasks, change settings, check status, fire workflows/councils/ralph-loops, manage agents, search memory - WITHOUT exploring the codebase. Backed by a generated capability map of every endpoint. Use when asked to "do X on the app / dashboard / exsecai", create or run a task, change a setting, trigger any orchestration, or when the request arrived as SPEECH through the Hey Phoenix wake agent ("how many tasks are pending", "run the daily briefing", "is the scheduler on", "what did I spend today").
tags: [exsecai, operate, dashboard, api, tasks, settings, automation, voice, phoenix]
user-invocable: true
---

# exsecai-operate

Do things on the running ExSecAI app without re-exploring it. The app is API-first
(Express on **port 3001**) with a native Markdown task-file interface.

**This page is a router.** Read the one section file you need; do not read them all.

## Golden rule: use the LOWEST interface

1. **File drop** for creating tasks (native, no server needed).
2. **REST API** on `http://127.0.0.1:3001` for everything else.
3. **Never** drive the React UI or a headed browser to operate the app - the
   slowest, most brittle layer, and rejected on purpose (see
   `docs/plans/2026-07-31-page-agent-adoption.md` section 9).

## If the request arrived as SPEECH

Read **`references/voice-protocol.md`** first. It carries the confirmation
ladder, the name resolver and the reply shapes. Six things from it that you
must not get wrong even if you read nothing else:

- **Every operation has a risk tier.** `R` read - just answer. `W` reversible -
  do it and say what changed. `$` spends money or spawns an agent - **ask
  first**. `!!` irreversible - **ask first, naming what you resolved**.
- **An ambiguous name never falls through to a write.** Two matches, or none,
  is a question. Never a guess.
- **A set is not a target.** "Everything in PROMPTS" is 43 writes with no bulk
  route. Say the count and the scope and ask once, whatever the per-item tier;
  the risk is in the quantifier, not the verb.
- **Check the state before a state-changing verb.** "Stop the run" when nothing
  is running answers `409`. Read the state first and answer the belief, not the
  error code.
- **Never read a list endpoint raw.** `GET /api/memory` is 46 MB. `GET /api/tasks`
  is 61 KB. Project with `jq` first.
- **A spoken name is never an id.** Resolve it against the section's list
  endpoint, matching every human field the section offers.

## Calling a capability (preferred when one exists)

`node scripts/exsecai.js list` prints every capability action with its risk
(task, workflow, ralph, council, prompt, recording, live_assist, fleet). Run one with
`node scripts/exsecai.js <capability> <action> key=value ... [--json]`. A `spend`
action prints a card and exits 4 -- nothing ran; `exsecai confirm <card id>` runs it
(ask the owner first, same as any `$` call). Exit 0 ok, 1 rejected or failed,
2 usage, 3 dashboard down. Use the raw API below only for what no capability covers.

## Calling the API

With `DASHBOARD_PASS` unset there is no login. With it set, same-box callers send this boot's local token: `TOK=$(cat "$EXSECAI_DATA_DIR/CONFIG/.local-token")`, then `curl -H "x-exsecai-local-token: $TOK" ...` (rewritten at every dashboard boot; send it only to 127.0.0.1, never to another host). Remote callers use `-u admin:$DASHBOARD_PASS`.

```bash
curl -s http://127.0.0.1:3001/api/status | jq .                       # GET
curl -s -X POST http://127.0.0.1:3001/api/tasks \
  -H 'content-type: application/json' \
  -d '{"name":"my-task","content":"# Task: My task\nStatus: Pending\nAgent: admin-assistant\nPriority: Medium\n\n## Description\nDo the thing.","project":"GENERAL"}'
```

Check it is up first: `curl -s http://127.0.0.1:3001/api/status`. If down:
`node scripts/dashboard/server/index.js` (or `run_dashboard.bat`).

## Top operations

| Intent | tier | Call |
|---|---|---|
| How many tasks pending | R | `GET /api/status` -> `.taskCounts` (the source of truth for counts) |
| List tasks | R | `GET /api/tasks?project=<P>&status=<S>&includePrompts=false` |
| Read task | R | `GET /api/tasks/by-name/<project>/<name>.md` |
| Run task now | $ | `POST /api/tasks/by-name/<name>/run` |
| Un-pause a task | $ | `POST /api/tasks/by-name/<name>/resume` - **spawns the supervisor** |
| Abort task | !! | `POST /api/tasks/by-name/<name>/abort` - kills a live agent |
| Update task | W | `PUT /api/tasks/by-name/<name>` `{status\|priority\|schedule\|agent}` |
| Archive task | W | `DELETE /api/tasks/by-name/<name>` (reversible) |
| Delete task for good | !! | `DELETE /api/tasks/by-name/<name>/permanent` |
| What is scheduled | R | `GET /api/schedule` - `enabled` means "will fire", `nextRun` null when halted |
| Start / stop scheduler | W | `POST /api/scheduler/start` \| `/stop` |
| Run everything pending | $ | `POST /api/scheduler/run-now` - the supervisor over ALL pending tasks |
| Search memory | R | `GET /api/memory/search?query=<q>` - **never `GET /api/memory`, it is 46 MB** |
| Read settings | R | `GET /api/settings` |
| Change settings | W | `PUT /api/settings` `{<partial SettingsConfig>}` |
| List agents / projects | R | `GET /api/agents` \| `GET /api/projects` |
| Create orchestration | W | `POST /api/workflows` \| `/councils` \| `/ralph-loops` |
| Start orchestration | $ | `POST /api/<kind>/<id>/start` - the most expensive call in the app |
| Delete a council | !! | `DELETE /api/councils/<id>` - hard recursive delete, no trash |
| System status | R | `GET /api/status` |
| What is costing me | R | `GET /api/events/analytics?days=30` -> `.costPerTask`, pre-sorted |

> **`<name>` format:** per-task routes use the **`by-name/`** variants and
> `<name>` is the **project-qualified id** exactly as returned by create, e.g.
> `GENERAL/my-task.md` (URL-encode it). The short `/:name/...` variants resolve
> names differently and usually return `404 Task not found`. Get the exact id
> from the create response or `GET /api/tasks`.

## Native task creation (no API)

Write Markdown to `TASKS/<project>/<name>.md` (`GENERAL` | `Work` | `Personal` |
`SELF`; top-level = GENERAL). The supervisor picks it up.

```markdown
# Task: Short title
Status: Pending
Agent: admin-assistant
Priority: Medium

## Description
Clear, actionable instructions.
```

Full field reference: **`references/task-file-format.md`**.

## References (load on demand)

- **`references/voice-protocol.md`** - spoken requests: confirmation ladder,
  name resolver, reply shapes. Read for ANY voice turn.
- **`references/capability-map.md`** - GENERATED catalog of all 399 endpoints.
  Grepped, not read.
- **`references/task-file-format.md`** - every task frontmatter field.
- **`references/orchestration.md`** - verified create bodies for workflows,
  councils and ralph loops (all 4 modes).
- **`references/recipes.md`** - worked multi-step flows.
- **`references/hooks.md`** - inbound webhooks (503-gated until configured).
- **`references/sections.md`** - the remaining domains not yet split out.
- **`references/lesson-interactive.md`** - the lessons/widget authoring layer.
- Request/response shapes: `scripts/dashboard/client/src/lib/api/*.ts`; body
  TYPES in `.../lib/types/*.ts`.

## Gotchas (verified the hard way)

- **Task per-item routes need `by-name/<project>/<name>.md`.** Orchestration
  routes use the short `/:id` instead, never `by-name/`.
- **Creating is not running.** Registering a workspace, thread, workflow,
  council or ralph loop is cheap; they only spend on an explicit `start` /
  `approve` / fire. Keep create and delete separate from start.
- **Council needs a panel:** `>=1` seat `{label, persona}`; `question` +
  `rounds` alone gives a `400`.
- **Ralph always requires** `name`, `directory` (real dir), `agent`
  (`pi`|`claude`|`generic`), `maxIterations`, `mode`; per mode `prd` ->
  `prdContent`, `gan` -> `prdContent` + `criticEnabled:true`, `evolve` ->
  `evolveContent` with `## Goal`, `goal` -> `goalContent` with `## Goal` **and**
  `## Success Criteria` (+ `judge:true`).
- **`DELETE /api/ralph-loops/<id>` leaves the PRD, progress and code** - it
  removes the config and log only. Say what survives.
- **Hooks are 503-gated** until `enabled` + `token` are set, even on localhost.
- **Memory search needs an index.** `GET /api/memory/sync/status` -> if
  `filesIndexed` is 0 every search returns empty; `indexRoot` says which
  directory is indexed.

## Keeping the map fresh

`capability-map.md` is generated from the code. After changing API routes:

```bash
node .pi/skills/exsecai-operate/scripts/gen-capability-map.mjs
node .pi/skills/exsecai-operate/scripts/gen-capability-map.mjs --check   # exits non-zero on drift
```

It was 45 endpoints and 14 days stale when the `--check` gate was added, and it
had documented an endpoint (`/api/commitments`) whose route no longer existed.
