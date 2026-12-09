#!/usr/bin/env python3
"""Goal-mode evaluator harness -- copy this file and edit ONE block.

THE CONTRACT (the loop reads stdout, nothing else):
    print exactly ONE json line:  {"passed": bool, "score": number, "message": str}
Anything else -- "PASS", a traceback, silence -- is scored 0 by the loop, with
the log line:  [GOAL] Evaluator did not output valid JSON. Treating as non-pass.
A correct solution plus a mute evaluator looks exactly like no solution at all.

WHY THE SCORE IS A COUNT, NOT A BOOLEAN:
    the loop's stall detector watches whether the score RISES. With a boolean,
    "3 of 4 criteria and climbing" and "0 and stuck" both look flat, so a run
    that was nearly finished gets killed as stalled. Count your criteria.

TEST IT BEFORE YOU RUN THE LOOP:
    python check.py          # with no solution present
    -> must print valid JSON with score 0. If it throws, the loop will only
       ever see score 0, however good the agent's work is.

TO ADAPT: change ARTIFACT and the CHECKS block. Nothing below them.
"""
import json
import os
import subprocess
import sys

PY = sys.executable
TIMEOUT_S = 30


def run(*args):
    """Run a command, return the CompletedProcess, or None on timeout."""
    try:
        return subprocess.run(list(args), capture_output=True, text=True, timeout=TIMEOUT_S)
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return None


# ===========================================================================
# EDIT FROM HERE
# ===========================================================================

# The file the agent must produce. Until it exists, score is 0 and the message
# says so plainly -- that is a legitimate 0, not an evaluator failure.
ARTIFACT = "summarize.py"


def build_checks():
    """Return [(name, ok_bool), ...]. One tuple per success criterion.

    Keep these in the SAME ORDER as ## Success Criteria in goal.md, so a
    failing name in the message points the agent straight at the criterion.
    """
    ok_run = run(PY, ARTIFACT, "sample.csv")
    out = (ok_run.stdout.lower() if ok_run else "")
    missing = run(PY, ARTIFACT, "definitely-missing-file.csv")

    return [
        ("exits 0 on sample.csv",
         ok_run is not None and ok_run.returncode == 0),

        ("reports the numeric columns age and score",
         "age" in out and "score" in out),

        ("skips the non-numeric column city",
         "city" not in out),

        ("missing file -> exit 1 with a message",
         missing is not None and missing.returncode == 1
         and bool((missing.stdout + missing.stderr).strip())),
    ]


# ===========================================================================
# EDIT TO HERE -- the rest is the harness
# ===========================================================================

def main():
    if not os.path.exists(ARTIFACT):
        emit(False, 0, f"{ARTIFACT} does not exist yet")
        return

    try:
        checks = build_checks()
    except Exception as exc:  # never crash: a traceback is scored 0 with no reason
        emit(False, 0, f"evaluator raised {type(exc).__name__}: {exc}")
        return

    score = sum(1 for _, ok in checks if ok)
    total = len(checks)
    failing = [name for name, ok in checks if not ok]
    message = f"{score}/{total} criteria" + (
        f"; failing: {', '.join(failing)}" if failing else "; all criteria met")
    emit(score == total, score, message)


def emit(passed, score, message):
    print(json.dumps({"passed": bool(passed), "score": score, "message": message}))


if __name__ == "__main__":
    main()
