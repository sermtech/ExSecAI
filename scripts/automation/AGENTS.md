# scripts/automation -- Child DOX

## Purpose

- The automation graph engine: a graph model, an executor, a durable run record, a live
  control plane, and the two translators that turn the host's `workflow.json` into something
  this can run.
- The fold: this subtree and `scripts/supervisor/workflow-*.js` become ONE engine. A Ralph
  branch is a `step` body behind the `loopService` interface; a phase is a `subgraph`.

## Ownership

- `src/graph/` -- schema (9 closed node kinds; edges are records with ports), execution
  contracts (`TriggerSpec`, `TriggerEvent`, `Ctx`, body types), authoring helpers, `define.ts`
  (module contract), `graph-file.ts` (the `graph.json` FILE FORMAT), `codegen`/`from-n8n`/
  `roundtrip` as test infrastructure.
- `src/nodes/` -- typed, config-declared nodes: `node.type` names a behaviour, the HOST builds
  the body from `config`. Pure modules `template.ts`, `json-answer.ts`, `conditions.ts`;
  `node-type.ts` + `registry.ts`; `types/` (one file per type), `builtin.ts`, `catalog.ts`,
  `model-answer.ts`, `paths.ts`.
- `src/automations/` -- shipped TEMPLATES in two forms (`<name>.declared.ts` MODULE form;
  `<name>/graph.json` + `bodies.ts` SPLIT form), typechecked here, copied into a data root by
  `scripts/new-automation.js`.
- `src/run/execute.ts` -- the ONE executor, for automations and host workflows; must stay an
  importable LIBRARY. `node-outputs.ts` (what each node emitted), `run-record.ts` (durable run
  state; records, never decides), `controller.ts` (abort, pause/resume/skip per node),
  `node-context.ts#currentNodeKey()`.
- `src/host/` -- `compile-workflow.ts` (`workflow.json` -> `Graph`), `ralph-body.ts` (workflow
  BRANCH as a step body), `agent-body.ts` (config-declared agent step), `gate-body.ts`
  (workflow GATE as a step body).
- `schema/automation-graph.schema.json` (JSON Schema mirror), `schema/node-catalog.json`
  (generated).
- `.references/workflows-export/` -- the corpus tests read,
  never `<DATA_ROOT>`.

## Local Contracts

- **This subtree does not import from the rest of `scripts/`.** Host contracts are derived by
  reading host files and CITED in comments; reading is required, importing is not permitted.
  It is a LIBRARY that must run from the second process (`supervisor.js`).
  - Citations naming `workflow-orchestrator.js` are HISTORICAL ("the engine this replaced").
- Stricter TypeScript: `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`, `.ts`
  import extensions; own `tsconfig.json`, EXCLUDED from the root typecheck.
- Never resolve a fixture or output path from `process.cwd()`; use `import.meta.dirname`.
- `NODE_KINDS` and `EDGE_KINDS` exist AS DATA; types derive from them.
- `authoring.ts` and `graph/library.ts` are the only home for a shared template helper (a
  template may import from `../graph/` only). Library functions are MOVED in, never copied;
  a new engine file goes in BOTH shims (`automation-module.js#ensureAutomationScaffold`,
  `check-automation-bodies.js`).
- Every shape in `schema.ts` is justified by a count over real workflows.
- Adding a node type = one file in `types/` + one line in `builtin.ts` (declare `settings`,
  `kinds`, `actions()`, `build()`, `starter()`), then regenerate the catalog:
  `node --import tsx/esm scripts/gen-node-catalog.js` (`test/node-catalog.test.ts` fails when
  stale). Same for a new condition operator, reference root or filter.
- Read templated settings through `scopeWith(ctx, env, ...)`; never import a filesystem in a node.
- Everything knowable from the file is refused at load by `graphProblems` (unknown type or
  setting, non-ancestor `{{ node }}` reference, `{{ item }}` outside a loop, absolute or `..`
  paths, typed node in a subgraph). Ancestry rule: `run/execute.ts#graphAncestry`.
- `derivedActions` (type `actions()` + `file:read` for `file "x"` templates) is unioned into
  `uses` BEFORE `makeCaps`.
- A branch body returns a port OR `{ port, output }`; an untaken side ends `blocked`.
- Every ledger and seen-set write goes through `NodeEnv.updateState`; never read-then-write
  `caps.state` from a node.
- `google` writes are at-most-once via `once.<nodeId>`; a new google-all command must be in
  `GOOGLE_WRITE_COMMANDS`, the preview read allowlist, or `NOT_NODES`
  (`test/automation-action-nodes.test.js`). `batch`/`authorize` are refused.
- Node file paths are confined to the automation or run folder (`nodes/paths.ts`); `file` may
  not write `graph.json`, `layout.json` or any `.ts`. A leading `/` is DATA-ROOT-relative and
  READ-ONLY; dot segments and a top `ssl/` are refused.
- `FILTER_ARITY` in `template.ts` is the one filter list; filter arguments are literals.
- `TABLE_NAME_RE` (`define.ts`) is mirrored in `core/automation-paths.js`, drift-tested.
- `http`: permissions `http:<host>` / `http-write:<host>`; scheme and host must be literal;
  `authorization` refused in `headers` (use `credential`). Which nodes may retry is a HOST rule.
- `graph/placeholders.ts#graphPlaceholders` is the ONE finder of `CHANGE-ME` values.
- `edgeRunKey` (`<from>><to>#<kind>:<port>:<inputPort>`) is built the same in the client's
  `flow-graph.ts#edgeRunKey` (pinned).
- `new-only` records keys only through `onRunSuccess`.
- A template MUST declare `const ID = '<its own file name>';` for `defineAutomation` and
  `workflow`. A NAME MAY HOLD ONE TEMPLATE (`listTemplates` throws on both forms).
- A template imports the engine by relative path; `new-automation.js` rewrites to
  `./engine.ts` and VERIFIES both rewrites.
- A write template: its destructive twin must be ABSENT from `uses`, and its cursor is written
  by the node that performed the write.
- `node-outputs.json` is written by the EXECUTOR on every ending including the fatal path;
  values are snapshotted and bounded, every loss named in the value.
- `skipped` (operator decision, terminal) and `blocked` (nothing reached it) are different.
- `skip(id)` kills outbound edges; `skip(id, {propagate:true})` fires them (`SKIP_PHASE`).
- `interrupt(nodeId)` stops ONE node and is a node failure; `abort()` stops the run.
  `interrupt` releases a paused waiter.
- Pause gates a node BEFORE it runs; it does not interrupt a running one.
- A rejection spends a retry; an interior failure does not.
- A control error is never a node failure and never routed down an `error` edge.
- A gate has THREE outcomes: pass, REJECTION (`GateRejection`, retry spent), OUTAGE (aborts
  the run, spends and writes nothing).
- A gate retry must write remediation into the channel that mode's engine reads; the final
  rejection writes none. A gate body instance belongs to ONE run (counter in factory closure).
- **`uses` is enforced by the HOST**: omitted = empty = permits nothing. `declaredActions` is
  the one reader. Vocabulary: `NAMESPACED_CAPABILITIES` / `BARE_CAPABILITIES` in `define.ts`.
  `CLOSED_ACTIONS` (`file` only) refused at DEFINE time; malformed entries refused at define.
  `file:read` and `file:write` are two permissions; the name never carries the path.
  `agent:<harness>` names the harness, not the tier; `llm:<backend>` names the backend.
- An agent is a `step` plus a `model` attachment, not a tenth kind. `AGENT_ACCESS_TIERS`
  mirrors `core/agent-access.js` (drift-tested). v1 refuses `using: { tool: [...] }`.
- A capability is an ARGUMENT, never module state: `build(caps)` once per run.
- `findUnreachable` follows `main` AND `error` edges.
- Two forms, one engine. `serialiseGraphFile` is the writer beside the parser; an unmodified
  save is a NO-OP DIFF. `port: 0` is omitted only when the source has a single output.
- The document is a `Graph` plus `uses`, not a wrapper. The MODULE form is not deprecated.
- `configSchema` describes node settings (`CONFIG_DESCRIPTOR_FIELDS`); mirrors in the JSON
  Schema and the client's `FLOW_CONFIG_DESCRIPTOR_FIELDS`, drift-tested.
- `type` is behaviour, `kind` structure; the parser accepts any well-formed name, the host
  loader refuses unknown ones.
- JSON Schema is a MIRROR guarded by `test/automation-graph-schema.test.js`; no `ajv` there.
- One addressing scheme: `run-record.ts#nodeKey`, imported, never rebuilt.
- Naming: Automation / graph / `subgraph`; never "workflow" (that is `supervisor/workflow-*.js`).
- Do not add a trigger kind, a scheduler or a credential store. ASCII only; fail fast.

## Verification

| Check | Command |
|-------|---------|
| Typecheck | `npm run typecheck:automation` |
| Tests only | `npm run test:automation` |
| In the host suite | `npm test` includes `scripts/automation/test/*.test.ts` |
| Host adapter | `npx tsx --test test/workflow-graph-runner.test.js` |
| Templates copy and load | `npx tsx --test test/automation-templates.test.js` |
| Typed nodes | `npx tsx --test scripts/automation/test/conditions.test.ts scripts/automation/test/registry.test.ts scripts/automation/test/node-types.test.ts` |
| Split form | `npx tsx --test test/automation-split-form.test.js` |
| Schema drift | `npx tsx --test test/automation-graph-schema.test.js` |
| Agent steps | `npx tsx --test scripts/automation/test/agent-body.test.ts` |
| Built examples | `npx tsx --test scripts/automation/test/example-automations.test.ts` |
| The write template | `npx tsx --test scripts/automation/test/priority-inbox.test.ts` (also under `TZ=UTC`) |
| Live (manual) | `node --import tsx/esm test/manual/live-example-automations.mjs`, `node --import tsx/esm test/manual/live-file-capability.mjs` |

- Tests run against the REAL corpora; construct inputs only for branches the corpus never takes.

## Child DOX Index

None.

## Detail

Full text: `docs/architecture/dox/scripts-automation.md` (binding). It covers:
- the fold and its records; the move from `AUTOMATION/`
- every node type, filter, path rule, google/http/table/publish/code node detail
- the seven workflow templates and each shipped template's history and judgement split
- `Ctx.config`, `whenOf`, `llm`/`file` capability rationale per template
- `node-outputs.ts` bounds, run-record port, `agent-body.ts` layout
- each control-plane rule's incident and measurement
- `uses` vocabulary rationale, plan network-guarantee withdrawal
- `graph.json` serialiser rules, `configSchema`, `type` vs `kind`
- test counts, mutation checks, the retired equivalence gate
