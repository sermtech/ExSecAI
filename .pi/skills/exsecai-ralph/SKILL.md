---
name: exsecai-ralph
description: Create, manage, start/stop, and monitor Ralph Loops in four modes -- PRD (user stories), Evolve (ratchet/evaluator), GAN (stories + adversarial critic), and Goal (open-ended goal-seeking with a chosen completion predicate). Single entry point for all loop creation. PRD and goal loops keep the full per-iteration history on disk, searchable by later iterations, by DEFAULT ("devin" mode); `--classic` turns that off. For open-ended detached long-running work, use the globally-installed `longrun` skill instead.
tags: [ralph, loops, autonomous, prd, evolve, gan, goal, coding-agent]
user-invocable: true
---

# Ralph Loops Skill

Autonomous fresh-context-per-iteration coding loops. Nothing carries in the
context window between iterations -- state lives in files on disk.

This page is a router. Read the mode file for the mode you picked; do not read
all of them.

| I need | Read |
|---|---|
| Goal mode detail | `references/goal-mode.md` |
| Evolve mode detail | `references/evolve-mode.md` |
| PRD mode detail | `references/prd-mode.md` |
| GAN mode detail | `references/gan-mode.md` |
| Run on a local model (llama-swap) | `references/local-models.md` |
| Copyable goal harness (goal.md + evaluator + fixture) | `scripts/ralph/examples/goal-template/` |
| Lifecycle, steering, stop/resume, troubleshooting | `references/operations.md` |
| REST API / dashboard registration | `references/api.md` |
| Proven recipes before designing a loop | `references/recipes.md` |
| Deeper evolve docs | skill `exsecai-evolve` |

## Pick the mode first

| Mode | `mode` field | Best for | What decides "done" |
|------|-----------|---------|---------|
| **PRD** | `"prd"` (default) | discrete stories with checkbox criteria | checkboxes + optional LLM judge |
| **Evolve** | `"evolve"` | optimize a measurable metric; regressions auto-revert | evaluator JSON |
| **GAN** | `"gan"` | PRD stories plus an adversarial critic | critic pass/fail + checkboxes |
| **Goal** | `"goal"` | open-ended, no checkboxes | evaluator, or LLM judge, or agent self-declaration |

Decision tree:
- Discrete stories with checkbox criteria? -> **PRD** (add a critic -> **GAN**).
- A script that prints `{"passed","score","message"}`? -> **Evolve** (auto-revert)
  or **Goal** (checkpoint only, no revert).
- Open-ended, success criteria but no scoring script and no checkboxes? -> **Goal**.
- Needs to survive this session as a detached worker? -> the global `longrun` skill.

## Required file sections, by mode

| Mode | File | Required sections |
|---|---|---|
| PRD / GAN | `prd.md` (exact name) | `### US-XXX: Title [Priority: N]` stories, each with `- [ ]` boxes |
| Evolve | `evolve.md` | `## Goal` + `## Verification` |
| Goal | any name via CLI; `goal.md` via API | `## Goal` + `## Success Criteria` |

Goal mode also accepts `## Verification` **or** `## Preflight` -- never both
(declaring both throws). Optional everywhere: `## Constraints`, `## Context`.

**A goal.md heading the parser does not know is silently dropped.** It reads
exactly `Goal`, `Success Criteria`, `Verification`, `Preflight`, `Constraints`,
`Context`, `Recon` -- put an instruction under `## Planning` and the agent never
sees it, with no warning. Confirm anything load-bearing with
`--dry-run | grep <your text>`. To get a planning step, ask for `plan.md` inside
`## Context`; see `references/goal-mode.md`.

## One example per mode

```bash
# always dry-run first: prints the prompt, costs nothing
npx tsx scripts/ralph/ralph.ts --goal <dir>/goal.md --dry-run

npx tsx scripts/ralph/ralph.ts --prd    <dir>/prd.md    --max-iterations 20
npx tsx scripts/ralph/ralph.ts --evolve <dir>/evolve.md --max-iterations 20
npx tsx scripts/ralph/ralph.ts --gan    <dir>/prd.md    --max-iterations 20
npx tsx scripts/ralph/ralph.ts --goal   <dir>/goal.md   --max-iterations 8 \
  --model "llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L"
```

`--model` is `provider/modelId`, split on the FIRST slash only -- a local model id
keeping its own slash is correct. See `references/local-models.md`.

`--model` / `--agent` set the loop's default. In PRD and GAN mode a PRD can
override BOTH, per story or for the whole file, so research runs cheap and the
hard story runs on the expensive model:

```markdown
## Defaults                             <- whole PRD
Harness: claude
Model: claude-sonnet-4-6

### US-001: Research prior art [Priority: 1]
Model: claude-haiku-4-5                 <- this story only
```

Precedence is story line > `## Defaults` > CLI. The two resolve independently, so
US-001 keeps the `claude` harness it inherited.

**The provider prefix is NOT cosmetic and differs by harness.** `claude` strips
it and passes the bare id to the CLI; `pi` resolves `provider/modelId` against
its own `models.json` and ABORTS if absent (`anthropic/` is not a pi provider on
a default install); `generic` ignores the model entirely. `--dry-run` reports
this per story -- run it before trusting a `Model:` line.
Detail: `references/prd-mode.md`.

The directory must be a git repo (`git init <dir>`). A CLI run is NOT visible in
the dashboard; registering it via the API is what puts it there (`references/api.md`).

## The three-file memory system

Every mode. This is how anything survives the fresh-context reset:

| File | Role |
|---|---|
| `prd.md` / `evolve.md` / `goal.md` | the spec, re-read from disk every iteration |
| `progress.md` | append-only log; carries the `### Handoff` block to the next iteration |
| `guardrails.md` | your rules above a `## Lessons` heading (never edited), the agent's lessons below it; PRD mode shortens long lessons and injects the newest 8,000 chars (originals in `guardrails-archive.md`) |

`CONFIG/global-guardrails.md` in the data root layers above the per-project file.
Optional `steering.md` is read and cleared each iteration -- use it to redirect a
running loop instead of stopping it.

## Memory is ON by default (PRD and goal); `--classic` turns it off

Since 2026-09-27 every PRD and goal loop keeps the full story on disk and lets
later iterations search it (the owner calls this "devin" mode). Pass `--classic`
ONLY when the owner asks for the old behaviour, or for a throwaway loop where
nothing on disk is wanted. `--devin` is accepted and means the default. It keeps
the fresh context and adds:

| Added | Where | Why |
|---|---|---|
| Every iteration's full story | `.ralph-memory/iterations/NNNN.md` (on pi: its thinking, text, tool calls and results, rendered from the trace) | the story is kept, never loaded wholesale |
| One line per iteration | `.ralph-memory/INDEX.md` | the prompt shows its last 20 lines as a map |
| `### Runner record (iteration N)` | appended to `progress.md` BY THE LOOP; files listed since the iteration's start commit | survives a timeout, when the agent's own handoff is lost |
| Fixed handoff fields ending in `Look up:` | the handoff FORMAT in the template itself | the next iteration knows WHERE to search |
| Per-lesson shortening in goal mode | `guardrails.md` | replaces the "merge overlapping lines" rewrite |

```bash
npx tsx scripts/ralph/ralph.ts --prd  <dir>/prd.md  --max-iterations 20            # memory on
npx tsx scripts/ralph/ralph.ts --prd  <dir>/prd.md  --max-iterations 20 --classic  # old behaviour
```

Dashboard/API: memory is on unless the loop config says `"devin": false` (send it
in `POST /api/ralph-loops`, or `PUT /api/ralph-loops/:id {"devin": false}`), which
starts ralph with `--classic`.

What it will NOT do, so do not promise it: evolve, GAN and workspace are always
classic (`--devin` there exits 1); a custom `--prompt` template without
`{{DEVIN_BLOCK}}` gets the memory section appended at its END; a claude or
generic agent's transcript is only its printed output (pi's is rendered from
its event trace); `.ralph-memory/` is kept out of git through `.git/info/exclude`, so
it is NOT in the checkpoints -- deleting the folder loses it. `--devin` together
with `--classic` exits 1. Mechanism and tests: `scripts/ralph/AGENTS.md`.

## start.bat / stop.bat (command-line PRD and goal loops)

Every command-line start of a PRD or goal loop (not `--dry-run`) writes two files
into the loop's folder, rewritten each time so they match the flags last used:

| File | What it does |
|---|---|
| `start.bat` | removes a leftover `STOP`, sets `EXSECAI_DATA_DIR` if the run had it, opens a window titled `ralph: <folder>` and runs the same command; output shows there AND goes to `ralph-loop.log` |
| `stop.bat` | writes `STOP`: the loop finishes its current iteration (checkpointed) and exits 0 |
| `stop.bat now` | kills the loop's process tree at once, only if the PID in `.ralph.pid` is still ralph running this loop; uncommitted work stays in the folder (nothing is reverted) |

Tell the owner these exist after starting a loop from the CLI. They are hidden
from git (`.git/info/exclude`, with `.ralph.pid`, `ralph-loop.log` and `STOP`).
A dashboard-owned folder (`ralph-loop.json`) gets none: use the dashboard's
Start/Stop there. A CLI PRD/goal run does NOT register with the dashboard.
`--log <file>` is the option start.bat uses; any CLI run may pass it.

**An AGENT starting a loop from its own turn must add `--detach`.** Without it
the loop runs inside the agent's turn (blocking it for the whole run) and dies
if the agent's host kills its process tree. `--detach` relaunches the same
command through WMI (hidden window, parented to the WMI service), prints the
pid and the log path, and returns at once; the loop logs to
`<loop dir>\ralph-loop.log` and still gets start.bat / stop.bat.

## Traps that cost whole runs

1. **A goal-mode DONE claim needs evidence.** `<goal>DONE</goal>` alone is
   REFUSED. It must come with a `### Done evidence` block containing at least one
   VERIFIED line per success criterion. Tell a small model only "print the
   marker" and it will loop to `maxIterations`. Detail: `goal-mode.md`.
2. **PRD: the agent must tick `- [x]` before exiting.** Doing the work is not
   completing the story. One unticked box re-runs finished work forever. Seed
   that rule into `guardrails.md` as RULE ZERO.
3. **PRD: `Review: llm-judge` on its own line, no bullet, no checkbox, nothing
   after it; put the judged question in an ordinary `- [ ]` criterion.** Any
   other form, and `Model:` / `Harness:` / `Critic:` written as a checkbox, makes
   the engine refuse the PRD at start-up with the exact fix.
4. **PRD file must be named `prd.md`.** Exact.
5. **No `## ` headings inside code fences in a PRD** -- the parser treats them as
   section boundaries and truncates.
6. **Local model down = HTTP 000.** Check before blaming the loop.
   A per-iteration TIMEOUT also costs the `### Handoff` block -- the agent is
   killed before it writes one, so the next iteration starts semi-blind on a
   raw tail (with memory on -- the default -- the loop's own runner record and the saved
   transcript still reach it). Err high on `--timeout` (default 60 min); a hung loop still dies
   at STUCK after ~5 iterations, not 50.
7. **A mute evaluator looks exactly like no solution.** The loop reads ONE json
   line from your verification command; `PASS`, a traceback or silence all score
   0. Measured: the same goal took 1 iteration with the json line and 3 (capped,
   never detected) with `print("PASS")`. Test the evaluator BEFORE the loop, and
   make the score a COUNT so the stall detector can see progress. Template:
   `scripts/ralph/examples/goal-template/`.

Full rules and post-mortems: `references/prd-mode.md`, `references/operations.md`.

## Recipe check -- do this BEFORE creating a loop

When the user brings a goal, PRD, plan, or prompt to turn into a loop, FIRST
consult the recipe library at `references/recipes.md` -- a curated set of proven,
transferable recipes, each with a concrete DONE gate: goal-mode/longrun recipes
(R01-R12), PRD-mode project skeletons (P01-P12), 22 real-life DOMAIN recipes
(D01-D22: writing, book, video, podcast, offer/sales/launch, pro-se legal,
EBM/differential medical, financial analysis, children's curriculum, resume,
real estate, more), and 17 CHILDREN'S GAME-PRODUCTION recipes (G01-G17: toddler
-> high school; each has a /smart-crawler patchright SOTA-research step and a
mandatory child-safety + real-child-playtest gate). Deeper sourced framework
material + original-source URLs are in `references/recipe-source-material.md`.

1. Read `references/recipes.md` and match the user's stated intention against
   each recipe's `Matches intent` line.
2. If a recipe fits, propose concrete improvements to the user's goal drawn from
   the best-matching recipe -- ABOVE ALL its DONE gate (the completion predicate),
   which users most often leave vague or missing -- plus the right engine (goal
   vs longrun) and predicate class.
3. Present the suggestion and WAIT for the user's approval before creating or
   registering any loop. Do not silently rewrite the user's goal.
4. If no recipe matches, say so in one line and proceed with normal loop creation.

A goal with no checkable stop condition is not ready to run; supplying one from a
matching recipe is the single highest-value improvement you can offer. The
goal-mode recipe prompts are adopted from loopy (Forward Future, MIT) -- prompts
only, no receipt/debrief/audit tooling. For the legal / medical / financial
domain recipes (D11-D16), you MUST keep the recipe's professional gate and its
verbatim disclaimer -- these are decision-support/prep only, never advice, and
terminate at a licensed professional or official self-help resource.

---

## Why this shape

Fresh context per iteration avoids context rot -- performance degrades with input
length even when task difficulty is held constant, and a model is at its least
reliable exactly when it is compacting. Re-reading state from disk each iteration
is lossless where a rolling summary is not.

Evidence and the wider survey: `.references/autonomous-agent/`.
