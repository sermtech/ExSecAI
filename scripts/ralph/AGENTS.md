## Purpose

The Ralph autonomous coding loop engine: runs any AI coding agent in a loop with fresh context per
iteration, persisting state through Markdown spec files (PRD/evolve/goal/gan/workspace) and a
progress log. Five modes, one CLI entry point:

- `ralph.ts` -- CLI entry + PRD mode (default): `### US-XXX:` stories with `- [ ]` checkboxes, one
  story per iteration until all are checked.
- `evolve-loop.ts` -- ratchet mode: external evaluator scores each iteration; no improvement reverts
  to the last-best git tag.
- `gan-loop.ts` -- PRD mode + read-only critic (`critic.ts`, JSON verdict per story); failing verdicts
  reopen checkboxes. `planner.ts` decomposes checkbox-less stories first.
- `goal-loop.ts` -- open-ended `## Goal` / `## Success Criteria` spec; completion = evaluator > LLM
  judge > agent `<goal>DONE</goal>`.
- `workspace-loop.ts` -- living task list (todo -> planned -> in-progress -> review -> done) with
  plan-before-execute and a human review queue; the only mode that defaults `--no-git`.

## Ownership

- Owns CLI parsing, spec parsing, prompt assembly, agent dispatch, git checkpointing, stuck/blocked
  detection, and the templates `PROMPT.md`, `EVOLVE-PROMPT.md`, `GAN-PROMPT.md`, `GOAL-PROMPT.md`,
  `PLANNER-PROMPT.md`, `CRITIC-PROMPT.md`, `WORKSPACE-PROMPT.md`, `RALPH-GUIDE.md`.
- Does NOT own the loop registry: thin pointers at `CONFIG/ralph-loops/<id>.json` (written directly by
  `evolve-loop.ts`; other modes via `scripts/dashboard/server/lib/ralph-loop-service.js`).
- Does NOT own project content: spec, `progress.md`, `steering.md`, `guardrails.md` and state JSON
  (`ralph-state.json`, `evolve-state.json`, `goal-state.json`, `critic-state.json`) live under
  `RALPH/<project>/`.
- Sibling modules: `ralph-state.ts` (3-strike tracking, PRD + GAN), `overrides.ts` (GAN critic
  override precedence: steering.md `## Critic Overrides` + PRD `Critic: skip` + `.gan-skip-critic`),
  `llm-judge.ts` (judge/verifier prompts + CRITERION/VERDICT parser), `progress-memory.ts` (pure
  memory leaf; `RUNNER_ARTIFACT_PATTERNS` / `isRunnerArtifact`, `extractHeadingBlock`,
  `extractLatestHandoff`, `buildProgressMemory`), `devin-memory.ts` (`--devin` leaf, fs only),
  `launchers.ts` (start.bat / stop.bat), `runtime.ts` (`RalphRuntime`).

## PRD-mode progress memory (2026-08-06)

- PRD/GAN inject `{{PROGRESS}}` via `buildProgressMemory(progressContent)`: verbatim under a
  4000-char cap, else `## Codebase Patterns` + latest `### Handoff` + a capped tail.
- Nothing depends on the handoff existing; the tail is the reliable carry-forward.
- Goal mode keeps its own 3000-char tail + handoff path.
- guardrails.md (branch->workflow->system, PROMPT.md step 8) is the durable cross-run lesson channel.

## Local Contracts

- Code/data split: `PROJECT_ROOT` (`SCRIPT_DIR/../..`) is CODE_ROOT, ONLY for repo assets. Instance
  data (`CONFIG/advanced-settings.json`, `CONFIG/global-guardrails.md`, `CONFIG/ralph-loops`,
  `TASKS/PROMPTS`, `AGENTS`, `MEMORY` profiles) MUST come from
  `DATA_ROOT = resolveDataRoot({ codeRoot: PROJECT_ROOT })`. `resolveItemReferences(item, dataRoot,
  codeRoot)` keeps both explicit. The dashboard spawn passes `env.EXSECAI_DATA_DIR = <dataRoot>`.
- Run via `tsx`, no build step:
  `npx tsx scripts/ralph/ralph.ts --prd|--evolve|--gan|--goal|--workspace <path> [options]`.
  `isDirectRun` gates the CLI so the module is importable for tests.
- Mode flags are exclusive (`parseArgs()` exits on more than one); each mode has a default template
  unless `--prompt` overrides it.
- Agent seam `AgentAdapter` (`ralph.ts`: `name`, `isAvailable()`, `execute(options)`): `PiAdapter`
  (temp `.ralph-pi-runner.mjs`, deleted after run), `ClaudeAdapter`
  (`claude -p --dangerously-skip-permissions`), `GenericAdapter` (stdin; `--generic-cmd` is split on
  whitespace with no shell quoting -- pass a script path).
- GAN uses a separate seam `RalphRuntime` (`runtime.ts`: `PiRuntime` / `ClaudeCodeRuntime`,
  `--runtime pi|claude-code`), not a subtype of `AgentAdapter`.
- CRLF: `parsePrd()` normalizes `\r\n|\r` first; `critic.ts#splitPrdLines()` and GAN story slicing do
  it independently. Any new PRD line-parser must normalize too.
- `runRalphLoop()` errors before iteration 1 on `#### US-` and on stories with zero checkboxes.
- Goal completion precedence (`goal-loop.ts#decideCompletion()`): evaluator (`## Verification`) >
  judge (`--judge`) > `<goal>DONE</goal>`; `agentClaimedDone()` decides only when neither exists.
- Only evolve has a hard ratchet (`git reset --hard <last-best-tag>` when score does not exceed
  `state.bestScore`); other modes retry or reopen checkboxes.
- Three-strike blocking (`ralph-state.ts`, `MAX_FAILURES = 3`): blocked stories skipped by
  `findNextStory()`; all blocked = STUCK (PRD/GAN: stdout + `process.exit(1)`; evolve/goal: `STUCK`
  sentinel file + status).
- `PiAdapter` and `PiRuntime` each generate a near-identical runner (known, not deduped).
- PER-STORY MODEL/HARNESS (PRD, GAN): story `Model:`/`Harness:` > `## Defaults` > CLI; ONE resolver
  `resolveStoryRuntime`; model and harness resolve INDEPENDENTLY; anchored at line start like
  `Review:`. `normalizeHarness`: `pi|claude|generic`, `claude-code` = `claude`, unknown THROWS. GAN
  (`ganRuntimeName`) REFUSES `generic`. All stories resolve at start-up. `RalphConfig.harness` absent
  = `pi`; `adapterFor()` reuses `config.agent` for the loop's own harness (test stub seam). GAN
  critic/planner are NOT covered (hardcoded `claude` CLI).
- PRD `Review: llm-judge`: runs when a story's boxes all become ticked (last story included);
  `buildVerifyPrompt` (criteria only, NEVER worker output) via `adapterFor(harness)`,
  `toolMode: "read-only"`, `parseCriterionJudgeResponse`, fail-closed. FAIL reopens boxes
  (`reopenStoryCheckboxes`), records a failure, appends `### Judge verdict` to progress.md. Runs on
  the `judge` role runtime.
- `directiveErrors` (`ralph.ts`, pure): a `Review:`/`Model:`/`Harness:`/`Critic:` written as a
  checkbox, or any `Review:` other than `llm-judge`; `runRalphLoop`/`runGanLoop` exit 1 before
  iteration 1.
- `{{PRD}}` = `renderPrdForPrompt`: verbatim under `PRD_INJECT_CAP` (12,000 chars), else preamble +
  CURRENT story + pointer. Used by `buildPrompt(config, i, story)` and `buildGanGeneratorPrompt`, with
  a FUNCTION replacement (`$&` stays literal).
- Loop roles: `prdRuntime` does judging and lesson cleanup by default; a story's `Model:` does not
  move them. `resolveRoleRuntime(role)` applies `<Role>-Model:`/`-Harness:`/`-Thinking:` (`Judge`,
  `Consolidation`), resolved at start-up (bad value = exit 1).
- guardrails.md: text above the first `## Lessons...` heading is AUTHORED, never rewritten
  (`splitGuardrails`). `shortenLessons` (`consolidation` role) accepts only shorter results keeping
  the `(iter N)` tag, archives originals to `guardrails-archive.md`; its edit is not productive work.
  `renderGuardrailsForPrompt` caps lessons at `LESSONS_PROMPT_BUDGET_CHARS`.
- DEVIN MEMORY (PRD and goal only): ON BY DEFAULT on the CLI; `--classic` restores the pre-memory
  prompt (`{{DEVIN_BLOCK}}` -> ""); `--devin --classic` exits 1; `--devin` with evolve/gan/workspace
  exits 1. A config literal without the field is off.
  - `.ralph-memory/` is hidden via `.git/info/exclude` (NEVER .gitignore) and is in
    `RUNNER_ARTIFACT_PATTERNS`. `recordIteration` writes `iterations/NNNN.md` + one `INDEX.md` line;
    pi trace is RENDERED (`renderPiTrace`), not copied.
  - Handoff placeholders `{{HANDOFF_FIELDS}}` (PROMPT.md) / `{{HANDOFF_LOOKUP}}` (GOAL-PROMPT.md);
    `applyDevinBlock` appends when a template has no placeholder.
  - PRD and goal record BEFORE `gitCheckpoint`. Goal with devin needs `shortenLessons` +
    `renderGuardrailsForPrompt` via `initGoalLoop` deps (absent = throws).
  - Dashboard: `classicFlagFor` emits `--classic` only for prd/goal with `devin: false`.
- start.bat / stop.bat (`launchers.ts`): `--prd`/`--goal` only, never `--dry-run`, never in a folder
  with `ralph-loop.json`. `batQuote` REFUSES `"`. stop.bat writes `STOP`; `stop.bat now` kills only
  the `.ralph.pid` process whose command line has `ralph.ts` and the loop's own `--prd`/`--goal`.
  Every path ends in explicit `exit /b`. `--detach` relaunches via `launchDetached`.
- Portable bundle: `export-portable.sh <out.tar>` packs from the COMMITTED tree (git archive).
- Known, NOT fixed: goal mode writes `goal-state.json` AFTER the checkpoint, so `noChange` never fires.

## Work Guidance

- Still open: the small-model JUDGE experiment (S5); `spikes/probe_small_consolidation.py`.
- Global standards live in the root `AGENTS.md`; do not restate them here.
- Templates use `{{PLACEHOLDER}}` replaced in the loop's prompt builder: add a placeholder in BOTH the
  template and the builder, or it renders literally / delivers nothing.
- Optional blocks: `{{PERSONA_BLOCK}}` / `{{CONTEXT_BLOCK}}` (`--persona`, `--context-dir`) are a
  whole section or ""; bare forms `{{AGENT_PERSONA_CONTENT}}` / `{{CONTEXT_FILE_LIST}}` also exist.
  Prefer the block form. Context paths are relative to the loop directory.
- Update `RALPH-GUIDE.md` when CLI flags or mode semantics change; it is not generated.
- Keep `AgentAdapter` and `RalphRuntime` distinct; check GAN and non-GAN call sites before merging.

## Verification

- Run with the tsx ESM loader, not plain `node --test`:
  `node --import tsx/esm --test test/ralph-loop-engine.test.js test/goal-loop.test.js`
  (or the root `npm test`).
- Other files: `test/ralph-story-runtime.test.js`, `test/ralph-prd-judge.test.js`,
  `test/ralph-directive-checkbox.test.js`, `test/ralph-skill-docs-directives.test.js`,
  `test/ralph-prompt-budget.test.js`, `test/ralph-model-roles.test.js`, `test/ralph-lessons.test.js`,
  `test/ralph-devin-memory.test.js`, `test/ralph-launchers.test.js`,
  `ralph-progress-memory.test.js`, `ralph-no-progress-wiring.test.js`,
  `ralph-workflow-context.test.js`.
- No test file for `evolve-loop.ts`, `gan-loop.ts`, `critic.ts`, `planner.ts`, `overrides.ts`,
  `workspace-loop.ts`, `runtime.ts`: rely on `npx tsc -b` plus a manual run (`--dry-run`, or an
  example under `examples/`).
- `test/ralph-loop-service.test.js` covers the dashboard-side service; relevant when the
  `CONFIG/ralph-loops/*.json` pointer shape changes.

## Child DOX Index

- `examples/` -- not yet indexed: PRD templates, a GAN example, a workspace example, a sample
  progress log, two evolve projects (`evolve-simple/`, `evolve-backtest/`). No AGENTS.md yet.

## Detail

`docs/architecture/dox/scripts-ralph.md` (BINDING) covers:
- progress-memory design and goal-mode lesson
- directive-checkbox, prompt-budget and small-model specs with measurements
- lesson shortening and guardrails render numbers
- devin memory rationale and measurements (Ornith trace size, handoff copying)
- start/stop/detach rationale and manual test results
- portable bundle first install and verification
- per-test-file subtest counts and mutation checks
