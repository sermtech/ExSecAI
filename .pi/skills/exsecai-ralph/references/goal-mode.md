# Goal mode -- reference

WHAT   Open-ended loop. No checkboxes, no auto-revert. You choose the test that
       decides "done". Fresh context each iteration; git checkpoint each iteration.
WHY    Use when you know what finished looks like but it is not a checkbox list.
WHERE  A markdown goal file in a git repo. State: `goal-state.json`,
       `progress.md`, `guardrails.md`, optional `steering.md`.

The goal file can be named anything -- the CLI takes a path (`--goal path/to/x.md`).
The dashboard/API path expects `goal.md`.

## Step by step

```
1. git init <dir>
2. write goal.md   -> ## Goal + ## Success Criteria   (both REQUIRED)
3. add ONE gate    -> ## Verification  OR  ## Preflight  -- never both
4. dry run         -> npx tsx scripts/ralph/ralph.ts --goal <dir>/goal.md --dry-run
5. run             -> npx tsx scripts/ralph/ralph.ts --goal <dir>/goal.md \
                        --model <provider>/<modelId> --max-iterations 8
```

Declaring both `## Verification` and `## Preflight` throws at parse:
"two mechanical gates is a confused spec".

## Sections

| Section | Required | Meaning |
|---|---|---|
| `## Goal` | yes | one paragraph, what you want |
| `## Success Criteria` | yes | bullet list; each becomes a checked criterion |
| `## Verification` | no | command that decides completion (strongest gate) |
| `## Preflight` | no | cheap command run BEFORE the judge/self-declare; nonzero denies completion this iteration |
| `## Constraints` | no | what the agent must not do |
| `## Context` | no | what it needs to know |
| `## Recon` | no | `true` = one read-only first pass before any edits |

**goal.md is NOT a free-form document.** `parseGoalSpec` reads exactly the seven
sections above. Any other heading -- `## Planning`, `## Notes`, `## Deliverables`
-- is **silently dropped and never reaches the agent**. No warning, no error. If
an instruction seems to be ignored, check first that it is inside a parsed
section, then confirm with `--dry-run | grep <your text>`.

## Asking for a plan first (convention, no flag)

Goal mode has no planning step of its own. You get one by putting the request in
`## Context`, which IS parsed:

```markdown
## Context
Before writing code, create `plan.md` in this directory listing the tasks you
believe are needed, each as `- [ ] task`. This plan is your best guess, not a
contract: re-read it at the start of every iteration, tick what is done, and
edit, add or remove tasks as you learn. Keep it current.
```

Measured on a 9B local model (single trial, so suggestive not conclusive): the
agent wrote a correct five-task `plan.md` BEFORE touching code, and finished in
1 iteration versus 2 for the same goal without the instruction. The evaluator
scored only the deliverable, so the plan was never rewarded -- this is compliance
with the instruction, not the score.

**Known weakness:** in that run every box was still `- [ ]` at completion,
including tasks it had just finished. The agent treats `plan.md` as write-once
unless something makes it re-read. Plan CREATION is proven; plan MAINTENANCE is
not. If maintenance matters for a long run, put the re-read in `## Constraints`
too ("do not start work before re-reading and updating plan.md"), where it reads
as a rule rather than background.

If what you actually want is a durable, status-tracked task list rather than a
goal predicate, use **workspace mode** instead -- it already models
`todo -> planned -> in-progress -> review -> done` with plan-before-execute and
an accumulating `knowledge.md`.

Minimal example:

```markdown
## Goal
Create summarize.py that prints stats for each numeric column of a CSV.

## Success Criteria
- `python summarize.py sample.csv` exits 0 and prints one line per numeric column
- non-numeric columns are skipped, not crashed on
- a missing file prints a clear error and exits 1

## Verification
python check.py

## Constraints
- standard library only
- do not edit check.py or sample.csv
```

## The evaluator is the loop's only sense organ

It reads ONE json line from stdout and nothing else:

```json
{"passed": true, "score": 4, "message": "4/4 criteria; all criteria met"}
```

Anything else -- `PASS`, a traceback, silence -- is scored 0, with this line:

```
[GOAL] Evaluator did not output valid JSON. Treating as non-pass.
```

A correct solution plus a mute evaluator is INDISTINGUISHABLE from no solution.
Measured on the template task, ornith 9B, same goal and prompt, the only change
being an evaluator that printed `PASS` instead of the json line:

| | printed `PASS` | printed the json |
|---|---|---|
| iterations | 3 (hit the cap) | 1 |
| score | 0, 0, 0 | 4 |
| `done` | false | true |
| stall counters | noImprovement 2, repeatedReason 2 | 0 |

The agent solved it on iteration 1 BOTH times. The first run could not see it,
and two iterations later would have written STUCK while sitting on a correct
solution.

**Score a count, never a boolean.** The stall detector watches whether the score
RISES; with pass/fail, "3 of 4 and climbing" and "0 and stuck" both look flat, so
a nearly-finished run is killed as stalled. Use `score = criteria met`, and put
the failing criterion names in `message` -- that message lands in the next
iteration's prompt.

**Test the evaluator BEFORE the loop.** Run it with no solution present; it must
print valid json with score 0. If it throws, the loop only ever sees 0.

```python
# minimal shape -- full harness: scripts/ralph/examples/goal-template/check.py
import json, os
ARTIFACT = "summarize.py"
if not os.path.exists(ARTIFACT):
    print(json.dumps({"passed": False, "score": 0, "message": f"{ARTIFACT} missing"}))
else:
    checks = [("criterion one", ...), ("criterion two", ...)]   # (name, bool)
    score = sum(1 for _, ok in checks if ok)
    bad = [n for n, ok in checks if not ok]
    print(json.dumps({"passed": score == len(checks), "score": score,
                      "message": f"{score}/{len(checks)}" + (f"; failing: {', '.join(bad)}" if bad else "")}))
```

Copyable template (goal.md + check.py + fixture + README):
`scripts/ralph/examples/goal-template/`

## Completion precedence (fixed, in this order)

**1. Evaluator** -- `## Verification` present. Its command decides. It must print
a JSON line:

```json
{"passed": true, "score": 72.5, "message": "3/3 criteria"}
```

An agent DONE claim never completes on its own in this tier; it only triggers the
next evaluation.

**2. LLM judge** -- no `## Verification`, and `--judge` / `judge: true` set. The
goal + success criteria are the rubric; the agent's output + progress tail are the
evidence.

**3. Agent self-declaration** -- neither configured. **The marker alone is NOT
enough.** The agent must print `<goal>DONE</goal>` **together with** an evidence
block, or completion is DENIED and the loop continues:

```
### Done evidence
- criterion 1: VERIFIED -- ran `python check.py`, exit 0
- criterion 2: VERIFIED -- passed a CSV with a text column, no crash
- criterion 3: VERIFIED -- missing file printed "no such file", exit 1
```

At least one VERIFIED line per criterion. Without a valid block the loop treats
the DONE claim as unproven. If you only tell a small model "print
`<goal>DONE</goal>`", it will print it, be denied, and run to `maxIterations`.

## How state survives the fresh context

Nothing carries in the context window. Three files do the carrying:

- **`### Handoff`** -- the agent appends a handoff block to `progress.md` at the
  end of each iteration; the next iteration reads the LATEST one (capped ~2000
  chars). If it is missing, the loop degrades to a raw 1200-char tail and prints
  a warning. This is the main channel between iterations.
- **`guardrails.md`** -- one appended line per iteration, format
  `- lesson (iter N)`. Injected into every future prompt, so it survives the
  reset. Over ~4000 chars / 60 lines the loop injects a consolidation directive
  telling the agent to merge duplicates; it never truncates the file itself.
- **`progress.md`** -- append-only log, including a `## Recon` block when recon ran.

`CONFIG/global-guardrails.md` in the data root is layered above the per-goal file.

## Stalling

`assessStall` watches three real signals, and only counts REAL evidence:

- **flat evaluator score** (`noImprovement`) -- evaluator mode only
- **no file change** (`noChange`, `git status --porcelain`) -- non-evaluator modes
- **a repeated identical VERIFICATION FAILURE** (`repeatedReason`) -- a failing
  evaluator, judge, preflight, or a rejected DONE claim. The generic
  "not declared done" / "judge did not run" outcomes do NOT count: they are
  constants returned by every productive iteration in judge/self-declare mode,
  and counting them used to kill any such goal at iteration 5 while files were
  changing every time. Fixed 2026-08-05; `decideCompletion` now returns
  `stallEvidence`.


On a stall the loop does **one recovery iteration first** -- it injects the last
failure artifact plus a decompose-or-repair directive -- and only writes `STUCK`
and exits if that fails. So the first flat iteration after the threshold is a
retry, not a hang.

Delete the `STUCK` file to resume. On resume the stall counters reset (iterations
and best score are kept).

## What a timeout costs (read before lowering it)

A timed-out iteration is killed with a process-tree kill. The loop catches it,
records `exitCode: 1`, checkpoints and carries on -- so it looks survivable. It
is not free:

**The handoff is lost.** The agent is killed mid-work, so it never writes its
`### Handoff` block. The next iteration prints

```
[GOAL] No handoff block found in progress.md; using raw tail only.
```

and starts semi-blind on a 1200-char raw tail instead of a written summary.
Observed exactly this on 2026-08-05: an iteration killed at a 7-minute ceiling,
and the following iteration ran without a handoff. Nothing in the logs says
"you lost your memory" -- it is one info line that looks routine.

Memory (on by default since 2026-09-27; `--classic` turns it off) narrows this loss rather than removing it: the loop writes its own
`### Runner record` (exit 124, TIMED OUT, files changed, transcript path) and
saves everything the agent printed before it was killed. The agent's own
handoff is still missing. Measured 2026-09-27 with a stand-in agent hanging past
`--timeout 10000`.

So the asymmetry is: killing a PRODUCTIVE iteration loses the work in progress
AND the thread; waiting on a HUNG one costs one timeout period. Err high.

The downside is bounded tighter than the 50-iteration ceiling suggests. A
timed-out iteration still runs the evaluator, the score stays flat,
`noImprovement` climbs, and a loop that hangs every time hits recovery at 3 and
STUCK at ~5 -- roughly **5x the timeout, not 50x**.

Measured per-iteration wall time on this machine (ornith 9B, trivial
single-file goals, from the git checkpoint timestamps): 1.2, 1.3, 2.5, 2.8, 2.9,
6.8 minutes, plus one killed at a 7-minute ceiling. Real work is longer; there is
no measurement here for large tasks, so the table below is reasoning, not data.

| Workload | `--timeout` | Why |
|---|---|---|
| small local model, single-file tasks | `900000` (15 min) | observed 1-7 min; fails fast on a hang |
| typical coding, lint-to-zero, coverage | `1800000` (30 min) | the old default; still fine |
| web-heavy research (R08 cite-verified) | `3600000`-`5400000` (60-90 min) | 20 fetches plus reading blows past 30 easily |
| large migration or repo-wide sweep | `7200000` (2 h) | one iteration touches many files |

Default raised 30 -> 60 min on 2026-08-05 to match the 50-iteration ceiling.

## Flags

| Flag | Default | Notes |
|---|---|---|
| `--goal <path>` | -- | required; any filename |
| `--agent pi\|claude\|generic` | `pi` | |
| `--model <provider>/<modelId>` | agent default | split on FIRST slash; see `local-models.md` |
| `--max-iterations <n>` | 50 | raised from 10 on 2026-08-05. It is a CEILING, not a target -- the loop still exits the moment the gate passes, and STUCK still fires on a real stall. On a paid model 50 iterations at the 30-min timeout is a large bill; set it down for cloud runs. |
| `--timeout <ms>` | 3600000 (60 min) | per iteration; see "What a timeout costs" below |
| `--stuck-threshold <n>` | 3 | flat iterations before recovery/STUCK |
| `--judge` | off | only used when there is no `## Verification` |
| `--verify-edits` | off | injects a self-verification rule into the prompt |
| `--dry-run` | off | print the prompt and exit -- do this first, every time |
| `--verbose` | off | stream agent output |

## Registering with the dashboard (optional)

A CLI run does not appear on `/ralph-loops`. To manage it there:

```bash
curl -X POST http://127.0.0.1:3001/api/ralph-loops \
  -H "Content-Type: application/json" \
  -d '{"name":"My Goal","directory":"/abs/path/RALPH/my-goal","agent":"pi",
       "mode":"goal","judge":true,"maxIterations":20,"stuckThreshold":3,
       "goalContent":"## Goal\\n...\\n\\n## Success Criteria\\n- ...\\n"}'
```

Expect HTTP 201 with an `id`, then `POST /api/ralph-loops/<id>/start`.
`judge` is ignored when `goalContent` contains `## Verification` (evaluator wins).
