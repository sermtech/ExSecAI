# Ralph operations -- lifecycle, resilience, troubleshooting

Applies to every mode.

## CLI Usage

```bash
npx tsx scripts/ralph/ralph.ts --prd <path> [options]
```

| Option | Default | Description |
|--------|---------|-------------|
| `--prd` | (required) | Path to PRD markdown file |
| `--agent` | `pi` | DEFAULT agent: `pi`, `claude`, `generic`. A PRD story may override it |
| `--model` | agent default | DEFAULT model, `provider/modelId`. A PRD story may override it |
| `--max-iterations` | `50` | Max loop iterations |
| `--timeout` | `3600000` | Per-iteration timeout (60 min) |
| `--delay` | `2000` | Delay between iterations (ms) |
| `--generic-cmd` | - | Command for generic adapter |
| `--dry-run` | - | Print prompt and exit |
| `--verbose` | - | Show agent output live |
| `--prompt` | `PROMPT.md` | Path to prompt template |
| `--progress` | `progress.md` | Path to progress file |

**Examples:**
```bash
# Claude Code agent
npx tsx scripts/ralph/ralph.ts --prd RALPH/my-project/prd.md --agent claude

# Dry run first (see the prompt, no API cost)
npx tsx scripts/ralph/ralph.ts --prd RALPH/my-project/prd.md --dry-run

# Generic agent (any CLI that reads stdin)
npx tsx scripts/ralph/ralph.ts --prd RALPH/my-project/prd.md --agent generic --generic-cmd "codex exec --full-auto"

# More iterations, longer timeout
npx tsx scripts/ralph/ralph.ts --prd RALPH/my-project/prd.md --agent claude --max-iterations 20 --timeout 3600000
```

## Agent Adapters

| Adapter | Flag | Requirement |
|---------|------|-------------|
| **Pi** | `--agent pi` | `@mariozechner/pi-coding-agent` installed |
| **Claude** | `--agent claude` | Claude Code CLI on PATH |
| **Generic** | `--agent generic --generic-cmd "cmd"` | Any CLI that accepts prompts on stdin |

`--agent` is the loop DEFAULT. In PRD and GAN mode a story may carry its own
`Harness:` line, or a `## Defaults` section may set one for the whole PRD --
see `prd-mode.md`. Every harness a run will actually use is probed for
availability once at start-up, so a missing CLI fails before the first
iteration rather than at the story that wanted it.

## Loop Lifecycle

**States:** `idle` -> `running` -> `complete` or `failed`

**Each iteration:**
1. Re-reads PRD from disk (picks up previous checkbox changes)
2. Finds next incomplete, non-blocked story (lowest priority number)
3. Builds prompt with story + context + steering + guardrails
4. Executes via agent adapter
5. Records success/failure; 3 failures on same story = BLOCKED
6. Git checkpoint commit + tag
7. Marks story complete, updates progress

**Completion:** Loop exits when all checkboxes are `[x]` or agent outputs `<promise>COMPLETE</promise>`.

## Resilience Features

### 1. Runtime Steering (`steering.md`)

Create/edit `steering.md` next to the PRD while the loop runs. The engine reads it every iteration and injects it into the prompt. Use for:
- Redirect the agent to a specific story mid-loop
- Add urgent instructions without stopping
- Clear completed directives by editing the file

```bash
# While loop is running:
echo "CRITICAL: Fix the CORS error on /api/users before continuing" > steering.md
```

### 2. Guardrails (`guardrails.md`)

Project-specific anti-patterns injected every iteration. Seed before starting or let the agent append:

```
- Never use relative imports across packages (seeded)
- Always use path.join, never string concatenation (iter 4)
- Do not use default exports (iter 2)
```

### 3. Per-Story Blocking

- 3 failures on the **same story** = BLOCKED (skipped)
- Other stories continue normally
- ALL stories blocked = loop exits STUCK
- Delete `ralph-state.json` to reset and retry

### 4. Stale Story Detection

Partially-checked stories from crashed iterations are detected on startup. The agent attempts to complete them.

### 5. Codebase Patterns (`progress.md`)

The `## Codebase Patterns` section at the top of `progress.md` is a living knowledge base. Each fresh iteration reads it first. Patterns learned in iteration 2 are available in iteration 10.

### 6. LLM-as-Judge Review

Add `Review: llm-judge` to a story for subjective criteria (design quality, UX, code style). When the story's boxes are all ticked, a read-only verifier checks each criterion against the files on disk (never the agent's own output). A FAIL reopens the boxes, counts as a failure, and appends the reasons to `progress.md`. The judge runs on the PRD's model by default; `Judge-Model:` / `Judge-Thinking:` in `## Defaults` hand it to another (see RALPH-GUIDE "Who does what").

## Stop/Resume

**Stop:** `POST /:id/stop` -- kills process, sets status to `idle`. Partial work preserved on disk.

**Resume:** `POST /:id/start` -- fresh process re-reads PRD, resumes from next incomplete story. Log appends, progress persists.

You can safely stop, edit the PRD (fix stories, add new ones, reorder), and restart.

## Continuing After Completion

1. Open `prd.md`, add new `### US-XXX:` stories with `- [ ]` checkboxes
2. Restart the loop (dashboard or `POST /:id/start`)
3. Progress, codebase patterns, and existing files carry forward

To revisit a completed story: uncheck its `[x]` checkboxes back to `[ ]`.

## Best Practices

1. **Start small.** First PRDs: 3-5 stories. Scale up after you are comfortable.
2. **Always include verification.** Without tests/typecheck, the loop produces broken code.
3. **Use `--dry-run` first.** Verify the prompt before spending API tokens.
4. **One story = one context window.** Split large stories ruthlessly.
5. **Binary criteria only.** Bad: "Make it fast." Good: "Response under 200ms."
6. **Include typecheck in every story.** Add `- [ ] Typecheck passes` to catch regressions.
7. **Seed `guardrails.md` early.** Known conventions go in before the first iteration.
8. **Seed the tick-the-checkbox rule into `guardrails.md` as RULE ZERO.** Guardrails are injected into every iteration prompt, so the rule survives the fresh-context reset that erases everything else -- unlike a one-time instruction. Write it to the project directory before the first iteration (PRD-mode create does not accept a `guardrailsContent` field). Minimum text: before exiting, edit `prd.md` and tick `- [x]` for every criterion actually satisfied; Ralph re-reads `prd.md` each iteration and redoes any story whose boxes are unticked; never tick a box you did not satisfy. Working example: `RALPH/<project>/guardrails.md`.
9. **Use `steering.md` over stopping.** Runtime corrections without interrupting the loop.
10. **Review `progress.md` regularly.** The Codebase Patterns section shows what the agent learned.
11. **Set `--max-iterations` conservatively.** A 5-story PRD rarely needs more than 8-10 iterations.
12. **Use composite scoring for non-trivial verification.** Single metrics are gaming-prone. Combine gates (pass/fail) + measured dimensions (weighted scores) + LLM judge (periodic). Template:
    ```python
    gates = [("builds", build_ok), ("tests", tests_ok)]
    dims = {"coverage": 72.5, "lint": 95.0, "perf": 85.0}
    weights = {"coverage": 0.4, "lint": 0.3, "perf": 0.3}

    for name, ok in gates:
        if not ok:
            return {"passed": False, "score": 0, "message": f"Gate: {name}"}
    score = sum(dims[k] * weights[k] for k in weights)
    ```

## Project Directory Convention

Ralph projects live under `RALPH/` at the repo root. Each is an **independent git repo** (not tracked by the main repo).

**Project directory files:**

| File | Purpose |
|------|---------|
| `prd.md` | Product Requirements Document |
| `progress.md` | Iteration log + codebase patterns |
| `ralph-loop.json` | Loop configuration |
| `ralph-loop.log` | Execution output log |
| `steering.md` | Runtime priority directives (optional) |
| `guardrails.md` | Anti-patterns (optional) |
| `ralph-state.json` | Per-story failure tracking (auto) |

Export: copy the folder. View history: `cd RALPH/<name> && git log`. Roll back: `git checkout iter-3`.

---

## For AI Agents

When creating a Ralph Loop programmatically, follow these steps IN ORDER. Do not skip any.

**HARD FAILURE: An unregistered loop is a broken loop. Steps 4-6 are not optional.**

1. Determine the mode (PRD / Evolve / GAN) -- see Mode Selection Guide at the top of this skill. For open-ended goals without per-story checkboxes, use **Goal** mode.
2. Create the project directory under `RALPH/` (e.g., `RALPH/my-feature/`)
3. Write the mode-specific file (see quickstart sections above):
   - PRD or GAN: `prd.md` (`US-XXX` headers, `- [ ]` checkboxes; GAN adds optional `## Rubric`)
   - Evolve: `evolve.md` (`## Goal` + `## Verification` required) plus evaluator script
4. Initialize a git repo: `git init RALPH/my-feature`
5. **Register the loop via API -- this step is MANDATORY:**
   ```bash
   # PRD mode (default)
   curl -X POST http://127.0.0.1:3001/api/ralph-loops \
     -H "Content-Type: application/json" \
     -d '{"name":"My Feature","directory":"/abs/path/RALPH/my-feature","agent":"claude","prdContent":"..."}'

   # Evolve mode
   curl -X POST http://127.0.0.1:3001/api/ralph-loops \
     -H "Content-Type: application/json" \
     -d '{"name":"My Evolve","directory":"/abs/path/RALPH/my-evolve","agent":"claude","mode":"evolve","evolveContent":"..."}'

   # GAN mode
   curl -X POST http://127.0.0.1:3001/api/ralph-loops \
     -H "Content-Type: application/json" \
     -d '{"name":"My Feature (GAN)","directory":"/abs/path/RALPH/my-gan","agent":"claude","mode":"gan","runtime":"pi","criticEnabled":true,"stuckThreshold":3,"prdContent":"..."}'
   ```
6. **Confirm registration succeeded:** Response must be HTTP 201 with an `"id"` field. Save the `id`.
7. Report the loop `id` and name to the user. Do NOT assume success without the 201 response.
8. Optionally start the loop: `POST /api/ralph-loops/<id>/start`
9. **When you are the agent executing an iteration, close it out in this exact order before exiting:**
   1. Do the story's work and write the output file.
   2. Verify each acceptance criterion against the artifact you just wrote -- not against your intent.
   3. Edit `prd.md` and tick `- [x]` for every criterion you genuinely satisfied. Leave unmet ones `[ ]`.
   4. Append what you did (and why anything is still unticked) to `progress.md`.

   Skipping 9.3 is silent and expensive: the work exists on disk, the story stays TODO, and the next iteration redoes it from scratch. See Critical Rule 1.

DO NOT report the task as complete after step 2. The loop is invisible to the user until step 4 succeeds.

### File Writing Rules

- **ALWAYS use the Write tool** (or equivalent file-write API) for all loop definition files (`prd.md`, `evolve.md`).
  NEVER use bash heredocs, echo redirection, or cat with inline content --
  these truncate on large files and break on special characters (especially on Windows).
- After writing, **read the file back** and verify:
  - PRD/GAN: non-empty, contains at least one `### US-XXX:` header and `- [ ]` checkboxes
  - Evolve: non-empty, contains `## Goal` and `## Verification` sections
  - File size is under 30KB (if larger, split into separate Ralph loops)

---

## Troubleshooting

**Agent not available:** `pi` needs `@mariozechner/pi-coding-agent` installed. `claude` needs CLI on PATH. `generic` needs the command to respond to `--version`.

**PRD parse failure:** Headers must be `### US-XXX: Title [Priority: N]`. Checkboxes must be `- [ ]` with a space after the dash.

**Timeout:** Increase via `PUT /:id` with `"timeout": 3600000` or CLI `--timeout`. Default 30 min; complex stories may need 45-60 min.

**STUCK (all blocked):** Check output log for failure patterns. Fix the PRD or code, delete `ralph-state.json`, restart.

**Story keeps blocking:** Criteria may be vague or contradictory. Split the story or make criteria more specific.

**Stale story warning:** Informational. Partially-checked stories from crashes. Agent will attempt to complete them.

**"running" but dead:** `GET /:id` auto-corrects -- checks if process is alive, resets to idle if not.

**Stories never complete:** Tell -- the output files exist on disk but the log reports only a few stories complete. Causes, in order of likelihood:
1. **The work was done but the boxes were never ticked in `prd.md`.** A story completes only when EVERY checkbox is `[x]`. Diagnose with `grep -n -- "- \[ \]" prd.md` -- each hit is a story that can never complete. Tick the satisfied ones and restart.
2. **A directive written as a checkbox** (`Review:`, `Model:`, `Harness:`, `Critic:` after `- [ ]`). Since 2026-09-24 the engine refuses such a PRD at start-up and prints each line with its fix, so this now shows up as a loop that never starts, never as a stuck story. Apply the printed fix (Critical Rule 2) and restart.
3. **Using `- item` instead of `- [ ] item`.** Engine rejects zero-checkbox stories at startup; bare bullets inside an otherwise-valid story are silently untracked (`[RALPH] WARNING: N bare bullet(s) found without checkboxes`).

**Loop running but not visible in dashboard:** The loop was started via CLI or direct `prd.md` creation but never registered via `POST /api/ralph-loops`. A file on disk is NOT a registered loop. Register it through the API (see Step 2) or the dashboard "New Loop" wizard, then confirm HTTP 201 with an `id` in the response.
