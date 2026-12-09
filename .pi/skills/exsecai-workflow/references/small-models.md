# Running workflows on small local models

The workflow defaults assume a strong hosted judge and a backend that can serve
several agents at once. A small local model on llama-swap (Ornith 1.0 9B,
Qwen3.5 9B, and the like) breaks three of those assumptions. This is what to
change, and why -- every point here was learned from a real run, not guessed.

## The three non-negotiables

1. **Set the model, in `workflow.json`, at the top level.**
   ```bash
   curl -sk -X PUT https://127.0.0.1:3002/api/workflows/<id> \
     -H 'content-type: application/json' \
     -d '{"model":"llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L"}'
   ```
   Top-level `model` drives the gate JUDGE, synthesis, and every branch that does
   not pin its own. A brief cannot express it -- it is a post-generate step.
   A branch may override with its own `branch.model`.

   GOTCHA, verified live: setting the model does nothing for a branch that has
   ALREADY RUN unless it is stopped first -- the loop keeps its config until it
   restarts (a running branch is left alone on purpose). Set the model BEFORE the
   first start, or stop the branch, set it, and start again.

2. **`maxParallelBranches: 1` and `parallelPhases: false` (both the default).**
   A single-slot llama-swap serves ONE request at a time. Two concurrent branches
   do not run twice as fast -- the second queues, and long enough that the gate's
   poll can time it out. Keep phases serial and one branch running at a time. If a
   phase genuinely has independent branches, they still run one after another here;
   that is correct for this backend, not a limitation to fix.

3. **A `verify.cmd` on every gate.** The generator now emits one
   (`node check-branch-output.js branches/<id> --min-bytes N`). Keep it. A small
   model is the likeliest to spend its whole iteration budget and produce nothing,
   or produce off-target output -- the mechanical check catches an empty branch in
   milliseconds instead of ~25 minutes of gate retries. It is extension-agnostic:
   it counts any real file (a `.js` a build wrote, a `.md` a report wrote), not
   just markdown, so it does not false-fail a code phase.

## The judge is the fragile point

The gate judge must return STRICT JSON for every criterion at once. A 9B model
manages 2 criteria far more reliably than 4. So:

- **<=2 criteria per gate.** Split a rich phase into two phases rather than one
  gate with four criteria.
- **Each criterion mechanically checkable in one sentence.** "A section titled
  Chunk Manager exists with a load/unload interface" beats "the architecture is
  well designed."
- If you see `haltReason: gate_evaluator_failed`, the judge could not be run or
  its output could not be parsed (it retried 3 times first). That is an OUTAGE,
  not a rejection of the work -- check the model is up and the evaluator persona
  says "output EXACTLY this JSON, no markdown fences", do not rewrite the branch.

## Iterations and scope

- Small models need MORE iterations for the same work, but each is cheap. 8-12
  per branch is a reasonable band; the idle-iteration detector trips STUCK after
  a few unproductive rounds, so a stuck loop dies early rather than burning all 12.
- **Seed explicit scope into every branch PRD.** A weak/auto-generated PRD lets a
  small model wander. Name the exact deliverable file and the sections it must
  contain.
- **RULE ZERO in `guardrails.md`:** the agent must tick `- [x]` in the PRD before
  exiting, or it re-runs finished work forever. This bites small models hardest.

## Provider-refusal trap (free-tier models)

A free llama-swap/zen endpoint that has hit its quota returns a refusal string,
and the coding agent exits 0 -- so a refusal reads as a SUCCESSFUL iteration.
Symptom in `branches/<id>/ralph-loop.log`: many iterations finishing in ~5-6s
each (real work takes minutes) with a line like `Free usage limit exceeded`. The
idle detector now catches these as unproductive, but it will report "stuck", not
"your credits ran out". If a branch suddenly does nothing in seconds, check the
loop log for a provider refusal before touching the workflow.

## A known-good shape

Today's proven run (7 phases, Ornith 1.0 9B): research -> architecture -> build,
one branch per phase, <=3 criteria per gate, serial, a `verify.cmd` on every
gate, top-level `model` set. The doc phases and the code phase both produced real
deliverables. `small-model-build-pipeline.md` is generalized from it;
`small-model-doc-pipeline.md` is the simpler research-to-document shape.

Where these live: the tracked, version-controlled source for ALL workflow brief
templates is `scripts/supervisor/templates/workflow-briefs/`. On boot,
`ensureWorkspace` copies them into `DATA_ROOT/WORKFLOWS/.templates/` (never
clobbering an edited one), which is where the dashboard picker reads. `WORKFLOWS/`
itself is gitignored local data, so the tracked source is the durable copy -- edit
a template there and it re-seeds a fresh install.

