---
name: exsecai-workflow
description: Create, generate, execute, monitor, and troubleshoot multi-phase multi-agent workflows
tags: [workflow, phases, branches, gates, orchestration, brief]
user-invocable: true
---

# ExSecAI Workflow Skill

Create, manage, execute, and monitor multi-phase multi-agent workflows.

## Quick Start (3 Steps)

### Step 1: Write a brief

Create `project-brief.md` in a new workflow folder:

```markdown
# Project: Coffee Shop Business Plan

## Overview
Create a business plan for opening a specialty coffee shop in downtown Springfield, MA.

## Objectives
- Analyze local market and competition
- Develop financial projections
- Create investor-ready business plan document

## Constraints
- Budget under $200K startup capital
- Downtown Springfield location focus

## Agents
### Market Researcher
Role: Research local demographics, competition, and market demand

### Financial Analyst
Role: Create financial projections and break-even analysis

### Business Writer
Role: Compile findings into professional business plan document

## Phases

### Phase 1: Research
#### Branches
- **Market Analysis**: Analyze local demographics, foot traffic, competition within 5 miles (Agent: Market Researcher, Iterations: 10)
- **Financial Research**: Research startup costs, pricing models, revenue benchmarks (Agent: Financial Analyst, Iterations: 8)
#### Gate: Research Quality
- Criteria: All competitors within 5 miles identified with pricing
- Criteria: Startup cost breakdown with cited sources
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Financial Model (after: 1)
#### Branches
- **Projections**: Build 3-year P&L, cash flow, break-even analysis (Agent: Financial Analyst, Iterations: 10)
#### Gate: Financial Completeness
- Criteria: 3-year projections with monthly granularity for year 1
- Criteria: Break-even point calculated with assumptions stated
- On Fail: retry_branch
- Max Retries: 1

### Phase 3: Document Assembly (after: 2)
#### Branches
- **Business Plan**: Compile all research and financials into investor-ready document (Agent: Business Writer, Iterations: 8)
#### Gate: Document Quality
- Criteria: Executive summary, market analysis, financials, and appendix sections present
- Criteria: All financial figures consistent with Phase 2 projections
- On Fail: halt
- Max Retries: 1
```

### Step 2: Create and generate the workflow

**Via dashboard:** Workflows page -> New -> paste brief or pick a template -> Generate.

**Via API:**
```bash
# Create
curl -X POST http://127.0.0.1:3001/api/workflows \
  -H "Content-Type: application/json" \
  -d '{"name": "coffee-shop-plan", "briefContent": "# Project: Coffee Shop..."}'

# Generate scaffold from brief
curl -X POST http://127.0.0.1:3001/api/workflows/coffee-shop-plan/generate
```

This produces the full directory structure: branch PRDs, agent personas, gate evaluators, config files.

### Step 3: Start and monitor

```bash
# Start
curl -X POST http://127.0.0.1:3001/api/workflows/coffee-shop-plan/start

# Check status
curl http://127.0.0.1:3001/api/workflows/coffee-shop-plan | jq '{status: .state.status, phase: .state.currentPhase}'

# Watch branches
curl http://127.0.0.1:3001/api/workflows/coffee-shop-plan/branches | jq '.[] | {id, status}'

# View execution log
curl http://127.0.0.1:3001/api/workflows/coffee-shop-plan/log | jq '.lines[-10:]'
```

The orchestrator runs phases in order, starts branches (Ralph loops) in parallel, evaluates gates, retries on failure, and advances automatically.

---

## When to Use Workflows vs Ralph Loops

| Scenario | Use |
|----------|-----|
| Single feature, one context stream | Ralph loop |
| One document or report | Ralph loop or task |
| Multi-phase project (research -> build -> package) | Workflow |
| Parallel research from multiple angles | Workflow |
| Quality gates between stages | Workflow |
| 10+ deliverables across agent specializations | Workflow |

**Core principle:** Phases are sequential (or DAG-ordered). Branches within a phase are parallel. Gates guard phase transitions.

---

## CREATE -- Writing the Brief

The brief is the input that drives everything. A good brief produces a good workflow.

### Interview Process

When helping a user plan a workflow, gather:
1. **Project name and description** -- what are we building?
2. **Objectives** -- what deliverables do we need?
3. **Constraints** -- budget, timeline, domain rules
4. **Phases** -- what sequential stages make sense?
5. **Branches per phase** -- what parallel tracks within each phase?
6. **Agent assignments** -- scan `AGENTS/*.md` for existing personas
7. **Gate criteria** -- how do we evaluate each phase's output?

### Design Heuristics

**Branch count per phase:**
- 1 branch: Single agent, single deliverable
- 2-3 branches: Parallel perspectives or independent deliverables
- 4+ branches: Use sparingly -- more branches = more gate complexity

**Iteration count per branch:**
- 5: Simple single-document (email, summary)
- 8-10: Standard content (article, presentation)
- 12-15: Research-heavy or multi-artifact work

**Gate criteria rules:**
- Every criterion MUST be objectively verifiable by an AI evaluator
- BAD: "Good quality research"
- GOOD: "All competitors within 5 miles identified and profiled with pricing"
- 2-4 criteria per gate -- too many dilutes evaluation focus

**Failure action (`actionOnFail`):**
- `retry_branch`: Branches can self-correct from gate feedback (most common)
- `halt`: Human intervention needed (legal review, budget decision)

### Brief Format

```markdown
# Project: {name}

## Overview
{description}

## Objectives
- {objective 1}
- {objective 2}

## Constraints
- {constraint 1}

## Agents
### {Agent Name}
Role: {role description}

## Skills
- {skill-name}

## Phases

### Phase {N}: {Phase Name}
#### Branches
- **{Branch Name}**: {description} (Agent: {agent-name}, Iterations: {N})
#### Gate: {Gate Name}
- Criteria: {criterion}
- On Fail: retry_branch
- Max Retries: 2
```

### Phase Topology (DAG)

Use `(after: N, M)` in phase headers to specify dependencies:

```markdown
### Phase 1: Discovery
### Phase 2: Market Research (after: 1)
### Phase 3: Technical Research (after: 1)
### Phase 4: Strategy (after: 2, 3)
```

Without `(after:)`, phases default to depending on the previous one (linear chain).

**Topology patterns:**

```
Linear:     P1 -> P2 -> P3 -> P4

Diamond:        P1
               / \
              P2  P3
               \ /
                P4

Parallel:   P1  P2  P3
             \  |  /
               P4
```

Set `parallelPhases: true` in `workflow.json` to execute independent phases concurrently.

### Templates

Pre-built brief templates, shipped in `scripts/supervisor/templates/workflow-briefs/`
and seeded on boot into `DATA_ROOT/WORKFLOWS/.templates/` (what the picker reads):

| Template | Description |
|----------|-------------|
| `business-plan.md` | Market research, operations, financials, investor docs |
| `lecture-preparation.md` | Research, content, materials, packaging |
| `deep-research-paper.md` | Multi-source research, analysis, paper writing |
| `product-development.md` | Discovery, design, implementation, launch |
| `academic-thesis.md` | Literature review, methodology, writing, defense prep |
| `strategic-planning.md` | Environmental scan, strategy, implementation plan |
| `event-planning.md` | Venue, logistics, marketing, execution |
| `investment-due-diligence.md` | Market, financial, legal, operational analysis |
| `legal-case-prep.md` | Research, analysis, document preparation |
| `curriculum-development.md` | Needs analysis, design, content creation, assessment |
| `small-model-doc-pipeline.md` | Research -> analysis -> document, tuned for a local 9B model |
| `small-model-build-pipeline.md` | Research -> architecture -> build, tuned for a local 9B model |

Create from template: `POST /api/workflows { name: "My Plan", templateName: "business-plan.md" }`

Two of the templates are tuned for **small local models** (`small-model-doc-pipeline.md`,
`small-model-build-pipeline.md`): one branch per phase, <=2 gate criteria, serial
phases. Read **`references/small-models.md`** before running a workflow on a
llama-swap model -- the defaults are for a strong hosted judge, and a 9B model
needs the model set, `maxParallelBranches:1`, and a `verify.cmd` on every gate.

### Available Skills

Skills branches can invoke (from `qwen-skills-import/`): research-master, pdf-master, excel-master, word-master, presentation-designer, financial-analyst, data-visualizer, article-writer, pptx-master.

---

## GENERATE -- Brief to Scaffold

```
POST /api/workflows/:id/generate
```

The generator parses `project-brief.md` and creates:

```
WORKFLOWS/{name}/
  project-brief.md         # (preserved) Your brief
  workflow.json             # (generated) Execution config
  steering.md              # (generated) Runtime directives (empty)
  agents/                   # (generated) One .md per agent persona
  branches/
    branch-1a/
      prd.md                # (generated) Ralph PRD
      PROMPT.md             # (generated) Agent prompt template
      context/              # (empty) Branch-specific context
    branch-1b/
      ...
  context/                  # (empty) Shared context documents
  output/                   # (empty) Top-level deliverables
  synthesis/                # (empty) Gate synthesis outputs
```

### Post-Generation Checklist

1. **Review branch PRDs** -- every item MUST use `- [ ]` checkbox format. Plain bullets are untracked by Ralph.
2. **Review agent personas** -- ensure each describes the role accurately
3. **Add context documents** to `context/` or branch-specific `context/` folders
4. **Set maxParallelBranches** -- default 1 (sequential); increase for parallel execution
5. **Set budget** if needed to prevent runaway costs

---

## RUN -- Execute Workflow

```
POST /api/workflows/:id/start
```

### Execution Flow

1. **Phase ordering**: Topological sort of `dependsOn` arrays
2. **Branch startup**: Pending branches start as Ralph loops, limited by `maxParallelBranches`
3. **Polling**: Status checked every 5 seconds; queued commands (pause/play/stop/skip) processed
4. **Branch completion**: When all branches finish, gate evaluation begins
5. **Gate pass**: Optional synthesis runs, then next phase starts
6. **Gate fail + retry**: an actionable remediation is written where THIS branch's
   engine re-reads it, and the branch runs again (retries counted against
   `maxRetries`):
   - **prd / gan** -> an unchecked `US-GATE-<n>` story appended to the branch PRD,
     one checkbox per FAILED criterion (a met one is not re-worked).
   - **goal** -> `branches/<id>/steering.md` (read and blanked each iteration).
   - **evolve** -> `branches/<id>/guardrails.md`.
   The human-readable `gate-feedback-{N}.md` is still written as a durable record.
7. **Gate fail + halt**: Workflow halts if retries exhausted or `actionOnFail = halt`
8. **Done**: All phases complete -> workflow status = `complete`

Each phase records WHY it stopped in `stoppedBy` (`gate_passed`, `verify_passed`,
`no_gate`, `branch_failed`, `gate_exhausted`, `gate_evaluator_failed`,
`all_branches_skipped`), and a halted workflow sets `haltReason` +
`haltDetails`. `gate_evaluator_failed` means the judge could not be RUN or parsed
(three retries first) -- an outage, NOT a verdict on the work.

### Branch Auto-Restart

Crashed Ralph loops auto-retry up to 3 times with exponential backoff (~5s, ~10s, ~20s). After 3 failures: branch permanently failed.

### Steering Directives

Write to `steering.md` (checked every poll cycle). ONLY TWO directives are
implemented -- anything else is parsed solely to log `[WARN] ... not implemented`,
so do not rely on it:

| Directive | Effect |
|-----------|--------|
| `HALT` | Stop workflow immediately |
| `SKIP_PHASE phase-1` | Skip a specific phase |

```bash
# Via API
curl -X PUT http://127.0.0.1:3001/api/workflows/:id/steering \
  -H "Content-Type: application/json" \
  -d '{"content": "SKIP_PHASE phase-3"}'
```

Per-branch **pause / play / stop / skip** are queued dashboard COMMANDS, not
steering directives -- use the branch endpoints below, not `steering.md`.

### Gate Evaluation

A gate has TWO layers. Layer (a), `gate.verify.cmd`, is a MECHANICAL check that
runs FIRST and short-circuits: an exit-code command (split on whitespace, no
shell, cwd = the workflow dir) that answers "did the branches produce anything"
in milliseconds, before any model is paid. The generator emits one per gate
(`node check-branch-output.js branches/<id> ... --min-bytes N`, copied into the
workflow folder). A non-zero exit fails the gate outright; exit 0 with criteria
present falls through to the judge. It is a PRECONDITION, not a replacement.

Layer (b), the judge (a Pi agent, on the gate `evaluator` persona and the
workflow/phase `model`), receives the criteria + each branch's progress and
output, and returns:

```json
{
  "verdict": "pass",
  "reasoning": "All criteria met",
  "criteriaResults": [{"criterion": "...", "met": true, "evidence": "..."}],
  "feedback": ""
}
```

On failure the remediation is written where this branch's engine re-reads it
(see RUN step 6) and `gate-feedback-{N}.md` is kept as a durable record. If the
judge cannot be run or its output cannot be parsed, the gate re-spawns it up to
3 times, then halts with `haltReason: gate_evaluator_failed` -- an outage, never
a content verdict.

Author a `verify.cmd` by hand in `workflow.json` under `gate.verify` for any
phase that has a cheap mechanical precondition (a file exists, `npm test` exits
0). See **`references/small-models.md`** -- it matters most for small local
models, which are likeliest to produce nothing or off-target output.

### Synthesis

If `gate.synthesis.enabled = true`, after a gate passes the orchestrator collects branch outputs and merges them via a synthesis agent into `synthesis/synthesis-{phaseId}.md`.

### Budget Enforcement

Set `budget` in workflow.json. After each phase, if `cost.total >= budget`, the workflow halts.

---

## MONITOR -- Check Status

```bash
# Full status
curl http://127.0.0.1:3001/api/workflows/:id

# Branch detail
curl http://127.0.0.1:3001/api/workflows/:id/branches

# Execution log (last 200 lines)
curl http://127.0.0.1:3001/api/workflows/:id/log

# Branch Ralph log
curl http://127.0.0.1:3001/api/workflows/:id/branches/:branchId/log

# Deliverables
curl http://127.0.0.1:3001/api/workflows/:id/output
```

### Status Values

**Workflow:** `idle` | `running` | `halted` | `complete` | `failed`

**Branch:** `pending` | `running` | `paused` | `complete` | `failed` | `skipped`

**Gate:** `pending` | `evaluating` | `passed` | `failed`

### Branch Controls

| Action | Endpoint |
|--------|----------|
| Pause | `POST /:id/branches/:branchId/pause` |
| Resume | `POST /:id/branches/:branchId/play` |
| Stop | `POST /:id/branches/:branchId/stop` |
| Skip | `POST /:id/branches/:branchId/skip` |

---

## REBUILD -- Start Over from Brief

When generated artifacts are fundamentally broken, rebuild preserves your brief and context but regenerates everything else.

```
POST /api/workflows/:id/rebuild
Body: { "preserveGuardrails": true }
```

**Preserved:** `project-brief.md`, `context/`, `branches/*/context/`, `guardrails.md`

**Deleted + regenerated:** `workflow.json`, `workflow-state.json`, `agents/`, branch PRDs, Ralph state/logs, `output/`, `synthesis/`

**When to rebuild:** Broken PRD structure, major brief revision, inconsistent state from failed fixes.

**When NOT to rebuild:** Minor PRD edit, gate criteria tweak, single persona fix.

---

## DEBUG -- Troubleshooting

**Gate parse failure ("Failed to parse evaluator output"):**
Edit gate-evaluator persona to emphasize: "Output EXACTLY this JSON. No markdown fences."

**Branches working on wrong content:**
Branch PRDs lack explicit scope. Edit each branch PRD with exact topic and deliverables.

**Workflow halted unexpectedly:**
Check `GET /:id/log`. Common causes: budget exceeded, gate retries exhausted, HALT in steering.md, branch permanently failed.

**Branch permanently failed (3 restarts):**
Check `GET /:id/branches/:branchId/log`. Common: Pi CLI not on PATH, PRD missing, agent persona missing.

**Gate always passes or always fails:**
Passes too easily: criteria are subjective. Fails too easily: branches not producing expected artifacts. Make criteria specific and match branch PRD scope.

**Stories stuck at 0/N:**
Branch PRD uses `- item` instead of `- [ ] item`. Ralph requires checkbox format.

**Workflow stuck in "running":**
Gate evaluation may have hung. Check workflow.log. `POST /:id/stop` then restart.

### Key Files to Inspect

| File | Contains |
|------|----------|
| `workflow.log` | Phase starts, branch events, gate verdicts |
| `branches/{id}/ralph-loop.log` | Ralph iteration details |
| `branches/{id}/progress.md` | Story completion status |
| `branches/{id}/gate-feedback-{N}.md` | Rework instructions from gate |
| `workflow-state.json` | Full runtime state |
| `steering.md` | Active runtime directives |

---

## Best Practices

1. **Start from a template** when a similar project type exists. Customize rather than write from scratch.
2. **Gate criteria must be specific and measurable.** "Demographics covers target radius with population counts" beats "good research."
3. **Set maxParallelBranches=1 for testing.** Verify one branch works, then scale up.
4. **Use steering.md for runtime corrections** without stopping the workflow.
5. **Seed branch PRDs with explicit scope.** Vague PRDs cause branches to diverge.
6. **Use synthesis for phases with 3+ branches** producing partial results that need merging.
7. **Phase 1 should be research/foundation.** Weak foundations cascade failures through later phases.
8. **Keep 2-4 branches per phase max.** Too many overwhelm gate evaluation.
9. **Review gate feedback files** when a phase retries. They explain exactly what needs fixing.
10. **Completed branches can be extended.** Add new `- [ ]` stories to a branch PRD, then `POST /:id/branches/:branchId/play`.

---

## REST API Reference

All endpoints under `/api/workflows`. `:id` accepts workflow ID or folder name.

### Lifecycle

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | List all workflows |
| POST | `/` | Create `{ name, briefContent?, templateName? }` |
| GET | `/:id` | Full detail + state + brief + steering |
| PUT | `/:id` | Update workflow.json fields |
| DELETE | `/:id` | Delete workflow and folder |
| POST | `/:id/generate` | Generate scaffold from brief |
| POST | `/:id/start` | Start execution |
| POST | `/:id/stop` | Stop execution |
| POST | `/:id/rebuild` | Rebuild from brief |

### Branches

| Method | Path | Description |
|--------|------|-------------|
| GET | `/:id/branches` | List with Ralph loop detail |
| POST | `/:id/branches/:branchId/pause` | Pause branch |
| POST | `/:id/branches/:branchId/play` | Resume branch |
| POST | `/:id/branches/:branchId/stop` | Stop branch |
| POST | `/:id/branches/:branchId/skip` | Skip branch |

### Content

| Method | Path | Description |
|--------|------|-------------|
| PUT | `/:id/brief` | Update brief content |
| PUT | `/:id/steering` | Update steering directives |
| GET | `/:id/agents` | List agent personas |
| PUT | `/:id/agents/:name` | Update agent persona |
| GET | `/:id/context` | List shared context files |
| POST | `/:id/context/upload` | Upload context docs (multipart, max 20) |

### Output and Logs

| Method | Path | Description |
|--------|------|-------------|
| GET | `/:id/log` | Workflow log (last 200 lines) |
| GET | `/:id/branches/:branchId/log` | Branch Ralph log |
| GET | `/:id/output` | List deliverable files |
| GET | `/:id/output-content/*` | Read output file |
| PUT | `/:id/output-content/*` | Save output file |

### Templates and Layout

| Method | Path | Description |
|--------|------|-------------|
| GET | `/templates` | List brief templates |
| GET | `/:id/layout` | Visual editor positions |
| PUT | `/:id/layout` | Save editor positions |

## Reference: workflow.json Schema

**Top-level:** `id`, `name`, `version`, `model` (null=inherit the app default;
`provider/modelId`, drives the gate judge + synthesis + every branch that does
not pin its own), `budget` (null=unlimited), `budgetAction`, `maxParallelBranches`,
`parallelPhases` (false=run independent phases serially, the default; true only
against a backend that serves concurrent agents -- a single-slot local model
queues and times out), `context.sharedDir`, `context.skills[]`

**Phase:** `id` (phase-N), `name`, `dependsOn[]`, `branches[]`, `gate`

**Branch:** `id` (branch-Na), `name`, `agent`, `agentPersona`, `mode`
(`prd` default | `goal` | `evolve` | `gan`), `model` (pins THIS branch, overrides
the workflow default), `prdFile`, `contextDir`, `maxIterations`, `timeout`, `delay`

**Gate:** `id` (gate-N), `evaluator`, `criteria[]`, `verify.cmd` (layer (a)
mechanical check), `actionOnFail`, `maxRetries`, `synthesis.enabled`,
`synthesis.agent`, `synthesis.outputFile`

> **Changing the model after a branch has already run:** the branch loop keeps
> its config across restarts, so edit `workflow.json`, then the branch picks up
> the new `model`/persona/timeout on its next start (a branch that is RUNNING
> keeps its old config until it stops). Editing a completed/halted workflow's
> `phases` also survives -- but a running `runWorkflow` reads `workflow.json`
> ONCE at start, so a mid-run edit takes effect only on the next start.

## Reference: workflow-state.json

Runtime state (auto-managed). Key fields:

- `status`: idle | running | halted | complete | failed
- `haltReason` + `haltDetails`: WHY a halted workflow stopped (e.g.
  `phase_failed`, `gate_evaluator_failed`, `steering_halt`, `user_stopped`,
  `budget_exceeded`)
- `currentPhase`: ID of executing phase
- `cost.total` / `cost.budget`: Budget tracking
- `phases[id].status` + `phases[id].stoppedBy`: per-phase outcome (`gate_passed`,
  `verify_passed`, `no_gate`, `branch_failed`, `gate_exhausted`,
  `gate_evaluator_failed`, `all_branches_skipped`)
- `phases[id].branches[id].status`: Per-branch status
- `phases[id].branches[id].restarts`: Auto-restart count
- `phases[id].gate.attempts[]`: Full gate evaluation history with verdicts and feedback
