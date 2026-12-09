# scripts/supervisor/ -- Child DOX

## Purpose

- Turns one TASKS/*.md file into an executed, evaluated agent session: config (task-config.js)
  -> context (bootstrap-context.js) -> Pi SDK session (subagent.js) -> deliverables and
  result.json (task-output.js) -> optional evaluation (task-evaluation.js).
- Every finished run is reported to the owner's chat: `supervisor.js#processTask` is the ONE
  EXIT; it reads back THIS run's `result.json` (`report-run.js#readFreshResult`) and fires
  `post-task` -> `report-to-chat`: the record is written to `TASKS/.run-outbox/<id>.json`
  (`core/run-outbox.js`) and `/api/fleet/task-finished` is rung with no body. The dashboard
  delivers from that folder (on the bell, and at boot), so a down dashboard makes a report late.
- An `Agent Wake:` task (`agent-wake-run.js`) validates its pack FIRST (`processTask`: validate -> budget -> run): a
  broken pack ends the task Failed with a result that reaches chat, before any model or budget.
- Also hosts hierarchical planning (task-planning.js), multi-agent patterns (multi-agent.js),
  and the Ralph-driving workflow engine (workflow-*.js + gate-evaluator.js).
- ONE workflow engine: `workflow-graph-runner.js` is the only runner,
  `scripts/automation/src/run/execute.ts` the only executor. Surviving files: `workflow-state.js`
  (file format), `workflow-utils.js`, `workflow-fsm.js`, `workflow-generator.js`,
  `workflow-steering.js`, `workflow-branch-launcher.js`, `gate-evaluator.js`.
- factory-context.js + factory-pipeline.js: the chat "Factory" pipeline (`getAdvSetting(key, dflt, settings?)`:
  a request path passes settings read once via `readAdvSettingsAsync`); task-factory-steps.js,
  task-prompt.js: a task's pre-session steps and user prompt.

## Ownership

- Owns: task lifecycle glue (task-config, task-output, task-queue PriorityTaskQueue,
  task-chain, task-state, task-roots), planning, subagent spawn + SubagentRegistry
  (subagent.js), report-run.js, task-evaluation.js, the workflow stack, hooks.js
  (pre-run/post-task/post-run), execution-trace.js (one envelope for `trace.jsonl` and live
  loggers), checkpoint.js, self-evolution.js, app-index.js, roots.js, the automation host
  (automation-*.js), and shared-agent-tools.js (the custom tool set for every Pi session).
- Does NOT own: scripts/core/ primitives (imported here, never the reverse), or HTTP routes
  (scripts/dashboard/server/). This folder has no HTTP surface.

## Local Contracts

- ESM only. Files may import `../core/xxx.js`; the reverse is forbidden. New modules needing
  top-level paths take dirs/settings as params (task-config/task-output pattern), never
  import supervisor.js.
- Never import `@mariozechner/pi-coding-agent` directly; use `../core/pi-sdk-adapter.js`.
- `roots.js#supervisorArgv(extraArgs)` is the ONE definition of how supervisor.js is launched
  (includes an absolute `file://` tsx loader); every spawn site uses it and passes
  `env.EXSECAI_DATA_DIR`. Never rebuild the supervisor path from a data root.
- Zero `process.cwd()` in supervisor.js and subagent.js; `TASKS/MEMORY/AGENTS/CONFIG` from
  `DATA_ROOT`, `.pi/` infra and skills from `CODE_ROOT`.
- `session_start` names the run's Pi session file; resolve it via
  `core/jsonl.js#findRunSessionFile`.
- Every model resolves through `core/model-catalog.js#resolveConfiguredModel`; a set model the
  registry lacks THROWS.
- Subagent model override: `subagent.js#resolveSubagentModel` (one rule for both spawners);
  the parent model is a getter, `getParentModel`, read at spawn time.
- `spawnSubagent` REQUIRES `roots: { workDir, dataRoot }`; it writes the ledger itself (do not
  re-inject ledger writers); dispose with `await disposeAgentSession(session)`, never a bare
  `session.dispose()`. It is the single spawn primitive, injected (not imported) elsewhere.
- `SubagentRegistry.save()` MERGES and `load()` RECONCILES by pid; not atomic across
  processes: do not key a decision on that file.
- `app-index.js` is the SINGLE definition site for "what app entities exist and where";
  per-kind readers reuse existing readers; one broken kind never takes out the index.
- `app_index`: a capped list ALWAYS prints "Showing N of M". `kind=workspace id=X` is a card
  (links both ways, parent/child folders, entry files, context.md head, AGENTS.md rules chain);
  the workspace rules themselves live in `core/workspace-map.js`.
- `bootstrap-context.js`: whole-block budget (`context_budget_chars`), dropped files NAMED;
  `DEFAULT_CONTEXT_PROFILES` re-exported from `core/default-settings.js`, never restated.
- `factory-pipeline.js#multiAgentSection / planSection / checkpointSection` are the one
  wording; never write those headings anywhere else.
- **`uses` is a contract the runtime keeps**: `automation-capabilities.js#enforceDeclaredActions`
  refuses anything outside it, live and preview, fail-closed. `actionFor` maps a call to a name;
  a new capability adds a wrapper, never a second rule.
- `loadAutomation` takes `makeCaps(definition)` and a REQUIRED `nodeEnv`
  (`automation-node-env.js#createNodeEnv`). Effective `uses` = graph `uses` + `derivedActions`.
- `Type: automation` resolves to exactly one of `WORKFLOWS/<n>/workflow.json`,
  `AUTOMATIONS/<n>.ts`, `AUTOMATIONS/<n>/graph.json`; else refused naming every path.
- A `step` with no body is refused at load; a config agent step that also exports a body is
  refused; a typed node with a body in `bodies.ts` is refused.
- New automation path helpers go in `core/automation-paths.js`; names pass `assertAutomationName`.
- `AUTOMATIONS/` resolves in two sites (`resolveAutomationsDir`,
  `workspace-context.js#automationsDir`); `test/automation-module-loader.test.js` guards drift.
- Import is cache-busted on mtime (`importFresh`); `findUnreachable` is enforced in the loader.
- Capabilities are built PER RUN; `createAutomationCapabilities` takes ONE `stableDir` and
  THROWS without a `dataRoot`.
- `file` containment is `core/safe-path.js#resolveWithin`; the bound is DATA_ROOT, never
  CODE_ROOT. `read` throws on a missing file. `write` is atomic.
- `notify`: only a send spends the key; do not write a second sender. `ask` never throws for a
  channel condition. `state` is JSON; an unparseable file THROWS.
- `llm` is one model turn: `tools: []` AND `sharedTools: false`, model via
  `resolveDefaultModel`, cost banked every `turn_end` via `updateDailyCost(cost, memoryDir)`.
  `choose` returns a member of `choices` or throws (first line only).
- `agent`: `access` REQUIRED (`read-only`|`full`); completion is `agent_end`, never `prompt()`
  resolving; a supervisor must exit (dispose + `releaseShared`). Adding a harness =
  one backend + entries in `core/agent-harness.js` and `core/agent-access.js` (drift-tested).
- `automation-retry.js` is FAIL-CLOSED; a new capability is refused until decided.
- `onRunSuccess` callbacks run ONLY after `execute` returned; previews never run them.
- Plan-hash arming: `runAutomationTask` compares `automation-plan-hash.js#planHash(name)` with
  `Approved Plan:`; absent or different fails the task. Preview never checks it.
- Plan runs no body (planning caps THROW); preview reads real, captures writes.
  `PREVIEW_READ_COMMANDS` is FAIL-CLOSED; the preview sink is never given a `writesDir`.
- Pins (`automation-pins.js`) are PREVIEW-ONLY; that module must not import TypeScript.
- The trigger event id comes from `automation-event.js#buildTriggerEvent`; never a clock or
  random; an unreadable event file THROWS.
- At-most-once records live in the STABLE dir; one record directory per run.
- `gate-evaluator.js#resolveGateModel` is the ONE judge-model rule; a BRANCH's model is a
  different resolution. Reuse `extractJson` for any new structured-output path.
- "Verdict fail" and "no verdict" stay distinguishable (`error: 'parse'|'timeout'|'spawn'`).
- The project root must reach the gate evaluator and verify spawn
  (`test/workflow-project-root.test.js`).
- Every terminal phase state carries `stoppedBy`; a new exit without it fails
  `test/workflow-stopped-by.test.js`.
- `gate.verify.cmd` runs first, split on whitespace, no shell; an unspawnable or timed-out
  verifier FAILS the gate.
- A branch `PROMPT.md` is adopted only if it validates (`resolveBranchPrompt`), prd/gan only.
- `resolveBranchIdentity()` is the ONE reader of how a branch runs, on create AND restart.
- Branch mode: absent means `'prd'`; vocabulary lives ONCE in `workflow-utils.js`.
- Gate remediation lands in the file the branch's engine re-reads
  (`gateRemediationChannel`); never use `resetLoop()` there; appended stories carry a checkbox
  and blockquote model text.
- `workflow-fsm.js` is the ONLY place transition tables live; `transition()` throws.
- `steering.md` advertises only `HALT` and `SKIP_PHASE`.
- The budget is never silent: one effective ceiling resolved at run start and logged.
- Gate cost comes from Pi's session file; a failed cost read never changes a verdict.
- `updateDailyCost(usd, memoryDir)` takes BOTH arguments.
- Task `Domain:` playbook: `task-config.js#getDomainPlaybookSection`; segment rule is
  `core/expert-profile.js#isPlainSegment`, no second copy.
- Roles load via `core/agent-role.js#loadAgentRole`; frontmatter never reaches a prompt.
- Insight `agent` field null = UNATTRIBUTED; `buildInsightBlock` omits a blank name. Chat is
  deliberately unattributed.
- Insight pruning needs `self_evolution.prune_enabled === true`.
- `task-state.js` layout is binding: flat `_output/` holds `STATE.md` + `runs.jsonl`; no state
  file name may look like a date; the agent writes STATE.md into ITS RUN DIR.
- shared-agent-tools.js: WhatsApp read tools ABSENT unless `whatsapp_tools.read_enabled` is
  exactly `true`; `whatsapp_send` gated separately on `send_enabled`, `confirm` defaults FALSE,
  guards live on the route. Tools take an injected `spawnSubagentFn`. Capability tools only
  with `capabilityTools: true`; `chat_control` only with `chatId`.
- A `Workspace:` task needs `Access:`; both read from the HEADER only
  (`parse-task.js#parseHeaderField`); the same key lower in the file FAILS the run.

## Work Guidance

Global conventions live in the root `AGENTS.md`; follow those, do not duplicate them here.

- `_projectRoot` in `executePhase` looks unused; it is not.
- `acquireFileLock` has no queue; a reader can starve a writer.
- `automation-module.js` statically imports TypeScript; never import it from the dashboard.

## Verification

Run from repo root:

```
node --import tsx/esm --test test/*.test.js
```

- Scoped: `npm test -- test/<file>.test.js` (`gate-evaluator`, `workflow-*`, `task-*`,
  `automation-*`, `subagent-*`, `self-evolution*`, `report-run`, `app-index*`).
- Gate retry, live: `node test/manual/gate-retry-acceptance.mjs --model haiku` (real cost).
- Automation fire, live: `node --import tsx/esm test/manual/live-automation-fire.mjs`.
- Examples, live: `node --import tsx/esm test/manual/live-example-automations.mjs`.
- File capability, live: `node --import tsx/esm test/manual/live-file-capability.mjs`.

## Child DOX Index

No child folders; not indexed.

## Detail

Full text: `docs/architecture/dox/scripts-supervisor.md` (binding). It covers:
- run report, legacy engine removal, budget, gate cost
- app-index, bootstrap budget, roots and spawn argv
- automation host: nodeEnv, run folders, tables, publish, http, retry, co-builder, plan
  hash, preview, pins, dispatch, loader shims, each capability with incidents and live proofs
- model resolution, spawnSubagent, SubagentRegistry
- gate evaluator, stoppedBy, verify, branch prompt/identity/modes, remediation, FSM, steering
- Domain playbook, agent roles, insights, tool gates, Workspace tasks
- full test list, live scripts
