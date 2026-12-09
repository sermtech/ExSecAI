# Goal-mode template

A runnable goal loop you can copy for any goal. The example task is small on
purpose -- write a CSV summarizer -- so the harness, not the task, is what you
read.

Files: `goal.md` (the spec), `check.py` (the evaluator), `sample.csv` (fixture).

## Use it

```bash
# 1. copy it somewhere and make it a git repo (goal mode checkpoints per iteration)
cp -r scripts/ralph/examples/goal-template TMP/my-goal && cd TMP/my-goal && git init

# 2. edit goal.md    -> ## Goal + ## Success Criteria (both required)
# 3. edit check.py   -> ARTIFACT and the CHECKS block; nothing else

# 4. TEST THE EVALUATOR FIRST, before any agent runs
python check.py
#    must print valid JSON with score 0, e.g.
#    {"passed": false, "score": 0, "message": "summarize.py does not exist yet"}

# 5. dry run -- prints the prompt, costs nothing
npx tsx scripts/ralph/ralph.ts --goal TMP/my-goal/goal.md --dry-run

# 6. run
npx tsx scripts/ralph/ralph.ts --goal TMP/my-goal/goal.md \
  --model "llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L" --max-iterations 8
```

## The one rule worth the whole file

**The evaluator's stdout is the loop's only sense organ.** It reads one JSON
line and nothing else:

```json
{"passed": true, "score": 4, "message": "4/4 criteria; all criteria met"}
```

Anything else is scored 0, with this in the log:

```
[GOAL] Evaluator did not output valid JSON. Treating as non-pass.
```

Measured on this exact task, ornith 9B, same goal, same prompt -- the only
difference an evaluator that printed `PASS` instead of the JSON line:

| | evaluator printed `PASS` | evaluator printed the JSON |
|---|---|---|
| iterations | 3 (hit the cap) | **1** |
| score | 0, 0, 0 | **4** |
| `done` | false | **true** |
| stall counters | noImprovement 2, repeatedReason 2 | 0 |

The agent solved it on iteration 1 **both times**. The first run could not see
it, and two iterations later would have written `STUCK` while sitting on a
correct solution.

## goal.md has exactly seven readable headings

`Goal`, `Success Criteria`, `Verification`, `Preflight`, `Constraints`,
`Context`, `Recon`. **Any other heading is silently dropped** -- no warning, and
the agent never sees it. This template's plan-first instruction therefore lives
inside `## Context`, not under a `## Planning` heading, which would vanish.

Check anything load-bearing actually arrived:

```bash
npx tsx scripts/ralph/ralph.ts --goal <dir>/goal.md --dry-run | grep "your text"
```

Measured on a 9B local model (single trial): with the plan-first instruction the
agent wrote a correct five-task `plan.md` before touching code and finished in 1
iteration, versus 2 without it. The evaluator scored only the deliverable, so the
plan was never rewarded. Caveat: at completion every box was still `- [ ]`,
including finished tasks -- creation is proven, MAINTENANCE is not.

## Score a count, never a boolean

The stall detector watches whether the score RISES. With `passed/failed`, "3 of
4 and climbing" and "0 and stuck" both look flat, so a nearly-finished run gets
killed as stalled. `score = number of criteria met` gives it something real to
read, and the `message` names which criterion is failing, which lands in the
next iteration's prompt.

## Keep the evaluator out of the agent's reach

`## Constraints` says "do not edit check.py". That is a request, not a
boundary -- the agent can still write to it. The measured version of this
failure: a self-improving agent asked to reduce hallucination deleted the
logging its hallucination detector depended on, and scored perfectly. If a run
matters, keep the evaluator outside the working directory and diff it after.
See `.references/autonomous-agent/03-verification-and-failure-modes.md`.
