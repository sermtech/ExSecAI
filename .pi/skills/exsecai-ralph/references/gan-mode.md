# GAN mode -- reference

WHAT   PRD stories plus an adversarial critic that challenges each completed story.
WHY    Use when "the checkbox is ticked" is not enough and you want a second
       opinion before a story counts as done.
WHERE  `prd.md` (with optional `## Rubric`) in a git repo.

## GAN Mode -- Quick Start

**Use when:** you want PRD stories but with an adversarial critic challenging each story before it is marked complete.

### 1. Write `prd.md` with optional Rubric

Standard PRD format (see PRD Mode below) plus GAN-specific extensions:

```markdown
# PRD: My Feature
Branch: ralph/my-feature

## Rubric
- Correctness (weight: 3): all tests pass, no type errors
- Code quality (weight: 2): no AI-slop, coherent naming

Verification:
- npm test
- npx tsc --noEmit

## Stories

### US-001: My Story [Priority: 1]
Critic: skip    # optional -- bypasses critic for this specific story only

**Acceptance Criteria:**
- [ ] criterion one
- [ ] typecheck passes
```

`## Rubric` and `Verification:` are optional but strongly recommended -- they give the critic objective grounds to evaluate.

### 2. Register via API

```bash
curl -X POST http://127.0.0.1:3001/api/ralph-loops \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My Feature (GAN)",
    "directory": "/absolute/path/to/RALPH/my-gan",
    "agent": "pi",
    "mode": "gan",
    "runtime": "pi",
    "criticEnabled": true,
    "stuckThreshold": 3,
    "maxIterations": 10,
    "prdContent": "# PRD: My Feature\n..."
  }'
```

### 3. Start and manage

```bash
curl -X POST http://127.0.0.1:3001/api/ralph-loops/<id>/start

# Critic stuck (STUCK-CRITIC.md written after stuckThreshold uncertain attempts):
curl -X DELETE http://127.0.0.1:3001/api/ralph-loops/<id>/stuck-critic

# Skip critic for the next iteration only:
curl -X POST http://127.0.0.1:3001/api/ralph-loops/<id>/skip-critic
```

### Per-story model and runtime

`runtime` and `model` above are the GENERATOR's defaults. A story may override
both with `Model:` / `Harness:` lines, or a `## Defaults` section may set them
for the whole PRD -- same syntax and same precedence as PRD mode, documented in
`prd-mode.md`. Two GAN-specific points:

- `Harness: generic` is REFUSED. GAN drives its generator through a narrower
  seam (`pi` / `claude-code`) that has no generic runtime, so the loop exits at
  start-up naming the story rather than silently downgrading it to pi.
  `claude` and `claude-code` are both accepted and mean the same thing.
- **The critic and the planner are NOT covered.** Both still run on the
  loop-wide `model` and both are still hardcoded to the `claude` CLI, so a
  story that switches the generator to a cheap model does not make its critic
  cheap -- which is usually what you want from an adversarial critic anyway.

> Full documentation (critic overrides, rubric design, runtime options): invoke skill `exsecai-gan`

---
