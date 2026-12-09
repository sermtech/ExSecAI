# council -- in-process council engine

## Purpose

- in-process council engine (builder, sessions, engine, convergence, verdict, export, scheduler, store, templates). Contract, as of 2026-07-30:

## Ownership

- `council/**` -- builder, sessions, engine, convergence, verdict, export, scheduler,
  store, templates.
- The client mirrors the model/harness cascade in
  `client/src/components/council/council-cascade.ts`; if the order here changes, that
  mirror must change with it.

## Local Contracts

- **Model/harness cascade.** `council.json` carries `backend` ('pi' | 'claude-code' | null) and `model` (string | null) using the SAME field names and values as the workspace agent's chat.json (`agent-store.js`), with null meaning INHERIT -- the one addition, because councils need an inherit tier that a workspace chat does not. Resolution is `seat -> council -> settings.default_model` for the model and `seat -> council -> 'pi'` for the harness (`resolveModel`/`resolveBackend` in `council-sessions.js`). A council-level change NEVER rewrites a seat's stored fields; a pinned seat wins. GOTCHA: seats store `'claude'` while workspace agents store `'claude-code'` -- BOTH reach the same claude branch and no stored spelling is migrated. Second gotcha: an ABSENT seat backend still normalizes to `'pi'`, so only an EXPLICIT null inherits; every council written before this change therefore has pinned seats until the user picks Inherit in `SeatEditor`. The client mirrors this pure logic in `client/src/components/council/council-cascade.ts` -- if the server order changes, that mirror must change with it. The server side is `core/model-catalog.js#resolveConfiguredModel` (2026-10-17), which tests truthiness like the mirror, and a SET seat or council model the registry lacks now THROWS instead of falling to the settings default. Until then the two read `''` differently (`??` on the server), so an empty seat model silently skipped the council tier while the dashboard named the council's model. `council-store.js#normalizeModelSpec` still maps blank and whitespace-only specs to null at BOTH the seat and council tiers on write: NO empty string ever reaches disk, and `null` is the only way to say inherit.
- **Editing is refused while running** (409, `council-service.js`). Not merely conservative: the engine holds the council in memory and calls `saveCouncil` after every turn to persist cost, so a mid-run edit is a genuine lost-write race. The deliberation header's control is disabled to mirror the guard.
- **Cost.** `normalizeTurnUsage` accrues usage that lacks a cost object (turns + tokens, USD 0) -- it previously discarded the whole object, which silently lost turns and tokens on free-model runs and made the header cost chip unreachable. A turn with NO usage at all emits a loud `usage_missing` event naming the seat and the run continues.
- **The seat tool tier now reaches CLAUDE seats too** (`claudeToolsFor` in `council-sessions.js`, 2026-08-03). It used to be enforced by `toolsFor` for pi seats ONLY; on a claude seat the tier reached the MCP bridge and nothing else, so `tools: 'none'` still carried built-in Read/Write/Edit/Bash under `bypassPermissions`, and `read-only` was strictly WORSE than none -- it kept every built-in AND gained the pi bridge, whose tools include `memory_write` and `create_task`. A tier named read-only could write. Same defect class as the zero-tools verdict below, which was fixed on the pi side only. Mapping: `full` -> unrestricted with the bridge (byte-identical to before); `read-only` -> `--tools Read,Grep,Glob` and NO bridge; anything else -> `--tools ""` and no bridge. A read-only seat loses the bridge because the pi MCP surface has no read-only subset -- dropping it is the honest option, not a narrowing. THIS CHANGES BEHAVIOUR for existing councils with restricted claude seats; that is the point.
- **Verdict synthesis takes ZERO tools** (`council-verdict.js` passes `tools: []` through the additive `tools` param on `agent-bootstrap.js`). It previously booted with `createDefaultTools` including coding tools, and a stored verdict on disk shows the judge narrating tool actions instead of judging.
- **Tool tiers stay three** -- none / read-only / full (owner decision, kept deliberately simple). `read-only` is `[read, grep, find, ls]`; it previously omitted the read tool, so a "light" seat could find a file but not open it.
- **Optional `workspaceDir`** is ADDITIVE and omitted from council.json when null, so an unattached council serializes byte-identically (verified against all five real councils). When set: seat tool builders root there instead of the data root, Claude seats root via cwd + the MCP config, the engine's brief is prefixed with `buildAgentContextPrefix` from `agent-context.js` (the SHARED seam -- never clone it; live-assist is expected to consume it too) with NO memorySearch wired, and a missing directory is a fail-fast 400 before any backend is built. The stored brief on disk is never mutated: the service hands the engine a copy.
- **Verdict export is MANUAL ONLY** (owner decision 2026-07-29): the "Save to memory" button and the scheduler's pre-fire archive are the only callers, so verdicts do not reach memory_search unless the user asks.

## Verification

- The dashboard-server harness in the parent `../AGENTS.md` Verification section applies.

## Child DOX Index

No child AGENTS.md.
