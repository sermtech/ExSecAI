# Ralph Goal-Mode / Longrun Recipes

A library of proven, transferable recipes for autonomous goal-seeking loops. Use
it two ways:

1. **When the user brings a goal / PRD / plan / prompt**, match their intention
   against the `Matches intent` line of each recipe. If a recipe fits, suggest
   improvements to their goal drawn from that recipe -- ESPECIALLY its DONE gate,
   the part users most often leave vague -- then WAIT for the user's approval
   before creating or registering the loop. (See SKILL.md "Recipe check".)
2. **As a starting menu** of what a goal loop can realistically do.

## How to read a recipe

- **Engine**: every recipe here runs on `goal` -- the fresh-context loop, one
  agent process per iteration, git-checkpointed. Recurring recipes are one goal
  run per tick, fired by a scheduled task rather than by a resident daemon.
  A loop is NOT detached: started from the CLI it lives with your terminal,
  started from the dashboard it lives with the dashboard (`ralph-loop-service.js`
  spawns it as a child, not with `detached`). ExSecAI's own longrun engine, its
  `/api/longrun` routes and the Long-Running page were removed on 2026-08-05
  along with Journal mode; the standalone `longrun` skill
  (`~/.pi/agent/skills/longrun`) is still installed if you want a true detached
  worker, driven by hand from a shell.
- **Predicate** (how the loop knows it is DONE -- the load-bearing part):
  - `evaluator` = a command prints a metric / exit code (goal mode's sweet spot).
  - `judge` = an LLM grades against a rubric (needed when there is no clean
    machine oracle: quality, UX copy, design conformance).
  - `self-declare+verify` = the agent claims done and a read-only verifier
    confirms against the real workspace.
- **Golden rule**: every recipe MUST have a concrete DONE gate. A goal without a
  checkable stop condition is not ready to run -- that is the first improvement
  to suggest.

## Adoption note

Several recipes adopt the verbatim prompt from **loopy** (Forward Future, MIT,
https://github.com/Forward-Future/loopy -- full 67-loop catalog at
https://signals.forwardfuture.com/loop-library/catalog.md). We adopt the loop
PROMPTS only. Loopy's run-receipt / debrief / audit tooling and its confirmation
machinery are intentionally NOT imported. Loopy prompts are quoted verbatim and
attributed per recipe; adapt the bracketed placeholders to the user's case.

---

## A. Metric ratchet (evaluator predicate -- best for goal mode)

### R01 - Errors-to-Zero (lint / type / warnings)
- Engine: goal | Predicate: evaluator
- Matches intent: "clean up the lint", "fix all type errors", "make the checker pass", "roll out a stricter config"
- Goal shape: "Drive `<checker>` to zero: run it, fix violations file by file, repeat until it exits 0. Do not disable rules to pass."
- DONE gate: `npm run lint` / `tsc --noEmit` / `ruff check` / `cargo clippy` exits 0. Use bounded per-file retries (standard -> retry-with-prior-output -> refactor-surrounding-code -> skip-and-report) so a single stubborn file cannot loop forever.
- Adapts to: type errors, deprecation-warning cleanup, dead-code removal, stricter-lint rollout, nightly hygiene.
- Source: engineering common-practice (documented 842 ESLint errors -> 0 run, briandouglas.me/posts/2026/03/15).

### R02 - Coverage-to-Target (with assertion guard)
- Engine: goal | Predicate: evaluator (+ optional judge for assertion quality)
- Matches intent: "add tests", "get coverage up", "hit 90% coverage"
- Goal shape (loopy 005, verbatim): "Add tests until we have 100% test coverage."
- DONE gate: coverage report >= target AND full suite passes. GUARD against gaming: also require test failure-rate below a small limit and lint/reject exit-code-only or trivial-substring tests -- a raw coverage number alone gets padded with hollow tests.
- Adapts to: pytest-cov, Jest, JaCoCo; branch-coverage or mutation-score targets; "add the missing tests".
- Source: loopy 005 (signals.forwardfuture.com/loop-library, MIT); assertion-quality guard from agentic-testing research (arxiv 2601.02454).

### R03 - Optimize-to-Threshold (latency / bundle / perf)
- Engine: goal | Predicate: evaluator
- Matches intent: "make it faster", "get under Nms", "shrink the bundle", "improve the benchmark"
- Goal shape (loopy 003, verbatim): "Continue optimizing the code for speed. After each significant change, measure page-load performance across every page under the same repeatable test conditions. Continue until every page loads in under 50 ms."
- DONE gate: the benchmark harness reports every target under the threshold AND no regressions, measured under identical repeatable conditions; or progress stalls (no-progress stop).
- Adapts to: query/model/inference latency, bundle size, memory, frame rate, cold-start; swap "50 ms" and the harness.
- Source: loopy 003 (MIT).

### R04 - Ticket-to-PR-Ready (make the failing case pass)
- Engine: either | Predicate: evaluator (repro test) + self-declare+verify
- Matches intent: "fix this bug", "resolve issue #N", "this repro fails, make it pass"
- Goal shape (loopy 016, verbatim): "Take a ticket, bug report, failing behavior, or customer complaint and turn it into a review-ready patch. Reproduce the failure in the smallest representative environment, prove the root cause, make the smallest credible fix, and rerun the original reproduction plus relevant regression tests. If the issue cannot be reproduced after two serious attempts, say so. Do not fold unrelated refactors into the patch. Finish with the cause, changed files, before-and-after proof, risks, and pull-request summary."
- DONE gate: the issue reproduces BEFORE the fix and no longer AFTER, and relevant regression checks pass; or "cannot reproduce after two attempts" is reported (a falsifiable terminal state, not a false success).
- Adapts to: any bug with a repro, crash hardening, flaky-but-reproducible failures, SWE-bench-style tasks.
- Source: loopy 016 (MIT).

### R05 - Migrate-Until-Green (framework / tool / schema swap)
- Engine: goal | Predicate: evaluator (structural verifyCompletion)
- Matches intent: "upgrade to vN", "migrate from X to Y", "swap library A for B"
- Goal shape: "Migrate `<from>` to `<to>`, working phase by phase from a fix_plan.md. One phase per iteration."
- DONE gate: a structural check that ALL migration facts hold, e.g. for Jest->Vitest: `vitest.config.ts` exists AND `jest.config.js` is gone AND no test imports `@jest/*` AND package.json lists vitest AND `tsc` + build + suite pass. Failure reasons are fed back into the next iteration. UI phases add a screenshot + zero console errors.
- Adapts to: React/Next major bumps, webpack->vite, moment->dayjs, enzyme->RTL, DB schema migrations, API-symbol renames, monorepo restructures.
- Source: engineering documented (vercel-labs/ralph-loop-agent verifyCompletion Jest->Vitest example; dan-malone.com 3-day Next.js migration case study -- self-reported).

### R06 - Dependency-CVE Burndown
- Engine: goal | Predicate: evaluator (+ human approval for breaking upgrades)
- Matches intent: "fix the security advisories", "burn down our CVEs", "patch vulnerable deps"
- Goal shape (loopy 056, verbatim): "Scan the dependencies of [authorized project or current repository] for known CVEs using current advisory sources. If you cannot access the dependency graph, repository, or current advisories, report the blocker and stop. For each high or critical finding, identify the affected direct or transitive dependency, determine whether the vulnerable code is reachable, and check whether the exploit conditions exist in this project. Rank findings by severity, reachability, exposure, and available remediation. Patch or upgrade the highest-risk reachable dependency using the smallest credible change. Run the build, tests, and security scan again. Keep the change only if verification passes and no unacceptable regression appears. Repeat until no exploitable high or critical CVE remains, or every remaining finding has an evidence-backed reachability assessment and an approved risk decision. Ask before major or breaking upgrades, production changes, or accepting risk. Finish with the CVE inventory, reachability evidence, fixes, verification results, and remaining risks."
- DONE gate: no exploitable high/critical CVE remains without an explicit decision; scans + code-path evidence + passing build/tests account for every finding.
- Adapts to: license-compliance sweeps, deprecated-API removal, secret-scan remediation.
- Source: loopy 056 (MIT).

---

## B. LLM-judge / rubric (either engine)

### R07 - Reviewer-Gated Change (maker + independent verifier)
- Engine: either | Predicate: judge (separate agent/model)
- Matches intent: "build X and have it reviewed", "I want a second opinion before shipping", quality/architecture-sensitive work with no clean machine gate
- Goal shape (loopy 019, verbatim): "Run /clodex [task] think hard --max-iter 5 --threshold medium. Claude plans the task, implements it, opens a pull request, asks Codex for an adversarial review, fixes findings above the accepted severity, and repeats. Keep the branch, PR, findings, verdict, and iteration state resumable. Stop when Codex approves, only accepted findings remain, progress stalls, or the iteration cap is reached. Never describe an errored or exhausted run as approved. Finish with the PR, checks, verdict, and remaining findings."
- DONE gate: an INDEPENDENT reviewer (a different agent, ideally a different model family) approves the unchanged artifact, or only explicitly-accepted findings remain; errors/stalls/exhausted limits are reported as such, never as approval.
- Adapts to: refactors judged for quality, security review, design conformance, UX copy, "does this match the spec" -- anything without a deterministic oracle.
- Source: loopy 019 (MIT). Note: our goal mode's own read-only verifier (self-declare+verify) is a lighter built-in version of this.

### R08 - Cite-Verified Research Report
- Engine: goal (for a book-length run, raise --max-iterations and expect to steer) | Predicate: judge + deterministic citation check
- Matches intent: "research X and write it up", "give me a cited report/brief", "do due diligence on Y"
- Goal shape: "Produce a cited report answering `<question>` with sections `<X, Y, Z>`; plan sub-questions, search in parallel, and attach a supporting primary source to every factual claim."
- DONE gate: (a) a citation pass -- every claim resolves to a fetched source that actually supports it (accuracy != mere presence of a link); (b) an LLM-judge rubric scoring factual accuracy, citation accuracy, completeness, source quality; (c) coverage stop -- a sub-question is done once >= 2 independent sources confirm it; halt when new pages add no new claims.
- Adapts to: market/legal/medical briefs, competitor teardowns, literature reviews, investment memos.
- Source: knowledge-work research (Anthropic-style eval rubric; deep-research architecture write-ups). Measured citation accuracy 78-94% in the wild -> keep the "source supports claim" check separate from "claim is true"; gate to human review for high-stakes.

### R09 - Draft-Critic Content Pipeline (publish gate)
- Engine: goal for a batch; for a STANDING pipeline schedule a goal run per batch (see R12) | Predicate: evaluator (structural) + judge
- Matches intent: "write and publish content", "keep the blog/site fresh", "draft SEO articles"
- Goal shape: "For each brief, write a draft; loop writer<->critic against the style guide until it passes the publish gate; publish passing items as drafts and report; save failures, do not delete them."
- DONE gate: a structural publish gate, e.g. >= 3 H2 sections AND links to >= 1 official source AND (for time-sensitive topics) references a current date; plus an LLM-judge for tone/audience fit. Reject-don't-delete: failures saved as backups for remediation.
- Adapts to: blog posts, product descriptions, FAQ/docs upkeep, newsletters, social repurposing (fan one research pass into N channel-shaped posts with per-format lints).
- Source: knowledge-work research (documented weekend build with concrete gate rules, medium.com/@niall.mcnulty). Honesty: unattended editorial autonomy is aspirational -- end at a human-approval/draft state.

### R10 - Rubric-Gated Proposal / Grant / Plan
- Engine: goal | Predicate: evaluator (compliance matrix) + judge (rubric)
- Matches intent: "write a grant/proposal/business plan", "respond to this RFP"
- Goal shape: "Draft a `<proposal/grant/plan>` for `<RFP/funder>`; loop until every rubric criterion and compliance item (required sections, word counts, forms, budget justification) is satisfied. No section moves forward without sources."
- DONE gate: a compliance matrix all-green (sections, word counts, formatting, attachments, eligibility) AND a per-criterion LLM-judge confirming each rubric criterion is addressed. Gate to human approval -- do NOT auto-submit (tools self-report ~75% complete before handing off).
- Adapts to: NIH/NSF/SBIR grants, RFP responses, business plans, pitch decks, tenders.
- Source: knowledge-work research (deeprfp, cogrant, grantedai tool comparisons).

---

## C. Self-declare + read-only verifier

### R11 - Completion-Contract Build (enumerate outcomes, prove each)
- Engine: goal | Predicate: self-declare+verify (needs the `### Done evidence` block; see goal-mode.md)
- Matches intent: any long autonomous build where "partial work could be mistaken for done" (landing a PR, shipping a feature, an end-to-end task with many required outcomes)
- Goal shape (loopy 028, verbatim): "Run $goal-planner-codex [task] for long-running Codex work where partial work could be mistaken for done. Landing a PR and verifying production is one example. Before acting, define every required outcome and its evidence. After each bounded action, mark requirements proved, weak, missing, or contradicted. Complete the Goal only when all are proved; otherwise stop as blocked, stalled, or exhausted. Ask before creating Goal state. Finish with the requirement-to-evidence table, status, owner, and next action."
- DONE gate: every enumerated required outcome has current, adequate proof (a requirement-to-evidence table with no weak/missing/contradicted item); otherwise the run stops as blocked / stalled / exhausted -- never a false "done".
- Adapts to: feature builds, release verification, migrations with many acceptance points; this is the cleanest expression of goal mode's own read-only verify pass.
- Source: loopy 028 (MIT).

---

## D. Recurring (one goal run per tick)

### R12 - Scheduled Sweep / Watch-and-Alert (+ digest)
- Engine: goal, one run per tick, fired by an ExSecAI scheduled task (`Schedule:`) or Task Scheduler | Predicate: evaluator per run (watermark) + human escalation
- Matches intent: "monitor X and alert me", "keep an eye on Y", "daily digest of Z", "wake up and triage"
- Goal shape (loopy 004 production-error-sweep, verbatim): "Review our production logs for errors. If you find an actionable issue, trace it to its root cause, fix it, verify the fix, and open a pull request. If no actionable errors are present, stop without making changes."
- DONE gate (per run): all new items since the last watermark are handled; actionable items fixed+verified (or escalated), or a clean no-op when nothing is present; journal STATE.md records the watermark and what moved. Escalate irreversible/security/access decisions to a human.
- Adapts to: inbox/triage, competitor/news/funding monitoring, uptime/security-alert triage, price/stock watches, compliance-deadline watches, recurring digests. For the wake-on-a-clock multi-repo variant see loopy 030 (five-minute repository maintainer).
- Source: loopy 004 / 030 (MIT); general watch-and-digest adaptation from monitoring research.

---

## Long tail

The 12 above are the flagships. Loopy publishes 67 loops -- for anything not
covered here (champion/anti-overfit prompt tuning [023], test-suite-speed [011],
nightly changelog [008], refund follow-up [050], talk-to-five-buyers [059],
LaTeX preprint [061], and more), browse the catalog directly:
https://signals.forwardfuture.com/loop-library/catalog.md . Add a new flagship
here only once it has been run and proven useful in this project.

---

# PRD-mode project recipes

The recipes above are single-goal loops. These are multi-story PROJECT skeletons
for PRD mode (`### US-XXX: Title [Priority: N]` stories with `- [ ]` checkbox
acceptance criteria + a `## Verification` command). Adapt the skeleton to the
user's project; keep the gate style. The same recipe-check rule applies: match
the user's intended project against a skeleton, suggest the missing stories and
gates, then WAIT for approval.

## PRD authoring primitives (apply to every PRD)

- **Phase structure (GitHub Spec Kit):** order stories Setup -> Foundational
  (blocking prereqs) -> one sprint per user story by priority (each an
  independently testable VERTICAL slice, never a horizontal "backend story /
  frontend story") -> Polish. Mark parallelizable stories `[P]`.
- **Per-story gate is non-negotiable:** every story carries a
  `- [ ] <typecheck/lint> exits 0` checkbox (tsc / mypy / ruff / eslint) so a
  story can never be "done" while the tree is red.
- **US-REVIEW-Sn gate** closes each sprint: all sprint stories checked, the
  `## Verification` command exits 0, zero type/lint errors.
- **Four gate archetypes** (build as reusable checks): (1) section-presence --
  one checkbox per required section; (2) cross-reference / reconciliation --
  "every X maps to a Y, 0 orphans" (budget==ask==financials; objective->
  assessment; defined-term->usage), fully scriptable, no LLM; (3) numeric /
  measured -- counts, char limits, readability (textstat Flesch 60-70);
  (4) rubric / fresh-eyes llm-judge -- subjective criteria ONLY, always paired
  with >= 1 hard gate.
- **Story sizing:** one story = one context window (~10 min). Too big if it has
  6+ acceptance criteria or spans a sprint -- split vertically.
- **Non-technical deliverables:** the final US-REVIEW is a HUMAN / expert
  sign-off, not an auto-pass. A script verifies structure / counts / readability;
  it cannot certify fundability, financial realism, or legal enforceability.

## Technical

### P01 - Scaffold a REST/CRUD API service
- Matches intent: "build an API", "stand up CRUD endpoints for a resource"
- Skeleton: US-001 OpenAPI schema + scaffold; US-002 DB connection + migration; US-003 GET list+by-id + pagination; US-004 POST + validation; US-005 PUT/PATCH + DELETE; US-006 authN/authZ on mutating routes; US-007 rate limit + error envelope.
- Example (US-004): `- [ ] POST /v1/items valid body returns 201 + created JSON` / `- [ ] missing required field returns 400 with errors[]` / `- [ ] npm test -- --grep "POST /items" passes` / `- [ ] npx tsc --noEmit exits 0`.
- Verification: `npm test && npx tsc --noEmit && npx eslint .`
- Sprints: S1 schema+reads, S2 writes+validation, S3 security+hardening; each closes with US-REVIEW-Sn.
- Adapts to: GraphQL resolvers, gRPC services, webhook receivers, BFF layers.
- Source: API design/testing checklists (documented); story shape common-practice.

### P02 - Build a full-stack feature (vertical slice)
- Matches intent: "build this feature end to end", "DB to API to UI"
- Skeleton: US-001 walking skeleton (one field round-trips DB->API->UI); US-002 create happy path; US-003 read/list + server pagination; US-004 edit + optimistic UI; US-005 delete + confirm + empty state; US-006 inline validation; US-007 authZ (own records only).
- Example (US-002): `- [ ] create form issues POST and renders the new row without reload` / `- [ ] DB row exists after submit (integration test SELECT returns 1)` / `- [ ] Playwright "creates an entity" passes` / `- [ ] tsc --noEmit 0 and eslint 0`.
- Verification: `npm test && npx playwright test && npx tsc --noEmit`
- Sprints: S1 skeleton+create/read, S2 update/delete+validation, S3 authZ+polish.
- Adapts to: SaaS CRUD screens, admin panels, dashboard widgets, wizard flows.
- Source: INVEST / SPIDR vertical-slice rule (documented); sequencing common-practice.

### P03 - Framework migration (Strangler Fig)
- Matches intent: "migrate/upgrade a legacy system", "replace X with Y incrementally"
- Skeleton: US-001 routing facade (100% traffic still to legacy); US-002 migrate simplest capability behind a flag; US-003 parallel-run + compare old vs new; US-004 shift 10%->100% for that capability; US-005 migrate next capability (repeat 2-4); US-006 migrate data for retired capabilities; US-007 decommission legacy + remove flag.
- Example (US-003): `- [ ] for a fixed request set, new output equals legacy (diff test, 0 mismatches)` / `- [ ] routing back to legacy is one flag flip (test asserts legacy handler hit)` / `- [ ] contract test passes` / `- [ ] tsc --noEmit 0`.
- Verification: `npm test && npm run contract-tests && npx tsc --noEmit`
- Sprints: one per capability cohort (analyze->migrate->parallel-run->cutover); US-REVIEW-Sn (new path 100%, error rate flat, legacy reversible).
- Adapts to: monolith->microservices, Angular->React, Python 2->3, on-prem->cloud, ORM swaps.
- Source: Azure / AWS / Thoughtworks Strangler Fig (documented).

### P04 - Data pipeline / ETL (medallion)
- Matches intent: "build a data pipeline", "ETL into the warehouse", "clean and load this dataset"
- Skeleton: US-001 ingest raw -> bronze (idempotent landing); US-002 schema-enforce bronze -> silver; US-003 data-quality rules on silver; US-004 business transforms silver -> gold; US-005 source-to-target reconciliation; US-006 orchestration DAG + retry + alert.
- Example (US-003): `- [ ] Great Expectations / dbt test suite on silver exits 0` / `- [ ] a seeded null in a NOT-NULL column fails the run (test asserts non-zero exit)` / `- [ ] row count silver <= bronze (dedup) asserted` / `- [ ] pytest tests/silver passes`.
- Verification: `dbt build && python -m pytest && dbt test`
- Sprints: S1 ingest+staging, S2 transform+reconciliation, S3 orchestration+observability.
- Adapts to: streaming ingestion, CDC pipelines, reverse-ETL, feature pipelines, backfills.
- Source: Databricks / dbt / Datafold (documented).

### P05 - Publish a library / package
- Matches intent: "publish an npm/PyPI package", "release a library"
- Skeleton: US-001 scaffold + dual ESM/CJS exports map; US-002 core public API + unit tests; US-003 type declarations (.d.ts) + typecheck gate; US-004 consumer smoke test (npm pack / link); US-005 README quick-start + license; US-006 CI publish on tag + semver + audit.
- Example (US-004): `- [ ] npm pack --dry-run lists no test/src/.env files` / `- [ ] a fixture project that npm-links the package imports the public API and its test passes` / `- [ ] npm audit reports 0 high/critical`.
- Verification: `npm run build && npm test && npx tsc --noEmit && npm pack --dry-run`
- Adapts to: PyPI (`python -m build`, `twine check`), Rust crates, Go modules, VS Code extensions.
- Source: npm package best-practice checklists (documented).

### P06 - Test-harness / coverage buildout (legacy code)
- Matches intent: "add tests to untested code", "get a safety net on this legacy module"
- Skeleton: US-001 get one module into a test harness (break deps via a seam); US-002 characterization test (assert-fail then lock actual output); US-003 coverage-guided hot-path tests; US-004 error/edge branches (mutation-guided); US-005 CI coverage gate + threshold ratchet; US-006 refactor under the net, tests stay green.
- Example (US-002): `- [ ] a test asserts the current observed output (snapshot committed)` / `- [ ] suite passes against unchanged production code (green baseline)` / `- [ ] changing the return breaks exactly that test (sensitivity proven)` / `- [ ] tsc/mypy exits 0`.
- Verification: `npm test -- --coverage && npx tsc --noEmit`
- Adapts to: any language via seams, flaky-test stabilization, golden-master suites, contract tests.
- Source: Feathers "Working Effectively with Legacy Code" + characterization testing (documented).

### P07 - Build a scheduled job / worker
- Matches intent: "build a worker / cron job", "queue consumer with retries"
- Skeleton: US-001 worker entry + trigger (cron or queue); US-002 core job logic, idempotent on re-run; US-003 retry with backoff; US-004 dead-letter after max attempts; US-005 structured logging + success/failure metric; US-006 concurrency lock (no double-processing).
- Example (US-002): `- [ ] running the job twice on the same input produces the same end state (idempotency test)` / `- [ ] a processed item is not reprocessed (single side effect asserted)` / `- [ ] npm test -- --grep "job" passes and tsc 0`.
- Verification: `npm test && npx tsc --noEmit`
- Adapts to: BullMQ / Celery / Sidekiq workers, Lambda cron, Kafka / SQS consumers; parallels this repo's own trigger-daemon / dead-letter model.
- Source: common-practice (idempotency / retry / DLQ / observability).

## Non-technical (final US-REVIEW is a human sign-off)

### P08 - Grant / RFP proposal (rubric-scored)
- Matches intent: "write a grant / RFP / funding proposal"
- Skeleton: US-001 need / problem; US-002 goals + measurable outcomes; US-003 approach / methodology; US-004 org capacity + staffing; US-005 evaluation + sustainability; US-006 budget + narrative; US-REVIEW-S1 rubric self-score + compliance.
- Example (US-006): `- [ ] every budget line item has a matching justification sentence` / `- [ ] budget total == funding amount requested in US-001 (exact match)` / `- [ ] total does not exceed the NOFO ceiling` / `- [ ] 0 unexplained line items`.
- Verification: method = section-check + numeric budget reconciliation + llm-judge; `python evaluate_plan.py prd.md --rubric nofo_rubric.json`. Final gate: human review.
- Adapts to: RFP responses, foundation LOIs, SBIR, tender bids.
- Source: NIH scoring + published funder point rubrics (documented). Human sign-off required.

### P09 - Business plan (SBA nine-section)
- Matches intent: "write a business plan"
- Skeleton: US-001 executive summary; US-002 company description + legal structure; US-003 market analysis; US-004 organization + management; US-005 products/services; US-006 marketing + sales; US-007 funding request; US-008 3-year financial projections; US-REVIEW cross-section consistency.
- Example (US-008): `- [ ] >= 3 years of projected revenue, expenses, profit` / `- [ ] funding-use figures reconcile to the US-007 ask (exact total)` / `- [ ] every revenue assumption traces to a US-006 sales tactic`.
- Verification: section-check (9 SBA sections) + numeric reconciliation (ask == use == financials) + llm-judge. Human sign-off.
- Adapts to: lean canvas, loan applications, internal business cases.
- Source: SBA nine-section list (documented).

### P10 - Systematic literature review (PRISMA)
- Matches intent: "systematic / literature review", "evidence synthesis"
- Skeleton: US-001 question + inclusion/exclusion protocol; US-002 search strategy; US-003 screening + PRISMA flow counts; US-004 extraction / synthesis; US-005 results narrative; US-006 discussion + limitations; US-REVIEW PRISMA-checklist completeness.
- Example (US-003): `- [ ] reports 4 numbers: identified, screened, eligible, included` / `- [ ] numbers arithmetically reconcile (identified - excluded == included)` / `- [ ] every included study has a resolvable DOI/URL` / `- [ ] exclusion reasons stated and non-circular` (plus a bare `Review: llm-judge` line above the criteria).
- Verification: section-check (PRISMA sections) + count reconciliation (flow math) + citation-presence.
- Adapts to: scoping reviews (PRISMA-ScR), narrative reviews, market/evidence scans.
- Source: PRISMA 27-item checklist + 4-phase flow diagram (documented). Strongest citation gates of any recipe.

### P11 - Long-form article (readability gate)
- Matches intent: "write a long article / whitepaper / newsletter"
- Skeleton: US-001 thesis + audience + angle; US-002 section outline; US-003/004 draft sections; US-005 intro hook + conclusion; US-006 line-edit / de-slop; US-REVIEW readability + coherence.
- Example (US-003): `- [ ] section >= 300 words and covers exactly its outline heading (no drift)` / `- [ ] Flesch Reading Ease 60-70 (textstat.flesch_reading_ease)` / `- [ ] every factual claim has an inline source link` / `- [ ] transitions in from the previous section` (plus a bare `Review: llm-judge` line above the criteria).
- Verification: numeric (textstat per section + whole doc) + citation-presence + llm-judge (voice); `python evaluate_plan.py prd.md --readability-target 60-70`.
- Adapts to: whitepapers, newsletters, blog series, book chapters.
- Source: textstat + Flesch 60-70 target (documented; a real programmatic prose metric).

### P12 - Marketing campaign plan (SMART)
- Matches intent: "plan a marketing / launch campaign"
- Skeleton: US-001 overview; US-002 SMART goals; US-003 audience / personas; US-004 channels + rationale; US-005 budget allocation; US-006 KPIs + timeline + RACI; US-REVIEW goal-KPI-budget consistency.
- Example (US-002): `- [ ] each goal has a number, a metric, and a deadline` / `- [ ] 0 vague goals (no "increase brand awareness" without a figure)` / `- [ ] goals achievable given the US-005 budget` (plus a bare `Review: llm-judge` line above the criteria).
- Verification: section-check (8 components) + SMART-format gate (goals have number+deadline) + goal<->KPI reconciliation + llm-judge.
- Adapts to: product launches, fundraising campaigns, content calendars, PR plans.
- Source: HubSpot / Monday marketing-plan templates + SMART framework (documented).

## PRD long tail (adaptations)

Also researched and adaptable, add when proven useful: CLI tool, web-app scaffold
(auth/routing/state), DevOps/IaC pipeline, ML train+eval, browser extension
(technical); SEO content brief, investor pitch deck (Sequoia 10-slide),
competitive analysis (Porter + SWOT), SOP / runbook, course module
(backward-design + Bloom), contract draft (attorney sign-off), UX case study
(non-technical). Grounded in documented templates; build a skeleton here once run.

---

# Domain PRD recipes

22 real-life deliverable recipes across creative/media, money/sales, high-stakes
professional-analytical, and education/life domains. Same PRD shape and gate
discipline. Full sourced framework material (formulas, quotes, provenance) is in
`recipe-source-material.md`; original source URLs are cited per recipe below.

Global rules: creative quality and children's appropriateness always end at a
HUMAN judgment gate; money recipes output a plan/asset, not income (base rates are
sobering -- flag Hormozi/Walker headline numbers as self-reported); the
legal/medical/financial recipes are DECISION-SUPPORT ONLY and ship with the
mandatory disclaimer + licensed-professional gate stated per cluster.

## Creative & media (human quality gate)

### D01 - Write a novel (fiction)
- Engine: PRD. Matches intent: "write a novel/book", "plot my story", "outline my novel", "turn my idea into a book".
- Skeleton: US-001 logline (<=15 words) + 5-sentence summary; US-002 character summary sheets; US-003 one-page synopsis (each sentence -> disaster-ending paragraph); US-004 Save-the-Cat 15-beat sheet; US-005 four-page synopsis; US-REVIEW-S1 structural soundness; US-006 ~100-scene list (POV column); US-007 draft chapters to word target; US-REVIEW-S2 human read.
- Example (US-004):
```
**Acceptance Criteria:**
- [ ] beatsheet.md contains all 15 named beats as headings in order (Opening Image ... Final Image)
- [ ] each beat maps to a % word-count position, monotonically increasing (Midpoint ~50%, Break into Two ~20-25%, All Is Lost ~75%)
- [ ] each beat cites >= 1 scene from the synopsis by name
- [ ] the "All Is Lost" beat contains a loss/death (the "whiff of death")
```
- Verification: `python scripts/check_beats.py beatsheet.md` (15 beats present+ordered, Midpoint 45-55%); `wc -w` per chapter vs scene-list target. US-REVIEW-S2 = HUMAN (voice/impact).
- Adapts to: any genre; swap Save-the-Cat for Hero's Journey / Story Grid; screenplay (scene sluglines, 110-page target).
- Sources: Snowflake Method https://www.advancedfictionwriting.com/articles/snowflake-method/ ; Save the Cat https://savethecat.com/beat-sheets , https://reedsy.com/blog/guide/story-structure/save-the-cat-beat-sheet/

### D02 - Write a nonfiction book
- Engine: PRD. Matches intent: "write a business/self-help/how-to book", "book about my method", "turn my expertise into a book".
- Skeleton: US-001 single big idea + reader transformation; US-002 name the framework + its 3-9 elements; US-003 TOC (one 1-2 sentence thesis/chapter); US-004 fat outline per chapter; US-REVIEW-S1 argument integrity; US-005 draft chapters (Hook/Concept/Proof/How/Bridge); US-006 intro states big idea in opening pages; US-REVIEW-S2 human read.
- Example (US-005):
```
**Acceptance Criteria:**
- [ ] each chapter has all 5 markers: Hook, Concept (exactly ONE), Proof (>=1 example), How (>=1 step), Bridge (1 sentence to next)
- [ ] chapter word count within +/-20% of the TOC target
- [ ] Flesch Reading Ease >= 50 (textstat) -- readable for a non-expert
Review: llm-judge
- [ ] the "one concept" rule is honored (paired with the 5-marker + readability hard gates)
```
- Verification: `python scripts/check_chapters.py chapters/` (5 markers each, textstat >= 50, TOC 5-15 chapters, framework-element coverage complete). US-REVIEW-S2 = HUMAN.
- Adapts to: memoir (chronological arc, keep one-idea-per-chapter), how-to/manual (elements = steps).
- Sources: https://blog.chapter.pub/nonfiction-book-outline/ ; https://scribemedia.com/book-outline-template/ ; https://bernoff.com/blog/parts-chapters-sections-and-subsections-how-to-organize-your-nonfiction-book

### D03 - Write a long-form article (by type)
- Engine: PRD (>1500 words / investigative) or goal (short post). Matches intent: "write an article/blog post", "how-to guide", "investigative piece", "opinion/essay", "explainer".
- Skeleton: US-001 choose structure by type + working thesis; US-002 lede (type-matched); US-003 nut graf; US-004 body sections (most-important-first or thematic); US-005 cuttable tail + kicker; US-006 fact/quote/attribution pass; US-REVIEW-S1 human read.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] how-to/news type: lede answers the 5 Ws in paragraph 1, <= 35 words (wc -w)
- [ ] investigative/feature type: lede is anecdotal and does NOT state the conclusion (buried-lede check: main finding NOT in para 1)
- [ ] lede is <= 2 paragraphs
Review: llm-judge
- [ ] the lede earns the read (paired with the word-cap + 5-Ws hard gates)
```
- Verification: `python scripts/check_article.py article.md` (inverted-pyramid: lede <=35 words + 5 Ws; feature: nut graf within first 6 paras, conclusion not in para 1; textstat Flesch >= 60). US-REVIEW-S1 = HUMAN (fairness/accuracy).
- Adapts to: how-to (inverted pyramid), investigative (WSJ nut-graf), opinion (claim lede), data (Five Boxes), narrative (hourglass).
- Sources: https://owl.purdue.edu/owl/subject_specific_writing/journalism_and_journalistic_writing/the_inverted_pyramid.html ; https://ajh.rodrigozamith.com/creating-journalistic-content/leads-and-nut-grafs/ ; https://spcollege.libguides.com/news/articleformat

### D04 - Edit a long-form YouTube video (retention)
- Engine: PRD. Matches intent: "edit my YouTube video", "make this video retain viewers", "structure my long-form video".
- Skeleton: US-001 assembly cut + retention map; US-002 cold-open 3-phase hook by 0:15; US-003 intro compression (<=5s or cut); US-004 early-pacing pass; US-005 mid-video re-hooks; US-006 b-roll/graphics/captions; US-REVIEW-S1 human review.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] a pattern interrupt (hard cut/motion/claim) within 0:00-0:05 (scene-detector first cut <= 5.0s)
- [ ] a concrete payoff promise spoken/on-screen by 0:15 (transcript+caption check)
- [ ] a commitment hook (open loop/proof/story) by 0:30
- [ ] the channel intro/logo does NOT appear before 0:15
```
- Verification: `python scripts/check_video.py export.mp4 --transcript t.json` (PySceneDetect: first cut <=5s, >=10 cuts in first 30s, no shot >20s early; transcript payoff by 0:15; no logo before 0:15). US-REVIEW-S1 = HUMAN (feel). NOTE: needs PySceneDetect/ffprobe/OCR; a missing check degrades to llm-judge + a surviving hard gate.
- Adapts to: tutorial (hook=result reveal), vlog, video essay; >10min requires mid-video re-hooks.
- Sources: https://prepublish.ai/guides/first-30-seconds ; https://air.io/en/youtube-hacks/advanced-retention-editing-cutting-patterns-that-keep-viewers-past-minute-8 ; https://www.opus.pro/blog/youtube-retention-graphs-explained

### D05 - Edit a short-form video (Reel/TikTok/Short)
- Engine: goal (single clip) / PRD (batch). Matches intent: "edit a Reel/TikTok/Short", "clip my long video", "make a 30-second video", "make it loop".
- Skeleton (batch): US-001 hook (triple-channel, 0-3s); US-002 body proves the promise; US-003 CTA; US-004 rewatch loop (last 0.5s ~= frame 1); US-005 captions + trim (<=35s); US-REVIEW-S1 human review.
- Example (US-001):
```
**Acceptance Criteria:**
- [ ] on-screen text hook in the FIRST frame (OCR frame 0; 4-7 words)
- [ ] spoken hook within 0:00-0:03 (transcript <= 3.0s)
- [ ] a pattern interrupt within 0:00-0:01 (scene-detector first cut <= 1.0s)
- [ ] no "hey guys"/logo/slow intro before the hook
Review: llm-judge
- [ ] the hook creates a curiosity gap (paired with the timestamp hard gates)
```
- Verification: `python scripts/check_short.py clip.mp4 --transcript t.json` (OCR frame 0 hook; spoken hook <=3s; first cut <=1s; ffprobe duration <=35s; phash(last)~=phash(frame0) loop). US-REVIEW-S1 = HUMAN.
- Adapts to: TikTok (2s hook, audio-led), Reels (save CTA), Shorts (search hook); ad variant swaps Body->demo, CTA->conversion.
- Sources: https://cloudixdigital.com/the-hook-body-cta-blueprint-10-short-form-video-scripts-to-master-social-search-and-conversions/ ; https://scriptstorm.ai/blog/how-to-write-viral-tiktok-scripts-2025-1760590247262

### D06 - Produce a podcast episode
- Engine: PRD (produced/edited) / goal (outline only). Matches intent: "plan my podcast episode", "outline an interview/solo episode", "prep questions for my guest".
- Skeleton: US-001 angle + cold-open (compressed stakes); US-002 intro block (<=90s); US-003 2-4 body segments + transitions; US-004 question list OR solo 3-5 points; US-005 outro (recap + CTA + tease); US-REVIEW-S1 human review.
- Example (US-001):
```
**Acceptance Criteria:**
- [ ] outline has a "Cold Open" block <= 45s read-time (words / 150wpm <= 0.75 min)
- [ ] the cold open is NOT a welcome, recap, or sponsor read (keyword-exclusion check)
- [ ] it states stakes: a surprising fact, an unresolved question, or a dramatic pulled quote (>=1 marker)
Review: llm-judge
- [ ] the first 90s answer "why this episode matters now?" (paired with the length + no-welcome hard gates)
```
- Verification: `python scripts/check_podcast.py outline.md` (cold open <=45s + excludes welcome/sponsor; intro <=90s; 2-4 named segments with transitions; outro has recap+CTA+tease). US-REVIEW-S1 = HUMAN.
- Adapts to: interview (start guest mid-story; guest bio <=60s), solo (tightest structure), narrative (cold open = chilling clip).
- Sources: https://riverside.com/blog/podcast-structure ; https://podcastingauthority.com/podcast-episode-structure.html

## Money / sales / marketing (outputs a plan/asset, not income; human go/no-go)

### D07 - Build a Grand Slam Offer (Hormozi Value Equation)
- Engine: PRD. Matches intent: "make my offer irresistible", "package my service/product", "price my offer".
- Skeleton: US-001 avatar + dream outcome; US-002 build via Value Equation (all 4 levers); US-003 problems->solutions->deliverables stack; US-004 value-stack + anchor/actual price; US-005 risk-reversal guarantee; US-006 name the offer; US-REVIEW-S1 human go/no-go.
- Example (US-002): Value = (Dream Outcome x Perceived Likelihood) / (Time Delay x Effort & Sacrifice)
```
**Acceptance Criteria:**
- [ ] Dream Outcome stated as a specific end-state (not a feature)
- [ ] Perceived Likelihood raised by >=2 named proof elements (guarantee/case study/credential/track record)
- [ ] Time Delay names the FIRST emotional win and when it lands
- [ ] Effort & Sacrifice lists >=3 things removed from the customer
- [ ] all four levers each have >=1 concrete tactic (none blank)
Review: llm-judge
- [ ] offer feels "stupid to say no to" (paired with the 4-lever hard gate)
```
- Verification: rubric -- all four labeled sections non-empty, numerator + denominator each >=1 tactic. US-REVIEW-S1 = HUMAN (can you honor the guarantee? will the market pay?).
- Adapts to: any service, coaching, SaaS, digital product, agency.
- Sources: https://www.gregfaxon.com/blog/100m-offers-summary ; https://creatoreconomy.so/p/the-value-equation-for-irresistible-products . Honest note: a design tool that reliably yields a clearer offer -- it does NOT guarantee sales; can inflate PERCEIVED value past deliverable (the guarantee/US-REVIEW catches it).

### D08 - Build a Core Four lead engine (Hormozi $100M Leads)
- Engine: PRD (produce assets; do NOT autonomously send outreach). Matches intent: "get more leads/clients", "make money with the internet", "get customers".
- Skeleton: US-001 lead + engaged-lead criteria; US-002 warm-outreach list + ACA script; US-003 lead magnet; US-004 content plan (hook/retain/reward); US-005 cold-outreach sequence + list method; US-006 paid-ads plan gated on proven offer (LTGP:CAC); US-007 Rule-of-100 daily commitment; US-REVIEW-S1 human approves sequencing + capacity.
- Example (US-003):
```
**Acceptance Criteria:**
- [ ] the lead magnet solves ONE narrow problem completely
- [ ] it is free in exchange for contact info
- [ ] it reveals a SECOND problem the core offer solves (bridge sentence present)
- [ ] its perceived value exceeds the core offer's price (why is stated)
- [ ] its type is one of: reveal-unknown-problem / trial-of-core / one-step-of-multi-step
```
- Verification: rubric -- 5 boxes checkable; the "bridge to core offer" sentence names the second problem. US-REVIEW-S1 = HUMAN. Reality gate: warm outreach needs an existing network; cold-start is materially harder.
- Adapts to: freelancing, agency, local service, creator, small SaaS. ACA = Acknowledge/Compliment/Ask; Rule of 100 = daily 100 outreaches OR 100 min content OR $100 ads.
- Sources: https://www.shortform.com/blog/100m-leads-alex-hormozi/ ; https://www.gregfaxon.com/blog/100m-leads-summary

### D09 - MEDDIC/SPIN sales playbook
- Engine: PRD (build the playbook; selling is human). Matches intent: "build a sales playbook", "outreach-to-close system", "qualify my deals", "cold email sequence".
- Skeleton: US-001 ICP + Metrics of value; US-002 cold-outreach sequence (4-7 touches, 14-21 days); US-003 SPIN discovery script; US-004 MEDDIC qualification scorecard; US-005 demo maps to confirmed pains; US-006 commitment/next-step + objections; US-REVIEW-S1 human role-play + approve.
- Example (US-004):
```
**Acceptance Criteria:**
- [ ] Metrics: quantified economic benefit stated
- [ ] Economic Buyer: named person with budget authority
- [ ] Decision Criteria + Decision Process mapped
- [ ] Identify Pain: pain + cost-of-inaction documented
- [ ] Champion: internal advocate with power + access named
- [ ] each field flagged known/unknown; deal cannot advance to "commit" if Champion OR Economic Buyer is unknown
```
- Verification: script -- all 6 MEDDIC fields present with known/unknown flag; hard gate blocks advance on unknown Champion/EB. US-REVIEW-S1 = HUMAN (owns CAN-SPAM/GDPR + tone). Base rates (approximate expectations, not deliverables; wide industry variance -- legal ~10%, SaaS often <2%): cold-email avg reply ~3-3.5% (Instantly 2026 ~3.43%, Cleanlist ~3.1%); 50-125 word emails ~50% higher reply; top reps ask ~4x more Implication questions (SPIN).
- Adapts to: any B2B/high-ticket sale; MEDDPICC (adds Paper Process + Competition) for formal procurement.
- Sources: https://www.atlassian.com/blog/project-management/meddic-sales-methodology ; https://blog.hubspot.com/sales/spin-selling-the-ultimate-guide ; https://instantly.ai/cold-email-benchmark-report-2026 . Most empirically validated frameworks here (SPIN 35k-call Huthwaite study; MEDDIC took PTC $300M->$1B).

### D10 - Product Launch Formula (Jeff Walker) launch
- Engine: PRD. Matches intent: "launch my course/product/newsletter", "build a launch funnel", "sell my digital product".
- Skeleton: US-001 offer + transformation (feeds D07); US-002 pre-pre-launch warm-up; US-003 PLC1 Opportunity; US-004 PLC2 Transformation; US-005 PLC3 + sales video; US-006 open-cart cadence (5-7 days, escalating scarcity); US-007 cart-close sequence; US-008 financial model reconciles at HONEST conversion; US-REVIEW-S1 human go/no-go.
- Example (US-008):
```
**Acceptance Criteria:**
- [ ] Revenue = price x expected buyers, arithmetic shown
- [ ] expected buyers = list size x conversion %, conversion set to a DOCUMENTED base rate (newsletter 2-3%, NOT Substack's aspirational 5-10%)
- [ ] costs itemized (platform ~10% + Stripe ~2.9%+$0.30 => keep ~84-86 cents/$)
- [ ] break-even list size computed; if paid traffic, CAC < LTV shown
- [ ] downside case modeled at 0.5-1% conversion
```
- Verification: script -- revenue arithmetic reconciles; conversion % cites a source in the documented band; hard gate flags NO-GO if CAC>=LTV or break-even needs an unrealistic list. US-REVIEW-S1 = HUMAN (owns all scarcity/honesty claims).
- Adapts to: online course, cohort, membership, paid newsletter, software early-access.
- Sources: https://jeffwalker.com/product-launch-process/ ; https://simonowens.substack.com/p/whats-a-realistic-conversion-rate . Honest note: the STRUCTURE is proven; Walker's "$1B in sales"/"half on last day" are self-reported/survivorship -- most launches to a small/cold list make little. US-008 is the reality gate.

## Legal / medical / financial (DECISION-SUPPORT ONLY)

Every recipe below ships with its disclaimer and terminates at a LICENSED
PROFESSIONAL or official self-help resource. A script checks structure/formulas;
it NEVER certifies legal validity, clinical correctness, or that a valuation is
"right". Verbatim disclaimers are in `recipe-source-material.md`.

**Legal disclaimer (ships with D11, D12):** "This is general legal information,
not legal advice. Court rules, required forms, and deadlines vary by jurisdiction.
Verify everything against your court's local rules and consult a licensed attorney
or your court's self-help center. A script can check that sections and forms are
present; it cannot certify that your complaint states a valid legal claim, that
jurisdiction is proper, or that your case is winnable."

**Medical disclaimer (ships with D13, D14):** "This is evidence-based analysis for
use with/by a licensed clinician. It is NOT medical advice, diagnosis, or treatment
guidance for a layperson and produces no dosing/treatment recommendation. Clinical
decisions rest with a licensed clinician."

**Financial disclaimer (ships with D15, D16):** "Educational financial analysis,
not personalized/licensed investment advice. A script verifies formulas; it cannot
verify a valuation is 'correct' or a plan fits your life. Consult a licensed
financial professional."

### D11 - Pro se civil case preparation
- Engine: PRD. Matches intent: "represent myself in court", "draft a complaint", "prepare my small-claims/civil case", "file a lawsuit myself".
- Skeleton: US-001 intake + jurisdiction/venue worksheet; US-002 draft complaint to FRCP 8(a); US-003 assemble filing package (cover sheet, summons, IFP/fee); US-004 service plan + deadline calendar; US-005 discovery map + request drafts; US-006 evidence/trial notebook index; US-007 local-rules checklist; US-008 US-REVIEW attorney / court self-help sign-off.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] Caption present (court, all plaintiffs/defendants, case-number placeholder)
- [ ] "Grounds for Jurisdiction" section names a basis [FRCP 8(a)(1)]
- [ ] "Statement of the Claim" numbered paragraphs stating (a) a law broken AND (b) harm to plaintiff [8(a)(2)]
- [ ] "Demand for Relief" lists each relief type [8(a)(3)]
- [ ] plausibility self-check: each element tied to >=1 alleged FACT (not a conclusion) [Twombly/Iqbal]
- [ ] signature block + date; disclaimer block present verbatim
Review: llm-judge
- [ ] facts plausibly support each element (paired with the "each element cites >=1 fact" hard gate)
```
- Verification: script asserts all sections structurally present. HARD STOP: verifies STRUCTURE ONLY. US-008 = licensed attorney / court self-help center (ships with the Legal disclaimer). Federal defaults shown -- state/local rules DIFFER.
- Adapts to: small claims, family-court packets, landlord/tenant, EEOC, demand letters.
- Sources: https://www.law.cornell.edu/rules/frcp/rule_8 ; https://www.ilnd.uscourts.gov/_assets/_documents/_forms/_ProSe/forms/Pro%20Se%20Help%20Packet-English.pdf ; https://www.nced.uscourts.gov/pdfs/proseguide.pdf

### D12 - Hearing / trial preparation notebook
- Engine: PRD. Matches intent: "prepare for my hearing/trial", "organize my case for court", "build a trial notebook" (downstream of D11).
- Skeleton: US-001 case theory + element-by-element proof plan; US-002 witness list + outlines; US-003 exhibit list + sponsoring witness; US-004 impeachment index; US-005 motions/objections cheat-sheet; US-006 deadline + local-rules check; US-007 US-REVIEW attorney/self-help.
- Example (US-001):
```
**Acceptance Criteria:**
- [ ] case theory stated in <= 3 sentences
- [ ] every claim broken into its required legal elements
- [ ] each element has >= 1 proof entry (document/admission/witness) citing its discovery source
- [ ] any element with NO evidence is flagged as a gap
- [ ] damages/relief each tied to supporting evidence
Review: llm-judge
- [ ] the theory is coherent (paired with the every-element-has-proof-or-gap hard gate)
```
- Verification: script -- every element has a proof entry or an explicit gap flag; every cited exhibit exists in the exhibit list. HARD STOP: verifies COVERAGE, not admissibility or legal sufficiency. US-007 = attorney/self-help (Legal disclaimer). Impeachment rule: a deposition impeaches if the deponent is a party, contradicts at trial, or is unavailable.
- Adapts to: administrative hearings, arbitration, mediation briefs, deposition outlines.
- Sources: https://www.casd.uscourts.gov/judges/berg/docs/Discovery%20Guidelines%20for%20Pro%20Se%20Litigants.pdf ; https://blog.trialbase.com/discovery-process-in-litigation-step-by-step-guide/

### D13 - Evidence-based medicine literature review (PICO -> GRADE)
- Engine: PRD. Matches intent: "what does the evidence say about X", "systematic review", "appraise the medical literature", "clinical evidence synthesis".
- Skeleton: US-001 PICO question + protocol; US-002 search strategy (MeSH + synonyms); US-003 screen per PRISMA 4-phase flow; US-004 extract + risk-of-bias; US-005 rate certainty per GRADE (5 domains); US-006 summary-of-findings table; US-007 PRISMA write-up + limitations; US-008 US-REVIEW licensed clinician.
- Example (US-005):
```
**Acceptance Criteria:**
- [ ] starting level recorded per outcome (RCT = High; observational = Low)
- [ ] all five downgrade domains assessed: risk of bias, inconsistency, indirectness, imprecision, publication bias
- [ ] final certainty is exactly one of High / Moderate / Low / Very low
- [ ] each downgrade (serious = 1 level; very serious = 2) has a written justification
Review: llm-judge
- [ ] each domain judgement is defensible (paired with the all-5-domains-assessed hard gate)
```
- Verification: script -- certainty in the 4-value set; all 5 domains per outcome with justification; PRISMA counts reconcile. HARD STOP: literature analysis, NOT diagnosis. US-008 = licensed clinician (Medical disclaimer).
- Adapts to: guideline appraisal, drug-class comparison, "latest evidence on X" brief; general research-synthesis with medical framing removed.
- Sources: https://training.cochrane.org/handbook/current/chapter-14 ; https://www.cdc.gov/acip-grade-handbook/hcp/chapter-7-grade-criteria-determining-certainty-of-evidence/index.html ; https://medinstitute.com/blog/the-role-of-prisma-in-evidence-based-medicine/

### D14 - Differential-diagnosis decision support (VINDICATE)
- Engine: PRD (or goal: stop when clinician marks the differential adequate). Matches intent: "build a differential", "clinical reasoning worksheet", "what could this presentation be" (clinician-facing).
- Skeleton: US-001 problem representation (semantic qualifiers); US-002 broad differential via VINDICATE (all 9); US-003 can't-miss list; US-004 illness-script match (supporting/refuting); US-005 rank + premature-closure check; US-006 discriminating data to gather; US-007 US-REVIEW licensed clinician.
- Example (US-005):
```
**Acceptance Criteria:**
- [ ] each candidate has >= 1 supporting feature AND the search for refuting features is recorded
- [ ] ranking present (most-to-least likely) with a one-line rationale each
- [ ] every can't-miss item from US-003 is retained OR has a documented reason to exclude
- [ ] explicit statement: "additional data needed before closure" OR "clinician to confirm working diagnosis"
Review: llm-judge
- [ ] ranking rationale is coherent (paired with the can't-miss-addressed hard gate)
```
- Verification: script -- no can't-miss item silently dropped; each candidate has supporting + refuting fields. HARD STOP: decision SUPPORT, not diagnosis/treatment. US-007 = licensed clinician (Medical disclaimer). VINDICATE = Vascular/Infectious/Neoplastic/Degenerative/Iatrogenic/Congenital/Autoimmune/Traumatic/Endocrine.
- Adapts to: root-cause analysis (swap taxonomy), triage worksheets, veterinary differentials.
- Sources: https://usmle-rx.com/vindicate-mnemonic-the-universal-mnemonic-for-differential-diagnosis/ ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7856771/

### D15 - Company financial-statement analysis & valuation
- Engine: PRD. Matches intent: "analyze this company's financials", "value this company", "DCF/comps valuation", "equity research".
- Skeleton: US-001 objective + inputs (top-down context); US-002 common-size + comparability adjustments; US-003 ratio analysis (liquidity/solvency/profitability/activity); US-004 DCF (FCF discounted at WACC); US-005 comparable companies (in-sector); US-006 triangulate (football field + sensitivity); US-007 conclusion memo (sourced); US-008 US-REVIEW licensed financial professional.
- Example (US-004):
```
**Acceptance Criteria:**
- [ ] explicit FCF projection per forecast year
- [ ] discount rate = WACC, with WACC derivation shown
- [ ] terminal value computed + method stated (perpetuity growth OR exit multiple)
- [ ] equity bridge: EV - net debt (+/- minority/preferred/equity-method) -> equity value; per-share = equity/diluted shares (treasury-stock method)
- [ ] sensitivity table on >= 2 assumptions -> a RANGE, not a point estimate
Review: llm-judge
- [ ] growth/margin assumptions reasonable (paired with the explicit-assumptions + sensitivity hard gate)
```
- Verification: script recomputes each ratio == formula on cited inputs; discount rate == WACC; equity-bridge + per-share recompute; sensitivity has >=2 varied inputs. HARD STOP: verifies MODEL MECHANICS, not that the valuation is "right". US-008 = licensed professional (Financial disclaimer).
- Adapts to: credit analysis, M&A screening (add precedent transactions), competitor benchmarking; EV/EBITDA default, EV/Revenue pre-profit, P/E financials.
- Sources: https://analystprep.com/cfa-level-1-exam/financial-reporting-and-analysis/financial-statement-analysis-steps/ ; https://ryanoconnellfinance.com/dcf-valuation-multiples/

### D16 - Personal financial plan (budget + debt payoff)
- Engine: PRD (or goal for a monthly-review loop). Matches intent: "make a budget", "pay off my debt", "personal financial plan", "invest vs pay down debt".
- Skeleton: US-001 gather inputs (after-tax income, expenses, every debt: balance/APR/minimum); US-002 50/30/20 budget; US-003 snowball schedule; US-004 avalanche schedule; US-005 compare interest + months-to-freedom; US-006 emergency fund + assumptions/risk; US-REVIEW user picks a method + confirms.
- Example (US-004):
```
**Acceptance Criteria:**
- [ ] debts ordered by APR descending
- [ ] each debt accrues monthly interest = balance x (APR/12); minimums to all + extra 20% to top-APR debt
- [ ] "total interest paid" recomputes to the stated total (script re-runs the amortization)
- [ ] "months to debt-free" matches the month the last balance hits <= 0
- [ ] avalanche total interest <= snowball total interest (else inputs are wrong)
```
- Verification: script -- budget buckets sum to 100% (+/-0.5%); independently re-run BOTH amortizations, assert totals/months match. US-REVIEW = human picks snowball (momentum) vs avalanche (cost); EDUCATIONAL, not advice (Financial disclaimer). Financial Order of Operations: match -> high-interest debt -> emergency fund -> tax-advantaged -> low-interest debt last (debated points flagged, not resolved).
- Adapts to: debt-payoff-only, retirement-readiness, savings-goal planning.
- Sources: https://www.unfcu.org/financial-wellness/50-30-20-rule/ ; https://www.fidelity.com/learning-center/personal-finance/avalanche-snowball-debt ; https://www.calculatorian.com/en/articles/financial/financial-operations-order

## Education & real-life

### D17 - Children's teaching unit (Backward Design)
- Engine: PRD. Matches intent: "make a lesson plan/unit for kids", "curriculum for grade N", "teaching materials for children".
- Skeleton: US-001 Stage 1 desired results (goals, understandings, essential questions); US-002 objectives with measurable Bloom verbs; US-003 Stage 2 assessment evidence; US-004 objective->assessment alignment map; US-005 Stage 3 learning plan (WHERETO); US-006 UDL + developmental-appropriateness pass; US-007 readability check for student text; US-REVIEW teacher/parent sign-off.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] >= 3 objectives stated
- [ ] every objective begins with a measurable Bloom verb (remember/understand/apply/analyze/evaluate/create); no "understand/know/appreciate" as the verb
- [ ] each objective names an observable condition + content (e.g. "Given a CVC word, the student will blend the three phonemes to read it aloud")
- [ ] the named standard code appears verbatim next to each objective
Review: llm-judge
- [ ] developmentally appropriate for the grade (paired with the measurable-verb hard gate)
```
- Verification: script -- objectives parse to Bloom verbs (>=3, all measurable); alignment map is a bijection (every objective assessed, no orphan assessment); textstat Flesch-Kincaid grade within band +/-1. US-REVIEW = teacher/parent (materials are drafts).
- Adapts to: any grade Pre-K..12, any subject, any standard (Common Core/NGSS/state); swap the Stage-1 goal source.
- Sources: https://blog.eduplanet21.com/3-stages-of-the-understanding-by-design-template-eduplanet21 ; https://tips.uark.edu/blooms-taxonomy-verb-chart/ ; https://udlguidelines.cast.org/

### D18 - NGSS 3-dimensional science lesson
- Engine: PRD. Matches intent: "science lesson for kids", "NGSS-aligned unit", "hands-on STEM lesson".
- Skeleton: US-001 select Performance Expectation(s); US-002 name the DCI; US-003 name the SEP (1 of 8); US-004 name the CCC; US-005 phenomenon-driven lesson blending all three; US-006 3-dimensional assessment; US-REVIEW teacher sign-off.
- Example (US-006):
```
**Acceptance Criteria:**
- [ ] the assessment requires the DCI content AND the SEP AND the CCC together (not fact-recall)
- [ ] the PE code (e.g. "5-PS1-1") appears verbatim
- [ ] a clarification statement / assessment boundary is honored
```
- Verification: script -- one DCI + one of 8 named SEPs + one CCC all present and labeled; PE code matches the NGSS pattern; assessment references all three dimensions. US-REVIEW = teacher (grade-appropriateness + lab safety).
- Adapts to: any K-12 band, any domain (Physical/Life/Earth-Space/Engineering); pair with D17 for the assessment scaffold.
- Sources: https://greatminds.org/science/blog/phd-science/breaking-down-the-next-generation-science-standards ; https://www.nextgenscience.org/sites/default/files/Appendix%20F%20%20Science%20and%20Engineering%20Practices%20in%20the%20NGSS%20-%20FINAL%20060513.pdf

### D19 - Phonics scope-and-sequence
- Engine: PRD (or goal until every skill has cumulative review). Matches intent: "phonics program/sequence", "teach my child to read", "early-literacy scope and sequence".
- Skeleton: US-001 grade band + starting point (after basic phonemic awareness); US-002 order skills simple->complex; US-003 cumulative-review schedule (4-6 weeks); US-004 mastery gates between phases; US-005 decodable practice text per skill; US-REVIEW teacher aligns to adopted program.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] sequence starts with letter-sound correspondences / short vowels, then CVC words
- [ ] blends and digraphs come AFTER CVC mastery
- [ ] long vowels / silent-e before vowel teams and diphthongs
- [ ] r-controlled and multisyllabic words come last
- [ ] no skill depends on a pattern introduced later (no forward reference)
```
- Verification: script -- topological check: the sequence is a valid toposort of a prerequisite DAG (no skill before its prerequisite); every skill has >=4 weeks of subsequent review. US-REVIEW = teacher (an adopted program's own sequence wins).
- Adapts to: Pre-K..grade 3; swap in a published sequence (Keys to Literacy, UFLI) -- "no universally agreed sequence" so encode only TRUE prerequisites.
- Sources: https://keystoliteracy.com/blog/systematic-phonics-scope-and-sequence/ ; https://leadinliteracy.com/a-science-of-reading-aligned-phonics-scope-and-sequence-for-k-2/

### D20 - ATS resume + interview prep
- Engine: PRD. Matches intent: "write/fix my resume", "tailor my resume to a job", "prep for an interview", "STAR stories".
- Skeleton: US-001 extract must-have keywords from the posting; US-002 reverse-chronological single-column ATS-safe format; US-003 quantified achievement bullets; US-004 keyword coverage vs posting; US-005 3-5 STAR stories mapped to competencies; US-006 length + section-order + date-consistency; US-REVIEW human truthfulness check.
- Example (US-005):
```
**Acceptance Criteria:**
- [ ] 3 to 5 stories, each labeled Situation / Task / Action / Result
- [ ] each story's Action section is the longest part
- [ ] each Result quantified where possible
- [ ] each story maps to >= 1 named competency from the job posting
- [ ] stories use "I", not "we", in the Action
```
- Verification: script -- resume single-column/no-tables/standard headers; keyword coverage >= 0.7 of must-haves WITHOUT stuffing; >=70% of bullets contain a number; STAR parser (4 parts, Action longest). US-REVIEW = HUMAN (no fabricated roles/metrics before sending).
- Adapts to: any role/seniority; length 1pg <10yr, 2pg 10+.
- Sources: https://bestjobsearchapps.com/articles/en/best-resume-format-for-2026-reversechronological-for-ats-and-recruiters ; https://capd.mit.edu/resources/the-star-method-for-behavioral-interviews/

### D21 - Rental-property underwriting
- Engine: PRD. Matches intent: "analyze a rental property", "should I buy this rental", "underwrite this real-estate deal", "cap rate / cash-on-cash".
- Skeleton: US-001 inputs (price, rent, all OpEx, financing, PITIA); US-002 1% screen (labeled a screen); US-003 NOI + cap rate; US-004 cash-on-cash; US-005 DSCR (state residential vs commercial form); US-006 full pro-forma + expense-realism red flags; US-REVIEW human buy/no-buy.
- Example (US-005):
```
**Acceptance Criteria:**
- [ ] the pro-forma DECLARES its DSCR form: residential = Gross Monthly Rent / Monthly PITIA, OR commercial = NOI / Annual Debt Service
- [ ] PITIA itemized (principal, interest, taxes, insurance, association) -- not just P+I
- [ ] the computed DSCR recomputes from the itemized inputs
- [ ] flags "deal fails" if DSCR < the stated lender threshold (typically 1.20-1.25)
```
- Verification: script recomputes NOI/cap-rate/CoC/DSCR from raw inputs (match to 2 decimals); PITIA has all 5 components; the 1% "screen" does NOT gate the buy decision. US-REVIEW = HUMAN buy/no-buy; educational, not advice. Cap Rate = NOI/Value (NOI excludes mortgage); appraiser Form 1007 market rent binds (common deal-failure).
- Adapts to: residential vs commercial (DSCR form changes -- the trap); any market.
- Sources: https://brightpathinvestor.com/blog/rental-property-analysis.html ; https://dscrauthority.com/learn/how-dscr-is-calculated/ ; https://homeabroadinc.com/real-estate/1-percent-rule-rental-property/

### D22 - Weekly meal / nutrition plan
- Engine: PRD. Matches intent: "make a meal plan", "weekly healthy menu", "MyPlate meal plan".
- Skeleton: US-001 calorie level + food-group targets (cup/oz-equivalents); US-002 half-the-plate fruits+veg; US-003 whole-grain + low-fat-dairy substitution; US-004 vegetable subgroup variety across the week; US-005 7-day plan hitting daily targets; US-REVIEW human/dietitian review.
- Example (US-002):
```
**Acceptance Criteria:**
- [ ] for each main meal, fruits + vegetables together fill >= half the plate
- [ ] vegetables occupy a larger share than fruits
- [ ] >= 50% of fruit servings are whole fruit (not juice)
```
- Verification: script -- sum cup/oz-equivalents per group per day within +/-10% of the chosen-calorie targets; all 5 veg subgroups appear across 7 days; >=50% of grains whole. US-REVIEW = human/dietitian (allergies/conditions/budget); general wellness, NOT medical nutrition therapy.
- Adapts to: any calorie level (USDA patterns 1,000-3,200 kcal), any preference/budget; NOT for therapeutic diets without a professional.
- Sources: https://www.myplate.gov/ ; https://www.dietaryguidelines.gov/sites/default/files/2020-12/Dietary_Guidelines_for_Americans_2020-2025.pdf

## Domain long tail
Runners-up researched, add when proven: productized-service offer (public
revenue dashboards), AIDA/TOFU-MOFU-BOFU funnel model. Full source material for
all domain recipes: `recipe-source-material.md`.

---

# Children's game-production recipes (G01-G17)

17 recipes for PRODUCING educational teaching games for children, toddler ->
high school. Each pairs a sourced learning-science + game-design framework (the
methodology) with a concrete pre-made game idea, a live SOTA-research step, and
checkable gates. Covers both "games that teach" (TYPE-A) and "students make
games" (TYPE-B, secondary).

## Two rules every recipe shares

**US-000 -- Research current SOTA ideas (/smart-crawler patchright)** is the FIRST
story of every recipe: run the recipe's queries via
`python <smart-crawler SKILL_DIR>/smart_crawler.py --query "..." --channel patchright --max-results 5`
(or REST `POST localhost:9999/search {channel:patchright, browser_engine:google, query}`),
fetch the 2-3 best sources, and fold >=2 fresh mechanic ideas into the design doc
before building. Acceptance: `- [ ] >=3 queries run, >=2 sources fetched, >=2 fresh
ideas logged with source URLs`. This makes the recipe pull FRESH SOTA, not just
the baked-in template.

**Final human gate (never auto-pass).** Every recipe ends at `### US-REVIEW`: (a) a
human developmental-appropriateness + CHILD-SAFETY sign-off, and (b) a real-child
playtest (bar: N of M test children complete the core loop unaided). A script only
runs the safety checklist and confirms the game is well-formed; only a human +
playtest can certify a child learns/enjoys and that content is safe. Child safety
(choke hazards, screen-time, flash-rate, content) is non-negotiable. NOTE: the game
templates are design-mappings onto the cited research (grounded, not themselves
RCT-validated); a few numeric gates (spacing params, sorting order, choke/flash
sizes) are pilot-hypotheses/common-practice -- confirm against CPSC/AAP/curriculum.

## Early years (ages 1-5)

### G01 - Cause-and-effect toy (toddler 1-3)
- Engine: PRD. Matches intent: "game for my 1-2 year old", "cause and effect toy", "learning game for a baby/toddler that isn't a screen".
- Methodology: Piaget sensorimotor **circular reaction** ("little scientist" trial-and-error) + MDA ("the mechanic IS the learning") + AAP screen-time reality (physical/parent-mediated default; no screen media <18mo).
- Pre-made idea: "Poppet Panel" -- a 4-button tactile panel; each button triggers ONE immediate distinct effect. L1: any press -> its effect. L2: rewards varying the action (press harder / two at once) with a new combined effect.
- Skeleton: US-000 SOTA research; US-001 objective (intentional cause->effect); US-002 core mechanic (one action -> one immediate effect); US-003 age/safety gate; US-004 difficulty (any-press -> reward-for-variation); US-005 caregiver-modeling hooks; US-006 session/re-engagement; US-REVIEW.
- Example (US-003 age & safety):
```
- [ ] no small parts < 1.75in diameter (choke-hazard gate) for the physical build
- [ ] digital variant: zero autoplay for <18mo; 18-24mo requires an on-screen "play with a grown-up" gate
- [ ] no flashing > 3Hz (seizure guard); volume capped at 75 dB
- [ ] all effects are calm/positive (no startle/loss states)
```
- Verification: script asserts 4 inputs -> 4 unique effect IDs, latency <=400ms, runs the age/safety checklist as a pass/fail table, session default <=5 min. US-REVIEW = human safety sign-off + 3/3 toddlers trigger the loop unaided after one adult demo.
- SOTA queries: "toddler cause-and-effect toy research little scientist 12-18 months 2026"; "parent-mediated sensory play under 2 AAP screen time"; "accessible switch/joystick cause-effect game toddler disability".
- Adapts to: object permanence (peekaboo flap), turn-taking (two-child), accessibility (switch/joystick digital).
- Sources: https://www.ncbi.nlm.nih.gov/books/NBK537095/ ; https://health.choc.org/updated-aap-recommendations-for-screen-time/ ; https://educationalgamedesign.com/mechanics-dynamics-and-aesthetics-mda-framework-by-hunicke-leblanc-and-zubek.html

### G02 - Phonemic-awareness game (preschool 3-5)
- Engine: PRD. Matches intent: "rhyming game for preschool", "phonological/phonemic awareness game", "pre-reading sound game".
- Methodology: phonological-awareness hierarchy (rhyme -> alliteration -> syllable -> phoneme) + NAEYC DAP (content through play) + MDA intrinsic ("learning IS the mechanic").
- Pre-made idea: "Sound Zoo -- Odd One Out" -- three animals call out; two names rhyme, one doesn't; tap the odd one. Audio-first. S1 rhyme, S2 alliteration, S3 phoneme isolation ("feed the animal whose name starts with /s/").
- Skeleton: US-000; US-001 objective (correct hierarchy rung); US-002 core (auditory decision); US-003 DAP (no pushed-down letter drilling); US-004 difficulty rhyme->phoneme; US-005 vocabulary band; US-006 fading hints; US-REVIEW.
- Example (US-002 core mechanic):
```
- [ ] the win condition is decidable from audio alone (mute the visuals -> still solvable)
- [ ] no round can be solved by matching letters/pictures instead of sounds
- [ ] each round targets exactly one phonological skill
- [ ] the correct answer plays the sound contrast back (immediate auditory feedback)
```
- Verification: script runs the mute-solvability check, asserts one-skill-per-item, validates vocab against a preschool word-bank, session <=8 min. US-REVIEW = literacy-specialist sign-off + 3/3 complete a rhyme round unaided.
- SOTA queries: "best preschool phonemic awareness games 2026 rhyme alliteration"; "phonological awareness developmental sequence onset rime research"; "audio-first pre-reading game learning is the mechanic".
- Adapts to: syllable-clapping, blending/segmenting toggle, bilingual sound sets, letter-sound bridge for 5s.
- Sources: https://www.naeyc.org/resources/pubs/tyc/winter2024/word-play-throughout-the-day ; https://www.readingrockets.org/literacy-home/reading-101-guide-parents/your-kindergartener/phonological-and-phonemic-awareness ; https://www.naeyc.org/resources/position-statements/dap/definition

### G03 - Subitizing / counting game (preschool 3-5)
- Engine: PRD. Matches intent: "counting game for preschool", "number sense / subitizing game", "early math readiness".
- Methodology: subitizing supports counting -> cardinality (four pillars: verbal counting, one-to-one, cardinality, subitizing) + Evidence-Centered Design stealth assessment (in-game actions = evidence).
- Pre-made idea: "Quick-Flash Feast" -- dot/dice patterns flash ~1.5s then hide; the child grabs that many snacks for a puppet (subitize -> cardinality). S1 1-3 dice patterns, S2 1-5 mixed, S3 count-on. Each grab logs an ECD evidence record.
- Skeleton: US-000; US-001 objective; US-002 core (respond to perceived quantity, not a numeral); US-003 DAP; US-004 difficulty subitize 1-3 -> 1-5 -> count-on; US-005 ECD evidence log; US-006 one-to-one feedback; US-REVIEW.
- Example (US-002 core mechanic):
```
- [ ] flash duration <= 2s so the set cannot be serially counted (forces subitizing) in S1-2
- [ ] no written numeral appears in the subitizing sprints (quantity, not symbol)
- [ ] the child's response is a quantity of objects/taps equal to the set
- [ ] a correct response replays a slow count of the set (cardinality reinforcement)
```
- Verification: script asserts flash <=2s, scans assets for numerals in S1-2 (fail if present), set-size ceilings non-decreasing, validates the ECD evidence schema, session <=8 min. US-REVIEW = early-math specialist + 3/3 complete an S1 round unaided.
- SOTA queries: "preschool subitizing counting game evidence-based 2026 cardinality"; "subitizing supports counting instruction research"; "stealth assessment early numeracy evidence-centered design".
- Adapts to: ten-frames, more/fewer comparison, finger-count multisensory, number-word bridge.
- Sources: https://pmc.ncbi.nlm.nih.gov/articles/PMC6208324/ ; https://ies.ed.gov/learn/blog/new-early-math-toolkit-provides-solution-educator-professional-needs ; https://myweb.fsu.edu/vshute/pdf/design.pdf

### G04 - Sort-and-match game (ages 2-4)
- Engine: PRD. Matches intent: "shape sorting game", "color matching for toddlers", "sorting / classifying / logic game".
- Methodology: sorting developmental order (shape -> size -> color -> function/category; color notably later) + Vygotsky ZPD with fading scaffolds + Montessori level-tuning.
- Pre-made idea: "Tidy-Up Bins" -- objects tumble out; child drops each into the matching bin. S1 shape, S2 size, S3 color, S4 function/category. Adult scaffold starts high and fades.
- Skeleton: US-000; US-001 objective; US-002 core (match target attribute only); US-003 age/safety; US-004 difficulty shape->...->category; US-005 fading scaffold; US-006 session/small-win pacing; US-REVIEW.
- Example (US-005 fading scaffold):
```
- [ ] Level 1 offers a visible cue (matching outline/highlight on the correct bin)
- [ ] the cue reduces across at least 3 support tiers (script reads cue-strength config)
- [ ] the final tier presents no cue (independent performance)
- [ ] a miss re-raises support by one tier (adaptive, not punitive)
```
- Verification: script asserts sprint order + a color-gate flag (color after shape+size), one-attribute-per-sprint, >=3 monotonically-decreasing cue tiers ending at zero, the age/safety checklist, session <=6 min. US-REVIEW = human sign-off + 3/3 complete the shape sprint at the no-cue tier.
- SOTA queries: "toddler shape sorting developmental sequence research 2026"; "Vygotsky ZPD fading scaffold preschool adaptive game"; "Montessori sorting classifying game design".
- Adapts to: pattern/sequencing (AB, ABC), multi-attribute sort, nesting/stacking, peer (mixed-age) version.
- Sources: https://joycat.com/blogs/blog/shape-sorters-for-toddlers-your-guide-to-developmental-play ; https://www.simplypsychology.org/zone-of-proximal-development.html . (Flag: the sorting-order sequence is educator-cited common-practice, not peer-reviewed acquisition-order research.)

### G05 - Pretend-play scenario game (ages 2.5-5)
- Engine: PRD. Matches intent: "pretend/role-play game", "imaginative game for preschoolers", "turn-taking / vocabulary play".
- Methodology: the ~18-24mo sensorimotor->symbolic shift (readiness for pretend) + NAEYC playful-learning (dramatic play) + Vygotsky play as the prime ZPD engine (MKO dialogue).
- Pre-made idea: "Little Shopkeeper" -- child alternates shopkeeper/customer with a caregiver/peer. S1 object substitution (a block "is" an apple), S2 scripted turn-taking, S3 open-ended extension. Vocabulary logged as prompts delivered, not scored on the child.
- Skeleton: US-000; US-001 objective (substitution + turn-taking + vocab); US-002 core (the play IS the pretend act, not a quiz); US-003 symbolic-readiness gate (~2.5+); US-004 difficulty; US-005 scaffold prompts (fading); US-006 vocab band + pacing; US-REVIEW.
- Example (US-002 core mechanic):
```
- [ ] the win state is completing a pretend exchange, not answering a factual question
- [ ] at least one object-substitution moment is built into each scenario
- [ ] turn-taking alternates child/partner at least 3 times per round
- [ ] no round blocks progress on a "correct answer" (open, non-punitive)
```
- Verification: script asserts >=1 substitution flag + >=3 turn-alternations per scenario, no hard-fail gate, target vocab <=8 words vs the preschool word-bank, session <=10 min. US-REVIEW = early-childhood reviewer + 3/3 complete a full pretend exchange with a partner.
- SOTA queries: "preschool dramatic pretend play game vocabulary turn-taking 2026"; "symbolic play readiness 18-24 months research"; "Vygotsky play ZPD scaffolding language role play".
- Adapts to: doctor/kitchen/post-office skins, solo-with-caregiver vs peer, emotion-naming module, bilingual.
- Sources: https://www.ncbi.nlm.nih.gov/books/NBK537095/ ; https://www.naeyc.org/resources/pubs/yc/summer2022/power-playful-learning ; https://www.myteachingcupboard.com/blog/vygotskys-play-theory-a-guide-for-play-based-teachers

## Elementary (K-5, ages 5-11)

### G06 - Number-Line Racers (K-5, math fluency)
- Engine: PRD. Matches intent: "math fact fluency game", "number sense / number line game", "make a math game for my class".
- Methodology: Habgood **intrinsic integration** -- the learning content is delivered through the core mechanic ("a player cannot win by guessing"); number-line movement is the research-favored representation.
- Pre-made idea: a 0-20 (K-2) or 0-120 (3-5) track. Each turn: flip a dot/ten-frame card (K-2 subitize to move) or draw number cards and compute the operation to determine spaces moved (3-5). Land exactly on the target to win.
- Skeleton: US-000; US-001 objective + CCSS code; US-002 core mechanic teaches the skill; US-003 subitize (K-2) / strategy (3-5) tier; US-004 monotonic ramp (within 5 -> 10 -> 20 -> 120); US-005 immediate feedback; US-006 no-guess guarantee; US-REVIEW.
- Example (US-002 core mechanic):
```
- [ ] a player's spaces moved EQUALS the result of the required computation
- [ ] a turn cannot complete without producing a numeric answer
- [ ] there is no alternate win path that bypasses computation (no dice-only movement)
- [ ] the US-001 objective names the SAME operation the mechanic requires
```
- Verification: script asserts a CCSS code is present (regex), move==computation_result over 20 generated turns, no win path lacks a compute step, rules reading level <= grade+1 (textstat). A bare `Review: llm-judge` line plus the criterion `- [ ] the core move REQUIRES the target skill; a child cannot win by guessing` (hard gate). US-REVIEW = teacher + 3/4 complete a lap unaided + pre/post facts logged.
- SOTA queries: "intrinsic integration math games research 2026"; "best 3rd grade multiplication game mechanics"; "subitizing dot card game number sense".
- Adapts to: any operation (addition->multiplication), place value, integers, money.
- Sources: https://shura.shu.ac.uk/3556/1/Habgood_Ainsworth_final.pdf ; https://www.teachley.com/best-fractions-games ; https://primarydelightteaching.com/use-games-to-build-subitizing-skills/

### G07 - Decodable Treasure Hunt (K-3, phonics/fluency)
- Engine: PRD. Matches intent: "phonics/decoding game", "reading fluency game", "spaced/cumulative review".
- Methodology: Simple View of Reading (decoding is essential) + word-family sorting + repeated spaced retrieval (repeats spaced; immediate re-attempt after a miss).
- Pre-made idea: a map of "islands", each a word family. To move, decode/tap-blend the decodable word. Mastered patterns re-seed into later islands with >=3 intervening items; a miss triggers an immediate re-blend. Treasure = read a short decodable passage.
- Skeleton: US-000; US-001 objective + scope-and-sequence alignment; US-002 core (decode-to-advance); US-003 word-family progression; US-004 spaced-retrieval schedule; US-005 decodability constraint; US-006 fluency feedback; US-REVIEW.
- Example (US-005 decodability):
```
- [ ] every game word uses only graphemes taught at or before its island
- [ ] sight words are limited to the taught high-frequency list
- [ ] passage reading level <= grade band (textstat)
```
- Verification: script asserts word graphemes subset of taught_graphemes[island], sight words in the approved list, passage textstat <= grade, repeats >=3 apart, miss -> same-word re-attempt. US-REVIEW = teacher oral-reading review + 3/4 read island-3 words at >=80% accuracy unaided.
- SOTA queries: "decodable phonics game spaced retrieval evidence 2026"; "word family sort game science of reading K-2"; "repeated reading fluency game mechanics".
- Adapts to: spelling/encoding (flip to "write the word"), sight words, syllable types, ELL vocabulary.
- Sources: https://www.kyreadingresearch.org/wp-content/uploads/2025/09/Phonics-Review-K-3.pdf ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8126157/ ; https://satcblog.com/phonics-fluency-games/ . (Flag: spaced-retrieval RCT params were mostly novel words / young DLD kids -> treat spacing numbers as a pilot hypothesis.)

### G08 - Stealth-Assessed Science Sandbox (3-5, science)
- Engine: PRD. Matches intent: "science concept game", "game that measures learning without a test".
- Methodology: Evidence-Centered Design (Mislevy: competency/evidence/task models) + stealth assessment (Shute) -- assessment embedded in play.
- Pre-made idea: a 2-D sandbox where the child draws simple machines (ramps, levers, pendulums) to guide a ball to a target; every solution elicits evidence about a force/motion concept. A rule table (classroom substitute for a Bayes net) infers "understands ramps/momentum" from which solution is built.
- Skeleton: US-000; US-001 competency model + NGSS codes; US-002 evidence model; US-003 task model (puzzles force the concept); US-004 difficulty single->combined concept; US-005 teaching feedback; US-006 teacher stealth-score dashboard; US-REVIEW.
- Example (US-002 evidence model):
```
- [ ] every target concept in US-001 maps to >=1 observable in-game action
- [ ] each observable maps to a scoring rule (correct solution => concept evidence)
- [ ] no concept is scored solely by a multiple-choice popup (must be behavioral)
- [ ] the evidence rules are documented in a machine-readable table
```
- Verification: script asserts every competency has >=1 evidence row referencing a real logged action, 0 mcq-only evidence, concept-count ramp monotonic. A bare `Review: llm-judge` line plus the criterion `- [ ] each puzzle solution genuinely requires the concept; it cannot be brute-forced` (hard gate). US-REVIEW = teacher validity review + the stealth score tracks the teacher's own judgment on >=1 child.
- SOTA queries: "stealth assessment educational game 2026"; "evidence-centered design game-based assessment"; "Physics Playground Bayesian network scoring".
- Adapts to: ecosystems, states of matter, circuits, geometry (any build-reveals-understanding domain).
- Sources: https://files.eric.ed.gov/fulltext/ED522835.pdf ; https://files.eric.ed.gov/fulltext/ED612156.pdf ; https://myweb.fsu.edu/vshute/pdf/IJGCMS.pdf

### G09 - Design-your-own game (ScratchJr/Scratch) (K-5, coding/CT)
- Engine: PRD. Matches intent: "ScratchJr/Scratch coding game", "intro coding project for kids", "computational thinking".
- Methodology: constructionism + computational thinking (Wing); CAL-ScratchJr cluster RCT showed a medium positive effect (Cohen's d = 0.68) on 2nd-graders' coding; Gee's producer principle (learner as producer, not consumer).
- Pre-made idea: a project card ("make the cat catch 3 apples"). K-2: sequence + loop blocks in ScratchJr. 3-5: add a variable score + a conditional in Scratch. Success = the built artifact runs the required CT construct -- the making is the assessment.
- Skeleton: US-000; US-001 CT objective + CSTA/standard; US-002 build-the-artifact task; US-003 scaffolded project cards; US-004 ScratchJr(K-2) vs Scratch(3-5) branch; US-005 debugging feedback; US-006 artifact rubric; US-REVIEW.
- Example (US-003 scaffolded cards):
```
- [ ] project cards are ordered sequence -> loop -> conditional -> variable
- [ ] each card names the ONE new CT construct it introduces
- [ ] each card reuses at least one prior construct (cumulative)
- [ ] card text reading level <= grade band
```
- Verification: script asserts each construct introduced once + cumulatively reused, text textstat <= grade, and a reference solution's block-JSON contains the required opcode. A bare `Review: llm-judge` line plus the criterion `- [ ] the built project truly uses the construct; it does not fake it` (hard gate). US-REVIEW = teacher rubric review + 3/4 build a running project with the target construct unaided.
- SOTA queries: "ScratchJr computational thinking RCT elementary 2026"; "Scratch game design loops conditionals grade 4"; "unplugged coding computational thinking K-2".
- Adapts to: math (build a quiz game), ELA (interactive narrative), art, robotics/unplugged.
- Sources: https://www.sciencedirect.com/science/article/abs/pii/S0959475224001683 ; https://pmc.ncbi.nlm.nih.gov/articles/PMC11109739/ ; https://mason.gmu.edu/~lsmithg/jamespaulgee2print.html

### G10 - Fraction Number-Line Duel (3-5, fractions)
- Engine: PRD. Matches intent: "fraction game", "compare/equivalent fractions game", "number-line reasoning".
- Methodology: number-line-over-pie consensus (bar/number-line builds fraction-whole understanding; targets CCSS.3.NF.A.2) + benchmark reasoning (0/1/2 anchors) + Csikszentmihalyi flow (challenge-skill channel).
- Pre-made idea: a "war"/trick-taking deck of fraction cards. Each round players reveal a card and place/judge it on a shared 0-1 number line (or against benchmarks 0, 1/2, 1); higher/closer takes the trick. You cannot win a trick without a correct placement.
- Skeleton: US-000; US-001 objective + CCSS.3.NF; US-002 compare-on-number-line core; US-003 benchmark -> equivalence -> mixed numbers; US-004 flow-tuned difficulty; US-005 self-check answer strip; US-006 no-guess guarantee; US-REVIEW.
- Example (US-002 core mechanic):
```
- [ ] a trick cannot be won without a correct number-line placement (no luck-only win)
- [ ] every card's fraction is placeable/decidable against the benchmark set
- [ ] the objective names the same comparison the mechanic requires
- [ ] a correct placement replays the answer strip (immediate feedback)
```
- Verification: script asserts every fraction is placeable vs benchmarks, difficulty non-decreasing, card text textstat <= grade+1. US-REVIEW = teacher + 3/4 correctly place 3/4 vs 2/3 unaided.
- SOTA queries: "fraction number line card game evidence grade 4 2026"; "benchmark fractions 0 half 1 game mechanic"; "flow theory difficulty curve math game".
- Adapts to: decimals, percentages, integers on a number line, equivalent-fraction concentration.
- Sources: https://www.teachley.com/best-fractions-games ; https://www.mathcoachscorner.com/2012/11/fun-with-fractions/ ; https://yukaichou.com/gamification-analysis/flow-theory-complete-guide-csikszentmihalyi-optimal-experience/

### G11 - Morpheme Builder (3-5, spelling/morphology)
- Engine: PRD. Matches intent: "spelling game", "word study / morphology game", "prefixes/suffixes/roots".
- Methodology: repeated spaced retrieval (production beats recognition; spacing + post-miss re-attempt) targeting high-utility morphemes (re, pre, un, dis, mis) for transfer.
- Pre-made idea: a tile/card builder. Draw a root, construct and SPELL a real word by adding taught affixes; a target morpheme is re-drawn only after >=3 intervening items; a miss triggers an immediate re-spell; delayed "review rounds" re-test earlier morphemes. Points for productions, not recognitions.
- Skeleton: US-000; US-001 objective + morphology scope; US-002 retrieve-and-spell (production); US-003 affix progression; US-004 spaced-retrieval schedule; US-005 feedback (retrieve -> reveal); US-006 transfer round; US-REVIEW.
- Example (US-002 + US-004):
```
- [ ] every scored action is a produced spelling, not a multiple-choice selection
- [ ] each target morpheme reappears after >= 3 intervening items (spacing)
- [ ] a missed morpheme triggers an immediate re-spell of that morpheme
- [ ] a delayed review round re-tests morphemes from earlier levels
```
- Verification: script asserts scored actions are productions, min gap between repeats >=3, a delayed review phase exists. US-REVIEW = teacher + 3/4 correctly build 2 target words unaided + 1-week retention logged.
- SOTA queries: "morphology spelling game retrieval practice elementary 2026"; "high-utility prefix game re pre un dis mis"; "production vs recognition vocabulary game".
- Adapts to: vocabulary/meaning, Greek/Latin roots, syllable-type spelling, ELL word study.
- Sources: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8126157/ ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11087082/ . (Flag: spacing params are a classroom pilot-hypothesis, not settled.)

## Secondary (middle + high, ages 11-18)

### G12 - LM-GM Serious Game Blueprint (TYPE-A, any subject)
- Engine: PRD. Matches intent: "build a game to teach subject X", "serious game design", "educational game for my students".
- Methodology: **LM-GM** (Learning Mechanics <-> Game Mechanics; Arnab et al. 2015) -- translate every learning goal into a game mechanic via a Serious Game Mechanic (SGM) -- plus **MDA** (mechanics->dynamics->aesthetics).
- Pre-made idea: a supply-and-demand market simulation (economics; GM auction/price-feedback <-> LM experiment/observe) OR an algebra graphing game (GM launch a projectile by setting slope+intercept <-> LM apply/immediate-feedback). Row template: `[Objective] -> [Learning Mechanic] -> [SGM] -> [Game Mechanic]`.
- Skeleton: US-000; US-001 objectives + audience (Bloom-tagged); US-002 LM-GM mapping table (0 orphans); US-003 core loop / MDA; US-004 systems + balance; US-005 embedded assessment; US-006 playable build + instrumentation; US-REVIEW-S1 teacher LM-GM review; US-REVIEW-S2 classroom playtest.
- Example (US-002 LM-GM table):
```
- [ ] a table exists with columns: Objective | Learning Mechanic | Serious Game Mechanic | Game Mechanic
- [ ] every learning objective from US-001 appears in exactly one row (0 orphan objectives)
- [ ] every game mechanic in the design appears in >=1 row (0 decorative mechanics)
- [ ] each row cites the Bloom level
```
- Verification: script parses the table -> asserts 0 orphan objectives AND 0 orphan mechanics (hard gate); launches the build headless and asserts it emits the assessment event on a scripted playthrough. A bare `Review: llm-judge` line plus the criterion `- [ ] the mapping is pedagogically coherent; the SGM genuinely realizes the LM`. US-REVIEW-S2 = teacher confirms the assessed behavior is valid evidence + real classroom playtest.
- SOTA queries: "serious game design LM-GM framework 2026"; "Arnab serious game mechanic SGM mapping example"; "MDA educational game mechanics dynamics aesthetics".
- Adapts to: any subject (algebra, chemistry, history, biology), any band, digital or paper prototype.
- Sources: https://bera-journals.onlinelibrary.wiley.com/doi/abs/10.1111/bjet.12113 ; https://seriousgamessociety.org/wp-content/uploads/2016/09/lmgm_framework.pdf ; https://www.researchgate.net/publication/228884866_MDA_A_Formal_Approach_to_Game_Design_and_Game_Research

### G13 - Stealth-Assessment Learning Game (TYPE-A)
- Engine: PRD. Matches intent: "game that assesses learning in-game", "measure a hard-to-test skill through play".
- Methodology: Evidence-Centered Design + Stealth Assessment (Shute) -- competency inferred from in-game actions (Physics Playground, Use Your Brainz exemplars).
- Pre-made idea: a physics puzzle game (draw ramps/levers to guide a ball; solutions scored as evidence of Newton's laws) OR a problem-solving tower-defense (placement decisions = evidence of a problem-solving competency model). Template: `Competency model -> Evidence rules -> Task model`.
- Skeleton: US-000; US-001 competency model (sub-skills); US-002 LM-GM mapping; US-003 evidence model; US-004 task model; US-005 build + telemetry pipeline; US-006 scoring/rubric -> competency estimate; US-REVIEW-S1 evidence-validity review; US-REVIEW-S2 estimate tracks a post-test.
- Example (US-003 evidence model):
```
- [ ] each sub-skill in the competency model has >=1 named in-game observable action
- [ ] each observable maps to a scoring rule (action -> evidence -> competency update)
- [ ] no sub-skill lacks an observable (0 unmeasured sub-skills)
```
- Verification: script asserts 100% competency->evidence coverage (0 unmeasured sub-skills, hard gate), telemetry log contains every declared observable on a scripted playthrough, build exits 0. A bare `Review: llm-judge` line plus the criterion `- [ ] every piece of evidence is valid for the competency it claims`. US-REVIEW-S2 = teacher/expert confirms validity + correlate the estimate with a paper post-test.
- SOTA queries: "stealth assessment serious game evidence-centered design 2026"; "Shute competency evidence task model"; "Bayes net competency estimate educational game".
- Adapts to: physics, math problem-solving, financial literacy, creativity; scale to a rubric-based (not Bayes-net) evidence model for classroom feasibility.
- Sources: https://files.eric.ed.gov/fulltext/ED612156.pdf ; https://link.springer.com/article/10.1007/s11423-023-10232-1 ; https://myweb.fsu.edu/vshute/pdf/pvz.pdf

### G14 - Constructionist Game-Dev Unit in Scratch (TYPE-B, middle)
- Engine: PRD. Matches intent: "students build a game", "teach coding by making a game", "Scratch game-dev unit".
- Methodology: constructionism (Papert: learning by making) + computational thinking (Wing); FACT/ScratchEd curriculum lineage (learning gains + CT skills). Verified caution: variables/initialization need explicit instruction.
- Pre-made idea: "build a platformer/quiz game that teaches variables" -- the student uses a `score` and a `guess` variable, forcing them to confront initialization. Unit arc: mod rock-paper-scissors (drop/add a rule) -> design doc -> Scratch MVP -> peer playtest -> polish.
- Skeleton: US-000; US-001 design doc; US-002 paper/modding prototype; US-003 Scratch MVP; US-004 the taught concept is embedded (a variable/algorithm the player must use); US-005 peer playtest + reflection template; US-006 iterate + portfolio; US-REVIEW-S1 rubric review of PROCESS artifacts; US-REVIEW-S2 playtest 4/5 reach win.
- Example (US-003 Scratch MVP):
```
- [ ] the project loads and runs without a broken/red block
- [ ] the green flag starts a playable core loop reaching a win OR lose state
- [ ] at least one variable is declared AND correctly initialized (guards the known pitfall)
- [ ] the taught concept is encoded in a script, not just text on a sprite
```
- Verification: script parses the .sb3 -> no broken blocks, >=1 initialized variable, a green-flag -> reachable win path; asserts >=3 completed reflection templates. A bare `Review: llm-judge` line plus the criterion `- [ ] the encoded concept requires the learner to apply the math`. US-REVIEW-S2 = teacher confirms >=4/5 peers reach the win state.
- SOTA queries: "Scratch teach variables algebra middle school constructionism 2026"; "FACT curriculum Scratch computational thinking"; "student make game teach math playtest rubric".
- Adapts to: any math/science concept; text-based coding for stronger students; paper prototypes for zero-device rooms.
- Sources: https://www.sciencedirect.com/science/article/pii/S1871187125000215 ; https://scratched.gse.harvard.edu/sites/default/files/scratch_crosscurricular_integration_guide_0.pdf

### G15 - Game-Jam Design-Doc-to-Playtest Unit (TYPE-B, high, Godot/Unity)
- Engine: PRD. Matches intent: "high school game dev class/unit", "game jam curriculum", "students make a game in an engine".
- Methodology: game-jam pedagogy graded on PROCESS artifacts (design doc -> prototype -> playtest -> iterate -> portfolio; "rigour in process over quality of outcome") + constructionism. Engine grounding: a 2026 study found Unity Visual Scripting students improved ~35% with 85% completion.
- Pre-made idea: a 2-week themed jam -- "build a platformer that teaches a variable/loop concept" with a theme + diversifiers, a pitch, then one prototype selected for a polish phase. Use a Game Design Document (GDD) template + a Playtest Reflection template.
- Skeleton: US-000; US-001 GDD (pillars, core loop, controls, win/lose, scope); US-002 paper/greybox prototype; US-003 engine MVP (compiles + runs); US-004 playtest round 1 (capture the "why"); US-005 iterate (>=1 change per theme); US-006 polish + portfolio/export; US-REVIEW-S1 rubric across artifacts; US-REVIEW-S2 jury playtest.
- Example (US-003 engine MVP):
```
- [ ] the project opens and BUILDS/exports without errors
- [ ] the exported build launches and the core loop is playable to a win OR lose state
- [ ] player controls in the GDD match what the build actually does
- [ ] version-controlled (repo/commit) so iteration is traceable
```
- Verification: script runs the engine build/export headless -> asserts exit 0 and an artifact is produced (build-runs gate); asserts the GDD control table maps 1:1 to input bindings; asserts >=4 reflection templates + >=3 clustered iteration items; asserts rubric-row-to-artifact coverage. A bare `Review: llm-judge` line plus the criterion `- [ ] the iteration is a genuine response to feedback, not cosmetic`. US-REVIEW-S2 = jury playtest reaches the win state + judged fun.
- SOTA queries: "high school game dev curriculum Godot 2026"; "game jam classroom pedagogy process rubric playtest"; "Unity visual scripting computational thinking high school".
- Adapts to: Godot (free, low-spec) / Unity (CTE/AP-readiness) / Unity Visual Scripting; single-day jam or semester; add a TYPE-A "teach a concept" constraint to fuse both tracks.
- Sources: https://educatorinnovator.org/game-jams-in-the-classroom/ ; https://files.eric.ed.gov/fulltext/EJ1064816.pdf ; https://www.frontiersin.org/journals/education/articles/10.3389/feduc.2025.1585602/full

### G16 - Inquiry Simulation (PhET-style) (TYPE-A, science)
- Engine: PRD. Matches intent: "science simulation", "interactive chemistry/physics/biology sim", "discovery/inquiry activity".
- Methodology: PhET research-based simulation design + guided inquiry -- **implicit scaffolding** ("guiding without feeling guided"), multi-representation ("make the invisible visible"), safe/quick multiple trials, student-interview iteration.
- Pre-made idea: a titration/reaction-rate chemistry sim (linked macroscopic + particulate + symbolic views) OR a static-fluids/forces physics sim OR a predator-prey biology sim. Sliders + immediate visual feedback + a paired guided-inquiry worksheet.
- Skeleton: US-000; US-001 target concept + the misconception it confronts; US-002 multi-representation; US-003 core controls (safe/quick/multiple trials); US-004 implicit scaffolding; US-005 guided-inquiry worksheet; US-006 student-interview iteration (>=3 think-alouds); US-REVIEW-S1 concept-accuracy review; US-REVIEW-S2 student think-aloud playtest.
- Example (US-002 multi-representation):
```
- [ ] the sim shows >=2 linked representations of the same phenomenon
- [ ] changing an input updates ALL linked representations consistently (no desync)
- [ ] at least one representation "makes the invisible visible" (models the unobservable)
```
- Verification: script launches the sim headless -> asserts all linked representations update on a scripted input change (no desync), controls reset cleanly for repeated trials, >=3 logged interview sessions. A bare `Review: llm-judge` line plus the criterion `- [ ] the scaffolding is implicit and the concept is accurate`. US-REVIEW-S2 = teacher/students confirm learners self-direct and reach the concept.
- SOTA queries: "PhET simulation design implicit scaffolding 2026"; "guided inquiry simulation multiple representations chemistry"; "simulation-based learning physics problem-solving gains".
- Adapts to: chemistry, physics, biology, math function-graphing; pairs with G12 LM-GM if gamified.
- Sources: https://phet.colorado.edu/en/research ; https://pubs.acs.org/doi/10.1021/ed4005084 ; https://serc.carleton.edu/sp/library/phet/index.html

### G17 - Decision/Systems History Game (TYPE-A, history/civics)
- Engine: PRD. Matches intent: "history/civics game", "decision or strategy game to teach a period", "primary-source game".
- Methodology: historical-thinking game design grounded in Mission US / iCivics -- the core gate is **require, not invite** the disciplinary skill; systems trade-offs; primary-source evidence in the loop; targets contextualization/causality/change.
- Pre-made idea: a Great-Depression or Civil-Rights decision scenario (role-play + perspective-taking + primary sources) OR a legislative trade-off strategy game (add clauses you dislike to pass your law). Each decision node forces the player to weigh a primary source and accept a consequence that propagates through support/budget/legitimacy meters.
- Skeleton: US-000; US-001 concept + which disciplinary skill must be REQUIRED; US-002 LM-GM (decision mechanic <-> causality/perspective LM); US-003 decision-with-consequence system; US-004 primary-source-gated decisions; US-005 embedded assessment (the choice IS the evidence); US-006 build + decision-log telemetry; US-REVIEW-S1 accuracy + skill-required review; US-REVIEW-S2 students reason not guess.
- Example (US-004 primary-source-gated decisions):
```
- [ ] >=1 primary source is attached to each major decision node
- [ ] the "better" path is NOT reliably reachable by ignoring the source (source is load-bearing)
- [ ] sources are cited with provenance (author, date, type)
```
- Verification: script asserts every major decision node has an attached provenance-cited source; runs 2 divergent scripted playthroughs and asserts they reach measurably different end states (branching-is-real gate); the build logs each decision + meter change. A bare `Review: llm-judge` line plus the criterion `- [ ] the design REQUIRES, not merely invites, the disciplinary skill`. US-REVIEW-S2 = teacher confirms historical accuracy AND that students reason from the source.
- SOTA queries: "history serious game historical thinking required not invited 2026"; "iCivics decision game systems thinking trade-offs"; "Mission US primary source game design".
- Adapts to: any era, civics, ethics, economics policy; scale from a branching Twine game (low-tech) to a full strategy build.
- Sources: https://www.sciencedirect.com/science/article/abs/pii/S2212868922000630 ; https://vision.icivics.org/education/
