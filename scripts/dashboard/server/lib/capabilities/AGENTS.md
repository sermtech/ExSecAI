# scripts/dashboard/server/lib/capabilities -- Chat Capability Registry

## Purpose

- One module per app feature (`council.js`, `task.js`, `prompt.js`, `ralph.js`, `workflow.js`,
  `recording.js`, `live-assist.js`, `fleet.js`, `thread.js`, `workspace.js`, `terminal.js`, `room.js`) declares
  its actions, risk tier, params schema and a job adapter. From that ONE declaration come the
  `/api/capabilities` routes, the chat agent tools, the chat cards, the single `capability-job`
  stream topic and the `exsecai` command (`scripts/exsecai.js`).
- Spec and frozen contracts: `docs/plans/2026-09-28-chat-capabilities.md` section 6.

## Ownership

- `index.js` -- `createCapabilityRegistry({ modules, api, cardStore, projectRoot, dataRoot, now })`:
  `list / invoke / getCard / confirm / cancel / started / jobTopicDescriptor`, `cardEnvelope`,
  `toolResultText`, `CapabilityError`.
- `validate.js` -- JSON-Schema subset for params (`compileParamsSchema`, `validateParams`).
- `api.js` -- `createLoopbackApi({ baseUrl, fetchImpl })`, the loopback REST helper.
- `card-store.js` -- `createCardStore({ dir })` over `<DATA_ROOT>/CAPABILITIES/cards.json`.
- `modules.js#CAPABILITY_MODULES` -- the one module list; `tools.js` -- generated agent tools.
- Feature modules are owned by their authors but bound by the contracts below.
- `scripts/exsecai.js` -- CLI client (`exsecai list`, `exsecai <capability> <action>`,
  `exsecai card|confirm|cancel <id>`); package.json `bin` entry `exsecai`.
- HTTP mapping: `../../routes/system/capabilities.js` (`capabilitiesRouter({ registry })`); boot
  wiring (module list, base URL, hub registration, mount): `../../index.js`.

## Local Contracts

- REST IS THE SOURCE OF TRUTH FOR ACTIONS: an action calls the existing route through
  `ctx.api(method, path, body)` only; never imports a service to act or reimplements a route.
- A job adapter (`job.snapshot`) READS through the same store functions routes and topics use
  (council-store, TaskService, RalphLoopService, `loadWorkflow`); never `new WorkflowService()`
  (its constructor reconciles a running workflow to `halted` on disk).
- `api` throws `LoopbackApiError` (`.status` = HTTP status) on non-2xx, returns parsed JSON, `null`
  on empty body, throws on non-JSON 2xx. Upstream 4xx keeps its status through `/invoke`; other
  action failures are 502.
- RISK TIERS: `read`/`write` run at once. `spend` NEVER runs from `invoke`: it makes a pending
  `confirm` card and only `confirm(cardId)` runs it -- unless injected `confirmRequired(caller)`
  answers false (`../general-manager.js#spendNeedsConfirmCard`: false ONLY for a General chat whose
  `agent` is `general-manager` while `gm_confirm_cards` is not `true`); a null caller gets a card.
- `confirm` claims the card (state `running`) BEFORE its first await, so two taps spend once.
- Confirm cards expire 30 min after creation, lazily (first read/confirm after `expiresAt` persists
  `expired`). Only `confirm` cards expire.
- `irreversible` actions are NOT exposed in v1: such a module is REFUSED at registration.
- CLIENT ACTIONS: a `clientAction` capability answers `start`/`open` with a `client_action` card and
  runs nothing server-side; the browser reports `POST /cards/:id/started { jobId }` -> running `job`
  card. The record carries `clientAction {type, label}` and `describe(params)` when declared.
- REGISTRATION FAILS FAST: needs `id` (`^[a-z][a-z0-9_]*$`), `title`, `description`, >= 1 action with
  `risk`, `summary`, `run`, `params`; `describe(params)` on every `spend`; `job: { snapshot, watch }`.
- A params keyword outside the `validate.js` subset THROWS; `default` is refused; nested objects and
  non-string arrays are outside the subset.
- CARDS NEVER CARRY OUTPUT: ids, title, `describe`, approved params. Live state = job topic snapshot.
- ONE JOB TOPIC: `jobTopicDescriptor()`, name `capability-job`, param `<capability>/<id>` split on the
  FIRST slash; compute `job.snapshot(id, ctx)`, watch `job.watch(id, ctx)` (sync, absolute paths).
  Unknown capability throws.
- ENVELOPE: `cardEnvelope(card)` = `<exsecai-card>{v,id,capability,kind,title}</exsecai-card>` with
  every `<` in the JSON written as its JSON unicode escape (backslash, `u003c`); parser is `core/agent-activity.js#extractCards`
  (round-tripped by the registry test).
- `ctx` is exactly `{ api, projectRoot, dataRoot, caller }`. `caller` = chat key
  `<projectId>/<chatId>` of the invoking chat (posted by `tools.js`), else null; malformed = 400.
  Job adapters and confirmed cards run with null. It is a loopback claim, not authentication.
- ONE MODULE LIST: adding a capability = one module + one line in `modules.js`;
  `test/capability-tools.test.js` fails if a listed module does not register.
- AGENT TOOLS ARE GENERATED AND OPT-IN: one tool per module (`{action, params}`) POSTing
  `/api/capabilities/invoke`. Only chat surfaces get them (`ChatSessionManager({ capabilityTools:
  true })`: main chat and workspace chats; Claude lane via `pi-mcp-config-chat.json`,
  `--capability-tools`). Tasks, threads, automation steps and council seats never do. The same flag
  adds `show_ui` (`../show-ui-tool.js`, not a capability module).
- THE CLI IS A CLIENT: calls the running dashboard's `/api/capabilities` only, no disk access, no
  copy of any rule; turns `key=value` into typed params from `list`'s schema; posts `origin: 'cli'`.
  Exit: 0 ran, 1 rejected or card failed, 2 usage, 3 dashboard unreachable, 4 card pending.
- Card title: optional `title(params)` capped at 120 chars, else `"<Title>: <action>"`. Card
  timestamps are milliseconds.
- PROGRESS: job card prints `label: done / total`; `done`/`total` must be in the unit the label names.
- FLEET (`fleet.js`): calls `/api/fleet` only; `overview`/`read` (read), `message`/`new_chat`/`show`
  (write). Handles `<kind>/<projectId>/<chatId>` and `<kind>/<projectId>`. Caller is passed as
  `exclude`/`from` (GM never lists or messages itself). `show` needs `ctx.caller` (else 400). No job:
  `job.snapshot` throws, `job.watch` is `[]`. `message` says "Queued for ...", never "delivered".
- FLEET SUBSCRIPTIONS: `subscribe {task, worker, hours?}`/`unsubscribe {task}` (write),
  `subscriptions` (read) over `/api/fleet/subscriptions`; `hours` defaults to 24 here.
- THREAD (`thread.js`): `delegate`/`steer` (write), `status` (read) over
  `/api/workspaces/:id/threads`; handle `thread/<workspaceId>/<threadId>`; no harness param, NO `stop`.
- WORKSPACE (`workspace.js`): `list` (read), `create`/`remove` (write) over `/api/workspaces`; handle
  `workspace/<id>`. `create` sends `mustExist: true`; drive roots and registered folders refused.
  `remove` only unregisters, never deletes a file.
- TERMINAL (`terminal.js`): `list`/`read` (read), `create`/`send`/`restart`/`close` (write) over
  `/api/terminal`; handle `terminal/<workspaceId|general>/<id>`. `create` stamps
  `createdBy = ctx.caller`; `send`/`restart`/`close` ALWAYS post `caller` (route refuses null with
  403 `no_caller`); a route `notice` goes FIRST in the text. `read` is the full rendered screen.
- KNOWN GAPS (v1): `prompt.run` is a READ; live assist has no server-side stop; a recording has no
  `failed` state.
- ROOM (`room.js`): `list`/`read` (read), `open` (write), `post`/`deliberate`/`close` (spend) over `/api/rooms`; `post` states its speaker in `as`; no job card, replies land in the room.
- Card store has no clock (`at` from the registry's `now`); corrupt `cards.json` throws; never pruned.

## Work Guidance

- A chat key is NOT proof a human is watching: a `[Fleet update]` turn carries one too.
- `caller` gating is a policy switch, not a security boundary (`POST /cards/:id/confirm` is open).

## Verification

- `npx tsx --test test/capabilities-registry.test.js test/capabilities-validate.test.js test/capabilities-route.test.js`
  (fake modules on a throwaway root; the route test runs over real HTTP on port 0).
- Per module: `test/capability-{council,prompt,task,ralph,workflow,recording,live-assist,fleet,thread,workspace,terminal}.test.js`
  (real routers on a throwaway root; spend actions only against a recording fake).
- Tools and opt-in: `test/capability-tools.test.js`.
- CLI: `npx tsx --test test/exsecai-cli.test.js` (real router and registry, fake module, port 0).
- Data-root gates for `CAPABILITIES`: `test/app-map-coverage.test.js`,
  `test/data-root-item-drift.test.js`, `test/ensure-workspace.test.js`.
- GM confirm policy: `test/general-manager.test.js`.

## Child DOX Index

- None.

## Detail

`docs/architecture/dox/scripts-dashboard-server-lib-capabilities.md` (BINDING) covers:
- full risk-tier and GM confirm-card policy with rationale and owner decisions
- the loopback API error semantics and job-adapter read rule in full
- fleet `show`, `overview` format, subscriptions (`../trigger-subscriptions.js`)
- thread, workspace and terminal module rules with plan references
- CLI exit-code rationale; known v1 gaps in detail
