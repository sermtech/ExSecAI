# Ralph Loop Guide

A practical guide to the Ralph Wiggum Loop methodology for autonomous AI coding.

## What Is a Ralph Loop?

A Ralph Loop runs an AI coding agent in a loop, spawning a **fresh context each iteration**,
with state persisted through files on disk. Each iteration:

1. Reads a PRD (Product Requirements Document) and progress log
2. Picks the next incomplete task
3. Implements it
4. Verifies it (tests, typecheck, lint)
5. Commits and updates progress
6. Exits -- the loop starts a fresh instance for the next task

The name comes from Geoffrey Huntley's original technique (2024), named after Ralph Wiggum
from The Simpsons -- persistently trying, one step at a time.

## Why Fresh Context Per Iteration?

Long-running AI sessions suffer from "context rot" -- as conversations grow, the model's
attention becomes diluted and hallucinations increase. By starting fresh each iteration:

- The agent always has maximum context window available
- No accumulated confusion from earlier mistakes
- Each task gets the model's best attention
- Progress is durable (files on disk, git commits)

## The Three-File Memory System

Ralph doesn't need in-memory state. It uses three persistence mechanisms:

| File | Purpose | Who Writes |
|------|---------|-----------|
| **PRD (`.md`)** | Task list with checkboxes | Human creates, agent marks `[x]` |
| **progress.md** | Append-only iteration log | Agent appends after each iteration |
| **git history** | Code changes and commits | Agent commits after each story |

## PRD Format

The PRD uses Markdown with checkboxes. This is both human-readable and machine-parseable.

```markdown
# PRD: Feature Name
Branch: ralph/feature-name

## Overview
Brief description of what we're building and why.

## Success Criteria
- All tests pass
- TypeScript compiles with zero errors
- Feature works end-to-end

## Out of Scope
- Performance optimization
- Mobile support

## Verification
Command: npm test && npx tsc --noEmit
Method: test + typecheck

## Stories

### US-001: Story Title [Priority: 1]
Description of what needs to be done.

**Acceptance Criteria:**
- [ ] First criterion
- [ ] Second criterion
- [ ] Typecheck passes

**Notes:**
(Agent can add notes here during implementation)

---

### US-002: Story Title [Priority: 2]
Description.

**Acceptance Criteria:**
- [ ] Criterion
- [ ] Another criterion

**Notes:**

---
```

### Key PRD Rules

1. **One story = one context window.** Each story should be completable in a single iteration
   (~10 minutes of agent work). If a story is too large, split it.

2. **Binary acceptance criteria.** Every criterion must be objectively verifiable.
   Bad: "Make it fast." Good: "API response time under 200ms."

3. **Priority ordering.** Stories with `[Priority: 1]` are done first. Dependencies
   between stories should flow from low priority numbers to high.

4. **Verification commands.** The `## Verification` section tells the agent what to run
   after implementing each story. Without this, the agent has no feedback loop.

## Progress File Format

The progress file (`progress.md`) is append-only. Each iteration adds an entry:

```markdown
# Ralph Progress Log
Started: 2026-02-12T10:00:00Z

## Codebase Patterns
- Database uses Drizzle ORM with SQLite
- All API routes return { success: boolean, data?: T, error?: string }
- Tests use Vitest with in-memory database fixtures

---

## Iteration 1 - US-001: Add priority field to database
**Status:** PASS
**Implemented:** Added priority column migration and updated schema
**Files Changed:** db/migrations/003_add_priority.sql, db/schema.ts
**Verification:** All 12 tests pass, typecheck clean
**Learnings for future iterations:**
- Migration files must be numbered sequentially
- Schema changes require `npm run db:generate` to update types

---

## Iteration 2 - US-002: Display priority on task cards
**Status:** PASS
**Implemented:** Added PriorityBadge component and integrated into TaskCard
**Files Changed:** src/components/PriorityBadge.tsx, src/components/TaskCard.tsx
**Verification:** All 15 tests pass (3 new), typecheck clean
**Learnings for future iterations:**
- Component library uses Radix UI primitives
- Color tokens are in src/styles/tokens.ts

---
```

### The Codebase Patterns Section

The top of the progress file has a `## Codebase Patterns` section. The agent should
consolidate reusable discoveries here (not per-iteration). This becomes a living
knowledge base that each fresh iteration reads first.

## Running the Ralph Loop

### Basic Usage

```bash
# Run with Pi SDK agent
npx tsx scripts/ralph/ralph.ts --prd path/to/my-prd.md --agent pi

# Run with Claude Code
npx tsx scripts/ralph/ralph.ts --prd path/to/my-prd.md --agent claude

# Run with any CLI agent
npx tsx scripts/ralph/ralph.ts --prd path/to/my-prd.md --agent generic --generic-cmd "codex exec --full-auto"

# Dry run - see the prompt without executing
npx tsx scripts/ralph/ralph.ts --prd path/to/my-prd.md --dry-run

# Verbose mode - see agent output in real-time
npx tsx scripts/ralph/ralph.ts --prd path/to/my-prd.md --verbose
```

### Configuration Options

| Option | Default | Description |
|--------|---------|-------------|
| `--prd` | (required) | Path to PRD markdown file |
| `--agent` | `pi` | Agent adapter: `pi`, `claude`, `generic` |
| `--prompt` | `PROMPT.md` | Path to prompt template |
| `--progress` | `progress.md` | Path to progress file (next to PRD) |
| `--max-iterations` | `10` | Maximum loop iterations |
| `--timeout` | `1800000` | Per-iteration timeout (30 min) |
| `--delay` | `2000` | Delay between iterations (ms) |
| `--generic-cmd` | - | Command for generic adapter |
| `--dry-run` | - | Print prompt and exit |
| `--verbose` | - | Show agent output live |
| `--log` | - | Also append everything printed to this file (start.bat passes `ralph-loop.log`) |
| `--classic` | off | PRD/goal only: turn OFF the default memory (transcripts in `.ralph-memory/`, runner record in progress.md, index in the prompt). `--devin` states the default explicitly |

## Writing Good PRDs

### Task Sizing

The single most important factor. Each story must fit in one context window.

**Too big:**
```markdown
### US-001: Build the entire authentication system [Priority: 1]
```

**Right size:**
```markdown
### US-001: Add user table with email and hashed password [Priority: 1]
### US-002: Implement password hashing utility [Priority: 1]
### US-003: Create login API endpoint [Priority: 2]
### US-004: Create registration API endpoint [Priority: 2]
### US-005: Add JWT token generation [Priority: 3]
### US-006: Add auth middleware [Priority: 3]
### US-007: Protect existing routes with auth middleware [Priority: 4]
```

### Acceptance Criteria Tips

- Include "typecheck passes" or "lint passes" in every story
- Include specific test commands: `npm test -- --grep "auth"`
- Include specific file paths when helpful: "Update src/routes/index.ts"
- Avoid subjective criteria: "looks good" is not verifiable

### Sprint Structure (for larger features)

For features with 10+ stories, organize into sprints:

```markdown
## Sprint 1: Database Layer (Stories US-001 to US-003)
### US-001: ...
### US-002: ...
### US-003: ...
### US-REVIEW-S1: Sprint 1 Review Gate [Priority: 3]
- [ ] All Sprint 1 stories pass
- [ ] All tests pass
- [ ] No TypeScript errors

## Sprint 2: API Layer (Stories US-004 to US-007)
### US-004: ...
```

## Completion Detection

The loop exits when either:

1. **Signal detection:** The agent outputs `<promise>COMPLETE</promise>` in its response
2. **Checkbox verification:** All checkboxes in the PRD are marked `[x]`

The agent should output the completion signal when it has verified all stories are done.

## Error Recovery

If an iteration fails (agent error, timeout, test failure):

1. The error is logged in the iteration output
2. The next iteration starts fresh and can read the progress file to understand what happened
3. After 3 failures on the same story, that story is marked BLOCKED and the loop moves on
4. You can fix the issue and restart the loop -- it picks up from where it left off

## Runtime Steering

While the loop is running, you can create or edit `steering.md` in the project directory
(next to your PRD file) to inject priority work.

```bash
# While loop is running:
echo "CRITICAL: Fix the CORS error on /api/users before continuing" > steering.md
```

The agent reads `steering.md` each iteration and prioritizes its contents over the scheduled
next story. After completing a steering directive, the agent removes it from the file.

To stop steering, delete or empty the file.

## Guardrails

As the loop runs, the agent may discover project-specific anti-patterns. These are recorded
in `guardrails.md` next to your PRD.

You can also seed `guardrails.md` before starting the loop:

```markdown
- Never use relative imports across packages -- always use @pkg/module (iter 0, human)
- Database migrations must be numbered sequentially starting from 001 (iter 0, human)
```

Each guardrail entry includes the iteration number where it was discovered.

**Your rules vs. the loop's lessons.** Everything above a `## Lessons ...` heading is yours:
it goes into every prompt exactly as written and the loop never edits it. Lessons the agent
appends go below that heading. If your file has `##` sections but no Lessons heading, the loop
adds `## Lessons (loop-managed)` at the end once.

**Keeping lessons short.** At the start of each iteration the loop shortens lessons longer
than 200 characters (or wrapped over several lines), newest first, up to 24 per iteration, 12
per call, using the lesson-cleanup model (below). Each lesson is checked on its own: it must
come back shorter and keep its `(iter N)` tag, or it stays as it was. Originals are saved in
`guardrails-archive.md`, and `progress.md` gets one line per pass. A lesson the model could not
shorten is not asked again in the same run.

**Budget.** The prompt carries your rules plus the newest lessons that fit in 8,000
characters, and one line saying how many older lessons are in `guardrails.md`. The file
itself keeps them all.

## How much of the PRD the agent sees

A PRD under 12,000 characters is pasted into the prompt whole. Past that, the prompt carries
the PRD's preamble (everything before the first `### US-`) plus the CURRENT story only, and
tells the agent the full PRD is on disk. The agent still ticks its boxes in `prd.md`. On one
27-story PRD this took the prompt from 135,955 to 102,112 bytes, and to 34,847 bytes once
`guardrails.md` was within budget.

## Per-Story Blocking

If a story fails 3 times, it is marked BLOCKED and the loop skips to the next story.
This prevents burning all iterations on a stuck task.

- Blocked story state is tracked in `ralph-state.json` in the project directory
- If ALL incomplete stories become blocked, the loop exits with a STUCK error
- A successful iteration on a story resets its failure count
- Delete `ralph-state.json` to reset all failure tracking

## Stale Story Detection

If the loop crashes mid-iteration (power failure, timeout, manual kill), some stories
may be left in a partially-checked state. On the next run, the loop detects these
and logs a warning:

```
[RALPH] WARNING: Potentially stale stories detected (partially checked):
  US-003: Implement caching (2/5 checkboxes)
```

The agent will attempt to complete these stories normally.

## Choosing a Model and Harness Per Story

By default every story in a loop runs on whatever `--agent` and `--model` the loop
was started with. Two directives change that, and they work in PRD mode and GAN mode.

**For the whole PRD**, add a `## Defaults` section above the stories:

```markdown
## Defaults
Harness: claude
Model: claude-sonnet-4-6
```

**For one story**, put bare `Model:` / `Harness:` lines in its section, exactly the
way `Review:` is written:

```markdown
### US-001: Research the prior art [Priority: 1]
Read around the problem before anything is built.

Model: claude-haiku-4-5

**Acceptance Criteria:**
- [ ] Findings written to notes.md

### US-002: Implement the tricky part [Priority: 2]
Model: claude-opus-4-8

**Acceptance Criteria:**
- [ ] It works

### US-003: Grind through the bulk edits [Priority: 3]
Harness: pi
Model: claudebridge-local/claude-haiku-4-5

**Acceptance Criteria:**
- [ ] All files migrated
```

US-003 switches harness as well as model, and note its model is written
differently -- `provider/id` rather than a bare id. That is not a style choice;
see the next section before copying it.

### The provider prefix means different things per harness

This is the easiest way to get a story killed, so read it before writing a
`Model:` line. A model spec is `provider/modelId`, split on the FIRST slash --
but what happens to the `provider/` half depends entirely on the harness:

| Harness | What it does with the spec |
|---|---|
| `claude` | **Strips the prefix** and passes the bare id to the CLI. `anthropic/claude-haiku-4-5` and plain `claude-haiku-4-5` are identical here. |
| `pi` | **Resolves `provider/modelId` against pi's own registry** (`models.json`) and ABORTS the iteration if it is not there. |
| `generic` | **Ignores the model completely.** `GenericAdapter` never passes one to its command, so a `Model:` line on a generic story does nothing. |

So a spec that works on `claude` can be fatal on `pi`. `anthropic/` is not a pi
provider name at all on a default install -- pi reaches Claude through whatever
provider your registry declares. List yours:

```bash
node -e "const d=require(require('os').homedir()+'/.pi/agent/models.json');
for(const [p,v] of Object.entries(d.providers))
  console.log(p, (v.models||[]).map(m=>m.id).join(' '))"
```

Then write the spec as `<that provider>/<that id>` for pi stories.

**`--dry-run` now checks this for you**, for every story, which is the only
place it can be checked -- pi resolves the model inside the spawned agent, far
too late:

```
[DRY RUN] Story runtime resolution:

  US-001  harness=claude
    model: passed to the claude CLI as --model claude-haiku-4-5 (any provider
           prefix is stripped); not checkable from here
  US-002  harness=pi
    model: "anthropic/claude-opus-5" is NOT in the pi registry's models.json
           -- the run aborts unless an extension provides it
```

A missing pi model is a WARNING, not a refusal: extensions register providers
at runtime, so `models.json` is a lower bound on what will actually resolve.

The order of precedence is story line, then `## Defaults`, then the CLI flags. The two
settings resolve independently, so US-001 above runs Haiku on the `claude` harness it
inherited from `## Defaults` -- naming a model does not drag a harness along with it.

`Harness:` takes `pi`, `claude` or `generic`, and accepts `claude-code` as another way
to write `claude`. In GAN mode `generic` is refused, because GAN's generator has no
generic runtime. `generic` also needs the loop to have been started with
`--generic-cmd`, since a story cannot supply one.

Two things worth knowing before you rely on this:

- **A misspelled harness stops the loop at start-up**, naming the story, rather than
  failing at the iteration that reaches it. A misspelled *model* cannot be caught that
  early -- the model registry is only loaded inside the spawned agent -- so it fails on
  that story's first iteration and counts as one failure against its three strikes.
- **Write these on their own line, never as a checkbox.** `- [ ] Model: ...` is parsed
  as an ordinary checkbox and the directive is ignored, which is the same trap
  `Review: llm-judge` has.

Each iteration logs what it resolved, so `ralph-loop.log` shows which model actually ran:

```
 Next: US-001: Research the prior art
 Harness: claude | Model: anthropic/claude-haiku-4-5
```

This covers the story's own work only. The judge and the lesson cleanup run on the PRD's
model (see "Who does what" below), and the GAN critic and planner on the loop-wide model.

## Who does what

By default the harness and model chosen for the whole PRD (`## Defaults` `Model:` /
`Harness:`, else `--model` / `--agent`) do everything besides the stories: judging and
lesson cleanup, with the model's own thinking. A story that pins its own `Model:` does not
change that. To give a job to a different model, add any of these to `## Defaults`:

```markdown
## Defaults
Model: hub/some-model
Judge-Model: llama-swap/some-local-thinking-model
Judge-Thinking: high
Consolidation-Model: hub/some-fast-model
Consolidation-Harness: pi
Consolidation-Thinking: off
```

Each line is optional and overrides one thing. Thinking levels: off, minimal, low, medium,
high, xhigh, max; only the pi harness applies them. A bad value stops the loop before the
first iteration, and the start-up log prints who does what. Every call gets the loop's
`--timeout` (default 60 minutes), so slow local models are fine.

## LLM-as-Judge Review

For stories with subjective acceptance criteria (design quality, writing tone, UX),
add `Review: llm-judge` to the story section:

```markdown
### US-005: Polish landing page design [Priority: 3]
Make the landing page visually cohesive with the brand guidelines.

Review: llm-judge

**Acceptance Criteria:**
- [ ] Color palette matches brand guide
- [ ] Typography is consistent
- [ ] Layout is responsive
```

Write the judged question as an ordinary criterion, as above. `Review:` accepts exactly
`llm-judge` with nothing after it, and a directive written as a checkbox
(`- [ ] Review: ...`, likewise `Model:`, `Harness:`, `Critic:`, ticked or not) makes the loop
refuse to start, printing each bad line with its fix. Before 2026-09-24 both forms were
accepted silently and either deadlocked the story or skipped the judge.

When the agent ticks the story's last box, a separate READ-ONLY verifier checks each
criterion against the files on disk. It never sees the agent's own output. On FAIL the
story's boxes are reopened, the failure counts toward the story's three strikes, and the
verifier's reasons are appended to `progress.md` so the next iteration knows what to fix.
The last story is judged too.

The judge runs on the PRD's model unless `Judge-Model:` names another (see "Who does
what"). A judge from a different model family than the one that wrote the work is less
likely to share its blind spots.

## Tips for Success

1. **Start small.** Your first PRD should have 3-5 stories. Get comfortable with the loop
   before attempting 20-story sprints.

2. **Verification is mandatory.** Without test/typecheck/lint verification, the loop becomes
   a "chaos engine rapidly producing broken code" (Geoffrey Huntley).

3. **Review progress.md regularly.** The Codebase Patterns section reveals what the agent
   is learning about your codebase.

4. **Git branches.** Create a feature branch before starting the loop. If things go wrong,
   you can reset.

5. **Cost awareness.** Each iteration uses API tokens. Set `--max-iterations` conservatively
   and use `--dry-run` to verify your prompt before running.

6. **Iterate on your PRD.** If the agent struggles with a story across multiple iterations,
   the story is probably too large or its criteria are ambiguous. Split it or clarify.

## Comparison with Other Approaches

| Approach | Fresh Context | File State | Agent-Agnostic | Steering | Guardrails | Per-Story Blocking |
|----------|:---:|:---:|:---:|:---:|:---:|:---:|
| **Ralph Loop (ExSecAI)** | Yes | Yes | Yes | Yes | Yes | Yes |
| Single long session | No | No | N/A | No | No | No |
| Ralph + review agent | Yes | Yes | Partial | No | No | No |
| Multi-agent teams | Varies | Varies | No | Varies | No | Varies |

The Ralph Loop is the simplest approach that reliably completes multi-story features.
Add complexity only when needed.

## Mission Mode (SPARK Cycle)

Mission Mode extends Ralph with long-running, goal-driven agent loops. Instead of working
through a PRD with discrete stories, the agent pursues an overarching mission goal using the
SPARK cycle: **Survey - Plan - Act - Reflect - Knowledge**.

### When to Use Mission Mode

Use `--prd` (story mode) when:
- You have a well-defined feature with discrete, ordered tasks
- Each task is completable in one iteration
- You want checkbox-based completion tracking

Use `--mission` (SPARK mode) when:
- You have a high-level goal without predefined task breakdown
- The agent should generate and manage its own tasks
- Work is open-ended (research, optimization, exploration)
- You want score-based progress tracking instead of checkboxes

### Writing a Mission File

```markdown
# Mission: [Name]

## Goal
[1-3 sentences: what does success look like?]

## Success Criteria
- [Measurable condition 1]
- [Measurable condition 2]

## Constraints
- [Limits, scope, what NOT to do]

## Context
[Background info, links, prior knowledge]

## Verification
[Optional: command to run or method to check progress]
```

> **Important:** Do not use `## ` (h2 headings) inside code fences in mission files.
> The parser uses `## ` as section boundaries and will truncate content after any
> `## ` found inside a fenced code block. Use `# ` (h1) for comments inside code blocks instead.

> **Dashboard visibility:** Missions appear in the web dashboard only when both
> `{directory}/ralph-loop.json` (full config) and `CONFIG/ralph-loops/{id}.json`
> (thin pointer) exist. When you run a mission via CLI (`--mission`), the engine
> auto-registers it. If you create a mission.md manually without running it,
> use the dashboard UI to create the loop, or the mission will be invisible.

### Running a Mission

```bash
# Basic mission run
npx tsx scripts/ralph/ralph.ts --mission path/to/mission.md --agent claude

# With more iterations and verbose output
npx tsx scripts/ralph/ralph.ts --mission path/to/mission.md --agent claude --max-iterations 50 --verbose

# Dry run to see the assembled prompt
npx tsx scripts/ralph/ralph.ts --mission path/to/mission.md --dry-run
```

All standard Ralph flags work: `--model`, `--timeout`, `--delay`, `--dry-run`, `--verbose`, `--verify-edits`.

### Runtime Files

The mission creates these files in the mission directory:

| File | Purpose | Who Writes |
|------|---------|-----------|
| `mission.md` | Goal and criteria (read-only) | Human |
| `mission-tasks.md` | Agent-managed task list | Agent |
| `progress.md` | Append-only iteration log | Agent |
| `guardrails.md` | Anti-patterns | Agent + Human |
| `steering.md` | Human runtime directives | Human |
| `mission-state.json` | Structured iteration history | Loop engine |

### How the Loop Exits

- **COMPLETE**: Agent outputs `<mission>COMPLETE</mission>` AND LLM-judge confirms success criteria met
- **Max iterations**: Reached `--max-iterations` limit
- **STUCK**: 3 consecutive iterations with no score improvement (writes `STUCK` file for human review)
- **STOP**: Human creates a `STOP` file in the mission directory

### Score and Self-Evaluation

Each iteration, the agent outputs a structured self-evaluation:

```xml
<spark-eval score="45" trend="improving" task="Drafted market analysis section">
Strategy is working. Criteria #1 is met. Need to focus on financial projections next.
</spark-eval>
```

- `score`: 0-100, honest estimate of progress toward ALL success criteria
- `trend`: `improving`, `stagnating`, or `declining`
- `task`: one-line description of what was attempted

The loop engine records this in `mission-state.json` for progress tracking and circuit breaker logic.

### Resuming a Mission

Missions resume automatically. If you stop a mission (Ctrl+C, crash, or max iterations), just
run the same command again. The loop reads `mission-state.json` and picks up from the next iteration.

### Steering and Guardrails

Same as PRD mode -- create `steering.md` for priority directives, `guardrails.md` for anti-patterns.
The agent reads both each iteration.

## Evolve Mode (Ratchet Pattern)

Evolve Mode runs the agent in a loop with an **external deterministic evaluator**.
After each iteration, the evaluator scores the workspace. If the score improves,
the changes are kept. If not, they are automatically reverted (ratchet pattern).

### When to Use Evolve Mode

Use `--evolve` when:
- You have a **measurable, deterministic objective** (test coverage, benchmark speed, trading strategy score, linter errors)
- You want **automatic revert** of bad iterations (no manual cleanup)
- The evaluation can run as a standalone command (outputs JSON)
- You want the score to only go up, never down

Use `--mission` instead when:
- The goal is subjective or hard to score deterministically
- You want the agent to self-evaluate rather than using an external scorer
- The task is exploratory (research, writing, open-ended optimization)

Use `--prd` instead when:
- You have discrete, ordered stories with checkboxes
- Completion is binary (done/not done), not a numeric score

### Writing an Evolve File

Create an `evolve.md` in your project directory:

```markdown
# Evolve: [Name]

## Goal
[What the agent should optimize, in 1-3 sentences]

## Verification
[Command that outputs JSON: {"passed": bool, "score": number, "message": string}]

## Constraints
- [What the agent must NOT modify]
- [Behavioral limits]

## Context
[Background info, file descriptions, existing architecture]
```

Required sections: `## Goal` and `## Verification`.
Optional sections: `## Constraints` and `## Context`.

The Constraints section is critical -- without it, the agent may "improve" the
score by weakening the evaluator or changing test fixtures.

### Writing an Evaluator

The evaluator is any executable that outputs JSON to stdout:

```json
{"passed": true, "score": 72.5, "message": "Coverage: 72.5%, 145/200 lines"}
```

| Field | Type | Description |
|-------|------|-------------|
| `passed` | boolean | Whether the goal is fully met (triggers loop completion) |
| `score` | number | Numeric score (higher = better, used for ratchet comparison) |
| `message` | string | Human-readable summary (shown to agent next iteration) |

**Composite scoring** is strongly recommended for multi-objective problems.
Weight the components based on what matters most:

```
score = profit * 0.50 + sharpe * 0.35 + winrate * 0.10 + drawdown * 0.05
```

**Degenerate case handling**: always return `score: 0` for invalid states
(zero trades, compilation errors, timeout). Never return NaN or crash.

**Passed threshold**: set this to your actual target. `passed: true` triggers
early loop completion -- if set too low, the loop stops prematurely.

### Running the Evolve Loop

```bash
# Basic run
npx tsx scripts/ralph/ralph.ts --evolve path/to/evolve.md --agent claude

# With more iterations and verbose output
npx tsx scripts/ralph/ralph.ts --evolve path/to/evolve.md --agent claude --max-iterations 20 --verbose

# Dry run to inspect the assembled prompt
npx tsx scripts/ralph/ralph.ts --evolve path/to/evolve.md --dry-run
```

All standard Ralph flags work: `--model`, `--timeout`, `--delay`, `--verbose`,
`--max-iterations`, `--stuck-threshold`.

### Monitoring Progress

**From CLI:**
```bash
cat RALPH/my-project/evolve-state.json
```

Check `bestScore` and the `history` array. Each entry shows `kept: true/false`.

**From Dashboard:**
Navigate to Ralph Loops page. Evolve loops show with an "EVOLVE" badge.

**To stop gracefully:**
```bash
touch RALPH/my-project/STOP
```

### How the Ratchet Works

```
Iteration 1: agent modifies workspace
             evaluator scores: 30
             30 > 0 (baseline) -> KEEP, git tag evolve-best-1
             bestScore = 30

Iteration 2: agent modifies workspace
             evaluator scores: 25
             25 <= 30 (best) -> REVERT to evolve-best-1
             bestScore = 30 (unchanged)

Iteration 3: agent modifies workspace (starts from iter-1 state)
             evaluator scores: 55
             55 > 30 (best) -> KEEP, git tag evolve-best-3
             bestScore = 55
```

Before the first iteration, the evaluator runs once to establish a **baseline
score**. This prevents the ratchet from accepting a first iteration that is
actually worse than the starting state.

### Circuit Breaker and STUCK Recovery

If N consecutive iterations are reverted (default: 3, configurable via
`--stuck-threshold`), the loop writes a `STUCK` file and halts.

To recover:
1. Review the workspace and `evolve-state.json` history
2. Adjust constraints, add hints to evolve.md, or modify guardrails.md
3. Delete the `STUCK` file
4. Re-run the command -- it resumes from the current best state

### Runtime Files

| File | Purpose | Who Writes |
|------|---------|-----------|
| `evolve.md` | Goal, constraints, context (read-only) | Human |
| `evolve-state.json` | bestScore, iteration history | Loop engine |
| `progress.md` | Agent's iteration log | Agent |
| `ralph-loop.json` | Dashboard registration | Loop engine |
| `guardrails.md` | Anti-patterns | Agent + Human |
| `steering.md` | Human runtime directives | Human |
| `STOP` | Create to halt gracefully | Human |
| `STUCK` | Written by circuit breaker | Loop engine |

### Evolve vs Mission vs PRD at a Glance

| Aspect | PRD | Mission | Evolve |
|--------|-----|---------|--------|
| Input file | PRD with stories | mission.md | evolve.md |
| Task breakdown | Human-defined stories | Agent-generated | N/A (single goal) |
| Scoring | Checkbox completion | Agent self-score | External evaluator |
| Auto-revert | No | No | Yes (ratchet) |
| Best for | Defined features | Open-ended goals | Measurable optimization |
| Completion | All checkboxes done | LLM judge confirms | `passed: true` from evaluator |

For detailed evaluator examples and production best practices, see the
ExSecAI-evolve skill documentation and `scripts/ralph/examples/evolve-backtest/`.

## References

- [Geoffrey Huntley's Ralph Wiggum Page](https://ghuntley.com/ralph/)
- [snarktank/ralph](https://github.com/snarktank/ralph) - Reference implementation
- [Getting Started With Ralph](https://www.aihero.dev/getting-started-with-ralph)
- [11 Tips For AI Coding With Ralph Wiggum](https://www.aihero.dev/tips-for-ai-coding-with-ralph-wiggum)
