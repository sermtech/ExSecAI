# PRD mode -- reference

WHAT   Story-driven loop. You write user stories with `- [ ]` checkboxes; the
       loop works the lowest-priority incomplete story each iteration.
WHY    Use when the work decomposes into discrete, individually-checkable steps.
WHERE  `prd.md` in a git repo. State: `progress.md`, `guardrails.md`,
       `ralph-state.json`, optional `steering.md`.

## PRD Mode -- Quick Start (User Stories + Checkboxes)

### Step 1: Write a PRD

Create a `prd.md` file (MUST be named exactly `prd.md`) in a project directory:

```markdown
# PRD: Add Health Check Endpoint
Branch: ralph/health-check

## Overview
Add a /health endpoint that returns server status.

## Verification
Command: npm test && npx tsc --noEmit
Method: test + typecheck

## Stories

### US-001: Create health route handler [Priority: 1]
Implement GET /api/health returning JSON with status, uptime, and version.

**Acceptance Criteria:**
- [ ] Route file created with GET /api/health handler
- [ ] Returns JSON with status, uptime, version fields
- [ ] Typecheck passes

---

### US-002: Register route and add test [Priority: 2]
Wire up the route in the server and add a test.

**Acceptance Criteria:**
- [ ] Route imported and registered in server
- [ ] Endpoint returns 200
- [ ] Test verifies status code and response shape
- [ ] All tests pass

---
```

### Step 2: Register the loop (MANDATORY -- HARD FAILURE)

Writing `prd.md` to disk does NOT create or register the loop.
Until registered, the loop will NOT appear in the dashboard and CANNOT be started.

**Via dashboard:** Ralph Loops page -> New Loop -> paste PRD, pick agent, set directory.

**Via API (agents: use this):**
```bash
curl -X POST http://127.0.0.1:3001/api/ralph-loops \
  -H "Content-Type: application/json" \
  -d '{"name": "Health Check", "directory": "/absolute/path/to/RALPH/my-project", "agent": "claude", "prdContent": "..."}'
```
Verify: response must be HTTP 201 with an `"id"` field. If no `id` is returned, registration failed.

**Via CLI (no dashboard needed - also auto-registers):**
```bash
npx tsx scripts/ralph/ralph.ts --prd RALPH/my-project/prd.md --agent claude
```

### Step 3: Start and monitor

```bash
# Start
curl -X POST http://127.0.0.1:3001/api/ralph-loops/<id>/start

# Check progress
curl http://127.0.0.1:3001/api/ralph-loops/<id> | jq '{status, storiesDone, storiesTotal}'

# Watch output
curl http://127.0.0.1:3001/api/ralph-loops/<id>/output | jq '.lines[-10:]'
```

The loop runs autonomously. Each iteration picks the next story, implements it, verifies, commits, and exits. A fresh context starts for the next story.

## Writing Good PRDs

Before drafting a PRD from scratch, check `references/recipes.md` -- the
"PRD-mode project recipes" section has 12 ready-to-adapt project skeletons
(REST API, full-stack feature, migration, ETL, package, test-harness, worker;
grant, business plan, PRISMA review, article, campaign) plus PRD authoring
primitives (Spec-Kit phase structure + the four gate archetypes). Match the
user's project to a skeleton and adapt it rather than starting blank.

### Task Sizing -- The Most Important Factor

Each story must fit in one context window (~10 minutes of agent work).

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

- Include "Typecheck passes" in every story
- Include specific test commands: `npm test -- --grep "auth"`
- Include specific file paths when helpful: "Update src/routes/index.ts"
- Avoid subjective criteria: "looks good" is not verifiable
- All verification paths should be relative to the project directory (`./src/index.ts`, not `RALPH/project/src/index.ts`). The agent CWD is already the project directory.
- For subjective stories, add `Review: llm-judge` (see Resilience Features)

### Model and Harness Per Story

A loop runs every story on its `--agent` and `--model` unless the PRD says
otherwise. Two directives override that -- the point being that a research or
scaffolding story does not need the model the hard story needs.

```markdown
## Defaults
Harness: claude
Model: claude-sonnet-4-6

## Stories

### US-001: Research prior art [Priority: 1]
Model: claude-haiku-4-5

**Acceptance Criteria:**
- [ ] Findings written to notes.md

### US-002: Implement the tricky part [Priority: 2]
Model: claude-opus-4-8

**Acceptance Criteria:**
- [ ] It works

### US-003: Bulk edits on the pi harness [Priority: 3]
Harness: pi
Model: claudebridge-local/claude-haiku-4-5

**Acceptance Criteria:**
- [ ] All files migrated
```

**US-003's model is written `provider/id` and the others are bare. That is
required, not stylistic** -- see the prefix rule below.

Precedence: story line > `## Defaults` > CLI flags. **Model and harness resolve
independently** -- US-001 above runs Haiku on the `claude` harness it inherited,
because naming a model does not drag a harness with it.

`Harness:` takes `pi`, `claude` or `generic`, and accepts `claude-code` as a
second spelling of `claude`. `generic` needs the loop to have been started with
`--generic-cmd` (a story cannot supply one) and is refused outright in GAN mode,
whose generator has no generic runtime.

**The provider prefix means different things per harness.** This is the easiest
way to kill a story, so check it before writing any `Model:` line:

| Harness | What it does with `provider/modelId` |
|---|---|
| `claude` | **Strips the prefix**, passes the bare id to the CLI. `anthropic/claude-haiku-4-5` == `claude-haiku-4-5`. |
| `pi` | **Resolves it against pi's `models.json`** and ABORTS the iteration if absent. `anthropic/` is NOT a pi provider on a default install. |
| `generic` | **Ignores the model completely** -- `GenericAdapter` never passes one to its command. |

List the providers your pi registry actually declares:

```bash
node -e "const d=require(require('os').homedir()+'/.pi/agent/models.json');
for(const [p,v] of Object.entries(d.providers))
  console.log(p, (v.models||[]).map(m=>m.id).join(' '))"
```

`--dry-run` now reports this for every story -- the only place it can be
checked, since pi resolves the model inside the spawned agent:

```
[DRY RUN] Story runtime resolution:

  US-002  harness=pi
    model: "anthropic/claude-opus-5" is NOT in the pi registry's models.json
           -- the run aborts unless an extension provides it
```

A missing pi model is a WARNING, not a refusal: extensions register providers at
runtime, so `models.json` is a lower bound on what will resolve.

Three more things worth knowing:

- **A misspelled harness stops the loop at start-up**, naming the story, before
  any iteration runs. A misspelled *model* is only ever a dry-run warning -- on
  a real run it fails on that story's first iteration and spends one of its
  three strikes.
- **Write both on their own line**, never as a checkbox. See Critical Rule 2.
- **This covers the generator only.** The GAN critic and planner still run on the
  loop-wide model. The `Review: llm-judge` judge and the lesson cleanup run on
  the PRD's model (`## Defaults` Model:/Harness:, else the CLI), NOT a story's own
  `Model:`; override per role with `Judge-Model:` / `Judge-Harness:` /
  `Judge-Thinking:` and `Consolidation-Model:` / `-Harness:` / `-Thinking:`. The
  judge is a read-only verifier of the files on disk; a FAIL
  reopens the story's boxes and appends its reasons to `progress.md`.

Each iteration logs what it resolved, so `ralph-loop.log` shows what actually ran:

```
 Next: US-001: Research prior art
 Harness: claude | Model: anthropic/claude-haiku-4-5
```

### Story Verification Lifecycle

Every story's acceptance criteria should follow four phases. Not all phases apply to every domain, but every story MUST have at least Phase 1 (gates) and Phase 2 (measured dimensions).

#### Phase 1: Validation Gates (binary pass/fail)

Gates MUST pass before any scoring. A failed gate = failed story, no partial credit.

| Domain | Example Gates |
|--------|--------------|
| Coding | Build succeeds, tests pass, typecheck clean |
| Business | Required sections exist (problem, solution, market, financials) |
| Design | Renders without JS errors, page loads under 5s |
| Writing | Word count in range, all required sections present |
| Research | Abstract + methodology + findings + conclusion present |

#### Phase 2: Measured Dimensions (quantitative, script-computable)

Scores a script can compute without human judgment.

| Domain | Example Dimensions |
|--------|-------------------|
| Coding | Test coverage %, lint error count, type error count |
| Business | Competitor count >= 3, financial projections contain numbers |
| Design | WCAG violations (axe-core), Lighthouse perf score |
| Writing | Flesch-Kincaid readability score, passive voice %, heading depth |
| Research | Citation count, unique source count, figures/tables labeled |

#### Phase 3: Qualitative Review (LLM judge)

Ties into the existing `Review: llm-judge` feature. Use for criteria that resist automation.

| Domain | What the LLM Evaluates |
|--------|----------------------|
| Coding | Code readability, architecture coherence |
| Business | Narrative clarity, defensibility of strategy |
| Design | Visual quality (screenshot via AI vision) |
| Writing | Audience alignment, engagement, tone |
| Research | Novelty of contribution, claim-evidence ratio |

#### Phase 4: Regression Check

Verify nothing previously passing now fails.

- No test regressions (same or better pass count)
- No new lint or type errors introduced
- Score on each measured dimension >= previous iteration
- Previously completed stories still pass their gates

#### GOOD vs BAD Acceptance Criteria (Multi-Domain)

**BAD (coding):**
```
- [ ] Code is clean
- [ ] Works correctly
```

**GOOD (coding):**
```
- [ ] `npm test` passes with 0 failures
- [ ] `npx tsc --noEmit` exits 0
- [ ] Test coverage >= 80% for new files
```

**BAD (business plan):**
```
- [ ] Plan looks professional
- [ ] Has market research
```

**GOOD (business plan):**
```
- [ ] Executive summary section exists (>= 200 words)
- [ ] Competitor analysis lists >= 3 named competitors
- [ ] Financial projections table has Year 1-3 columns with numeric values
```
(plus a bare `Review: llm-judge` line above the criteria for narrative coherence and defensibility -- never as a checkbox, see Critical Rule 2)

**BAD (writing/content):**
```
- [ ] Article is well-written
- [ ] Good length
```

**GOOD (writing/content):**
```
- [ ] Word count between 1500-2500
- [ ] Flesch-Kincaid readability score between 60-70
- [ ] All H2 sections from outline present
```
(plus a bare `Review: llm-judge` line above the criteria for audience alignment and engagement -- never as a checkbox, see Critical Rule 2)

### Evaluation Strategies by Domain

For each domain below: hard gates, measured dimensions, qualitative checks (LLM judge), and a verification example.

#### A. Software / Coding

**Gates:** Build succeeds, all tests pass, typecheck clean.
**Measured:** Test coverage %, lint error count, security audit findings (npm audit / Snyk).
**Qualitative:** Code readability, architecture coherence, naming conventions.
**Verification:**
```
Command: npm test && npx tsc --noEmit
Method: test + typecheck
```
**Example story:**
```markdown
### US-001: Add input validation to /api/users [Priority: 1]
**Acceptance Criteria:**
- [ ] `npm test -- --grep "validation"` passes
- [ ] `npx tsc --noEmit` exits 0
- [ ] Invalid email returns 400 with error message
- [ ] Invalid name (empty/too long) returns 400
```

#### B. Business Plans

**Gates:** Executive summary exists, market size section has numbers, financials section present.
**Measured:** Section completeness (% of required sections present), competitor count, financial projection years covered.
**Qualitative:** Narrative coherence, strategy defensibility, market positioning clarity.
**Verification:**
```
Command: python evaluate_plan.py prd.md
Method: section-check + llm-judge
```
**Example story:**
```markdown
### US-001: Draft competitive analysis section [Priority: 1]
Judge on defensibility and market awareness.
Review: llm-judge

**Acceptance Criteria:**
- [ ] Section header "Competitive Analysis" exists in output
- [ ] >= 3 named competitors with strengths/weaknesses
- [ ] Differentiation paragraph explains unique positioning
```

#### C. Writing / Content

**Gates:** Word count within specified range, all required sections present.
**Measured:** Flesch-Kincaid readability score (py-readability-metrics), passive voice %, average sentence length, heading structure depth.
**Qualitative:** Audience alignment, engagement, tone consistency.
**Verification:**
```
Command: python evaluate_content.py workspace/article.md
Method: readability-metrics + llm-judge
```
**Example story:**
```markdown
### US-001: Write introduction and problem statement [Priority: 1]
Judge on whether it hooks the reader and establishes stakes.
Review: llm-judge

**Acceptance Criteria:**
- [ ] Word count between 400-600
- [ ] Flesch-Kincaid score between 60-70 (plain English)
- [ ] Contains at least 1 concrete statistic or data point
```

#### D. Design / UI / UX

**Gates:** Page renders without JS console errors (Playwright), all images load.
**Measured:** axe-core WCAG violation count, Lighthouse performance + accessibility scores, responsive check at 3 viewports (mobile 375px, tablet 768px, desktop 1440px).
**Qualitative:** Visual hierarchy, whitespace balance, interaction feedback (screenshot via AI vision).
**Verification:**
```
Command: npx playwright test && npx lighthouse http://127.0.0.1:3000 --output json
Method: e2e + accessibility-audit
```
**Example story:**
```markdown
### US-001: Build responsive nav component [Priority: 1]
**Acceptance Criteria:**
- [ ] No JS console errors on page load (Playwright check)
- [ ] axe-core reports 0 critical/serious WCAG violations
- [ ] Lighthouse accessibility score >= 90
- [ ] Hamburger menu visible at 375px, full nav at 1440px
```

#### E. Research / Academic

**Gates:** Abstract, methodology, findings, and conclusion sections all present.
**Measured:** Citation count, unique source count, figures/tables properly labeled with captions.
**Qualitative:** Novelty of contribution, claim-to-evidence ratio, methodological rigor.
**Reference:** ICLR/NeurIPS review rubrics (clarity, significance, soundness).
**Verification:**
```
Command: python evaluate_research.py paper.md
Method: structure-check + citation-count + llm-judge
```
**Example story:**
```markdown
### US-001: Write methodology section [Priority: 1]
Judge on methodological soundness and reproducibility.
Review: llm-judge

**Acceptance Criteria:**
- [ ] "Methodology" or "Methods" H2 section exists
- [ ] >= 5 citations referenced in-text
- [ ] Study design, data sources, and analysis approach each described
```

#### F. Data Science / ML

**Gates:** Model training completes without errors, predictions are valid (no NaN/Inf).
**Measured:** F1 / AUC-ROC vs baseline, train-test generalization gap (< 5%), inference latency p95.
**Qualitative:** Feature importance coherence, bias audit, result interpretation clarity.
**Verification:**
```
Command: python evaluate_model.py --config experiment.yaml
Method: metric-comparison + bias-check
```
**Example story:**
```markdown
### US-001: Train baseline classifier [Priority: 1]
**Acceptance Criteria:**
- [ ] Training completes without errors on test split
- [ ] F1 score >= 0.75 on held-out test set
- [ ] Train-test accuracy gap < 5 percentage points
- [ ] Confusion matrix saved to results/baseline_cm.png
```

#### G. Marketing / Growth (A/B Testing)

**Gates:** Statistical power >= 80%, sample size meets minimum threshold.
**Measured:** p-value, effect size (Cohen's d or relative lift), guardrail metric deltas.
**Qualitative:** Experiment design rigor, segmentation rationale, practical significance.
**Verification:**
```
Command: python evaluate_experiment.py --results ab_test_results.csv
Method: statistical-validation + guardrail-check
```
**Example story:**
```markdown
### US-001: Design and document A/B test plan [Priority: 1]
**Acceptance Criteria:**
- [ ] Hypothesis clearly states expected metric change
- [ ] Sample size calculation shows >= 80% power at alpha=0.05
- [ ] Primary metric and >= 2 guardrail metrics defined
- [ ] Test duration estimated with traffic assumptions documented
```

#### H. DevOps / Infrastructure

**Gates:** IaC passes security scan (checkov/tfsec), deployment succeeds in staging.
**Measured:** SLI attainment vs SLO targets, error budget remaining, MTTR benchmark.
**Qualitative:** Runbook completeness, incident response clarity, rollback procedure quality.
**Verification:**
```
Command: checkov -d . --output json && terraform validate
Method: security-scan + iac-validate
```
**Example story:**
```markdown
### US-001: Add monitoring dashboard for API latency [Priority: 1]
**Acceptance Criteria:**
- [ ] Dashboard JSON validates against Grafana schema
- [ ] P50, P95, P99 latency panels present
- [ ] Alert threshold set at P99 > 500ms
- [ ] Runbook section documents escalation path
```

#### I. Legal / Compliance

**Gates:** All critical clauses present (indemnification, liability cap, termination, governing law).
**Measured:** Clause completeness % against checklist, risk score per clause.
**Qualitative:** Ambiguity detection, liability exposure assessment, enforceability review.
**Verification:**
```
Command: python evaluate_contract.py --template standard_saas contract.md
Method: clause-check + risk-score + llm-judge
```
**Example story:**
```markdown
### US-001: Draft data processing agreement [Priority: 1]
Judge on ambiguity and enforceability.
Review: llm-judge

**Acceptance Criteria:**
- [ ] All GDPR Article 28 required clauses present
- [ ] Sub-processor notification clause included
- [ ] Data breach notification timeline specified (<= 72 hours)
```

#### J. Education / Training

**Gates:** Every learning objective has a mapped assessment, WCAG AA compliance met.
**Measured:** Objective-assessment alignment %, content coverage vs syllabus, estimated completion time.
**Qualitative:** Assessment quality, engagement design, scaffolding progression.
**Reference:** Quality Matters rubric for online learning.
**Verification:**
```
Command: python evaluate_course.py --syllabus syllabus.yaml module.md
Method: alignment-check + coverage-score + llm-judge
```
**Example story:**
```markdown
### US-001: Create Module 3 assessment [Priority: 1]
Judge on assessment rigor and objective alignment.
Review: llm-judge

**Acceptance Criteria:**
- [ ] >= 1 assessment item per learning objective in Module 3
- [ ] Mix of question types (multiple choice, short answer, applied)
- [ ] Estimated completion time between 20-30 minutes
```

**Universal rule: Every PRD verification MUST have at least 1 hard gate and 2 measured dimensions. LLM-as-judge alone is NOT sufficient verification.**

### PRD Template

```markdown
# PRD: Feature Name
Branch: ralph/feature-name

## Overview
Brief description of what we are building and why.

## Success Criteria
- All tests pass
- TypeScript compiles with zero errors

## Out of Scope
- Items deliberately excluded

## Verification
Command: npm test && npx tsc --noEmit
Method: test + typecheck

## Stories

### US-001: First story [Priority: 1]
Description of what needs to be done.

**Acceptance Criteria:**
- [ ] First criterion
- [ ] Second criterion
- [ ] Typecheck passes

**Notes:**

---

### US-002: Second story [Priority: 2]
Description.

**Acceptance Criteria:**
- [ ] Criterion A
- [ ] Criterion B

**Notes:**

---
```

### Sprint Structure (10+ stories)

```markdown
## Sprint 1: Database Layer (US-001 to US-003)
### US-001: ...
### US-002: ...
### US-003: ...
### US-REVIEW-S1: Sprint 1 Review Gate [Priority: 3]
- [ ] All Sprint 1 stories pass
- [ ] All tests pass
- [ ] No TypeScript errors

## Sprint 2: API Layer (US-004 to US-007)
### US-004: ...
```

## Common Mistakes

### PRD created but loop not visible in dashboard
**Cause:** `prd.md` was written to disk but the loop was never registered via API or dashboard.
**Fix:** POST to `/api/ralph-loops` with `name`, `directory`, and `prdContent`, OR use the dashboard "New Loop" wizard.

### Wrong PRD filename
**Cause:** File named `requirements.md`, `my-feature.md`, or anything other than `prd.md`.
**Fix:** Rename to exactly `prd.md`. The engine reads this exact name -- nothing else.

### Relative path in API call
**Cause:** `"directory": "RALPH/my-project"` (relative) instead of an absolute path.
**Fix:** Always use the absolute path from the filesystem root (e.g., `/abs/path/to/RALPH/my-project`).

### PRD truncated or incomplete after creation
**Cause:** File was written using bash heredocs (`cat <<EOF > prd.md`), echo redirection, or inline content in a shell command. Large files (>5KB) get truncated by shell output limits, and special characters (backticks, dollar signs) get interpreted.
**Fix:** Always use the Write tool (or file-write API) to create PRD files. After writing, read the file back and confirm it contains all expected `### US-XXX:` headers and `- [ ]` checkboxes.

---

## Critical Rules

1. **The agent MUST tick `- [x]` in `prd.md` before exiting an iteration.** Doing the work and writing the output file does NOT complete a story. Ralph re-reads `prd.md` from disk at the start of every iteration and picks the next story whose boxes are unticked; a story is complete only when EVERY one of its checkboxes is `[x]`. One unticked box keeps the whole story on the TODO list forever, so the loop re-runs finished work until `maxIterations` burns out.
   - Post-mortem (`RALPH/research-project`): 30 iterations, 4.2 hours, every deliverable produced (5 research files, 3 drafts, 2 rubric evaluations, 3 decks, 6 games) -- reported `3/24 stories complete`. 191 of 212 boxes were ticked; the 21 left behind were enough to make 21 stories look undone.
   - Only tick a box you actually satisfied. A FALSE `[x]` is worse than an empty one -- it ships a gap silently. If a criterion is unmet, leave it `[ ]` and say why in `progress.md`.

2. **NEVER write `Review: llm-judge` as a checkbox, and never add trailing text to it.** Directives are matched only at line start, and `Review:` accepts exactly `llm-judge`. Since 2026-09-24 the engine REFUSES both mistakes at start-up (exit 1, naming the story, the line and the fix) instead of silently deadlocking the story (the checkbox form, the exact mechanism of the post-mortem above) or silently skipping the judge (the trailing-text form). The same applies to `Model:`, `Harness:` and `Critic:` written as checkboxes, ticked or not.

   Correct form -- the directive on its own line, and the judged question as an ORDINARY criterion. The judge is a read-only verifier that checks every criterion against the files on disk; it sees the story title and criteria, not the description, so wording left in the description is never judged:
   ```markdown
   ### US-001: My Story [Priority: 1]
   Review: llm-judge

   **Acceptance Criteria:**
   - [ ] Word count between 400-600
   - [ ] The argument is coherent and defensible
   ```

3. **PRD file MUST be named `prd.md`.** The engine reads this exact filename. Using `requirements.md` or `my-feature-prd.md` will fail.

4. **Every story MUST have `- [ ]` checkboxes.** Plain bullets (`- item`) are invisible to completion tracking. The engine rejects PRDs with zero-checkbox stories.

5. **Story headers must match:** `### US-XXX: Title [Priority: N]`
   - `US-` prefix and number required (e.g., `US-001`, `US-042`)
   - `[Priority: N]` is optional (defaults to 5)

6. **Do NOT use `## ` (h2 headings) inside code fences in the PRD.** The parser uses `## ` as section boundaries and will truncate content after any `## ` found inside a fenced code block. Use `# ` (h1) for comments inside code blocks instead.

## Why Ralph Loops?

Long-running AI sessions suffer from "context rot" -- as conversations grow, the model's attention becomes diluted and hallucinations increase. Ralph solves this with **fresh context per iteration**:

- The agent always has maximum context window available
- No accumulated confusion from earlier mistakes
- Each task gets the model's best attention
- Progress is durable (files on disk, git commits)

**When to use:**
- Multi-story features that span multiple context windows
- Autonomous PRD execution without human-in-the-loop
- Any feature where fresh context per task prevents degradation

## The Three-File Memory System

Ralph does not need in-memory state. Three files persist everything:

| File | Purpose | Who Writes |
|------|---------|-----------|
| **prd.md** | Task list with checkboxes | Human creates, agent marks `[x]` |
| **progress.md** | Iteration log + codebase patterns | Agent appends after each iteration |
| **git history** | Code changes and commits | Agent commits after each story |
