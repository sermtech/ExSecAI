# Evolve mode -- reference

WHAT   Ratchet loop. An external evaluator scores each iteration; if the score
       did not improve, ALL changes are reverted via git. The score only goes up.
WHY    Use when success is a number: coverage, latency, tests passing, a metric.
WHERE  `evolve.md` + your evaluator script in a git repo. State: `evolve-state.json`,
       `progress.md`, `guardrails.md`, git tags `evolve-best-N`.

## Step by step

```
1. git init <dir>
2. write evolve.md   -> ## Goal + ## Verification   (both REQUIRED)
3. write the evaluator -> prints ONE json line: {"passed":bool,"score":num,"message":str}
4. dry run           -> npx tsx scripts/ralph/ralph.ts --evolve <dir>/evolve.md --dry-run
5. run               -> npx tsx scripts/ralph/ralph.ts --evolve <dir>/evolve.md                           --model <provider>/<modelId> --max-iterations 20
```

Working example on disk: `scripts/ralph/examples/evolve-simple/`
(`evolve.md` + `evaluate.py`).

Flags are the same as goal mode -- see `goal-mode.md`. For local models see
`local-models.md`.

## Evolve Mode -- Quick Start

**Use when:** you have (or can write) a scoring script. Iterations that regress are automatically reverted (ratchet pattern). Score only ever goes up.

### 1. Write `evolve.md`

```markdown
# Evolve: Optimize Benchmark

## Goal
Improve the benchmark score to at least 85/100.

## Verification
python evaluate.py

## Constraints
- Do not modify evaluate.py or data fixtures
- Only modify src/strategy.ts

## Context
Current score is approximately 30. Evaluator runs the benchmark and outputs JSON.
```

**Required sections:** `## Goal` and `## Verification`. Optional: `## Constraints`, `## Context`.
File must be named exactly `evolve.md`.

### 2. Write an evaluator

The `## Verification` command MUST output a JSON line to stdout:

```json
{"passed": true, "score": 72.5, "message": "Coverage: 72.5%, tests passed"}
```

| Field | Type | Description |
|-------|------|-------------|
| `passed` | boolean | `true` triggers loop completion |
| `score` | number | Higher is better; ratchet compares to `bestScore` |
| `message` | string | Shown to agent each iteration |

Non-zero exit or invalid JSON output -> score=0 (regression -> revert).

### 3. Register via API

```bash
curl -X POST http://127.0.0.1:3001/api/ralph-loops \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Optimize Benchmark",
    "directory": "/absolute/path/to/RALPH/my-evolve",
    "agent": "pi",
    "mode": "evolve",
    "maxIterations": 20,
    "stuckThreshold": 3,
    "evolveContent": "# Evolve: Optimize Benchmark\n## Goal\n..."
  }'
```

Response must be HTTP 201 with `"id"`. Then start: `POST /api/ralph-loops/<id>/start`

**Ratchet:** if iteration score <= bestScore, all changes revert via `git reset --hard evolve-best-N`.
**Stuck:** `STUCK` file written after N consecutive reverts (`stuckThreshold`). Delete to resume.

> Full documentation (evaluator examples, composite scoring, OOS validation): invoke skill `exsecai-evolve`

---
