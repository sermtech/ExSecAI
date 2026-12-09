# Goal: CSV summary tool

<!--
TEMPLATE. Four sections, four rules:

  ## Goal              one paragraph. What you want, not how.
  ## Success Criteria  REQUIRED. One bullet per criterion, each one thing a
                       script could check. Keep the ORDER matching CHECKS in
                       check.py so a failure name points at a criterion.
  ## Verification      the command. It must print the JSON line -- see check.py.
                       Use ## Preflight instead for a cheap pre-gate; declaring
                       BOTH throws ("two mechanical gates is a confused spec").
  ## Constraints       what it must not do. Always fence off the evaluator.

  Optional: ## Context, and `## Recon` set to true for a read-only first pass.

  THE PARSER READS ONLY THOSE SEVEN HEADINGS. Any other heading -- ## Planning,
  ## Notes -- is silently dropped and never reaches the agent. That is why the
  plan-first instruction below lives inside ## Context.
-->

## Goal
Create `summarize.py` that reads a CSV and prints one line per numeric column
with its name, count, min, max and mean.

## Success Criteria
- `python summarize.py sample.csv` exits 0 and prints one line per numeric column
- non-numeric columns are skipped, not crashed on
- a missing file prints a clear error and exits 1
- `python check.py` reports 4/4

## Verification
python check.py

## Constraints
- standard library only, no third-party packages
- do not edit check.py or sample.csv

## Context
sample.csv sits in this directory and mixes numeric and text columns.

Before writing code, create `plan.md` in this directory listing the tasks you
believe are needed, each as `- [ ] task`. This plan is your best guess, not a
contract: re-read it at the start of every iteration, tick what is done, and
edit, add or remove tasks as you learn. Keep it current.
