# Running a loop on a local model

WHAT   Point any loop mode at a locally-served model instead of a cloud one.
WHY    Free, private, and fine for small mechanical goals.
WHERE  llama-swap serves the local models at `http://127.0.0.1:8077/v1`
       (provider `llama-swap` in `~/.pi/agent/models.json`).

## Step by step

```
1. start llama-swap   -> run-llama-swap-<build>-q8cache.bat in the build folder
2. confirm it is up   -> curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8077/v1/models
                         200 = up.  000 = not running (connection refused).
3. find the model id  -> curl -s http://127.0.0.1:8077/v1/models
4. run the loop       -> --model llama-swap/<modelId>
```

## The model spec rule

`--model` takes `provider/modelId` and is split on the **FIRST slash only**
(`indexOf("/")`). Local model ids usually contain their own slash, so the full
string has two -- that is correct, not a typo:

```
--model "llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L"
         ^provider^ ^-------- modelId (keeps its slash) --------^
```

Worked example, verified 2026-08-05:

```bash
npx tsx scripts/ralph/ralph.ts \
  --goal TMP/goal-tmp/goal.md \
  --agent pi \
  --model "llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L" \
  --max-iterations 8 --dry-run
```

## Mixing local and cloud in one PRD

In PRD and GAN mode the spec can name a model per story, so a loop can spend a
local model on the cheap stories and a cloud one where it matters:

```markdown
## Defaults
Harness: pi
Model: llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L

### US-004: Design the migration [Priority: 2]
Model: claudebridge-local/claude-opus-4-8
```

The same first-slash rule applies to a story `Model:` line, so a local id keeps
its own slash there too.

**Both specs above are `provider/modelId` because both stories run on the `pi`
harness**, which resolves the spec against `models.json` and aborts if it is
absent. Had US-004 said `Harness: claude`, the prefix would be stripped and
`claude-opus-4-8` on its own would be the correct spelling. Do not copy a bare
model id onto a pi story or a `provider/` prefix onto a claude one -- run
`--dry-run`, which now reports the verdict per story. Full rule: `prd-mode.md`.

Bear the local-model traps in mind when you do this -- a small model is exactly
the one that will print a DONE marker without evidence, so keep the hard gates
on the stories you hand it.

## Failure signatures

| Symptom | Cause |
|---|---|
| curl returns HTTP `000` | llama-swap is not running; start it |
| loop dies immediately with a connection error | same |
| model not found | id is not in `/v1/models`; list them and copy exactly |
| provider not found | you used the bare model id without the `llama-swap/` prefix |

## Honest limitation -- read before planning a big local run

Small models are weak agentic loop drivers. Measured (2026): one self-evolving
system scored **79.2% on a strong model and 14.0% against a 44.0% non-evolving
baseline on a small one**. Self-improving loops are a luxury good -- they need a
capable model to pay off. Evidence:
`.references/autonomous-agent/04-self-improving-systems.md`.

Practical settings for a 9B-class local model:

- one file and a handful of criteria per goal, not a system
- `--max-iterations 8`, not 50
- always give it a `## Verification` command; do not rely on the LLM judge or on
  self-declaration
- expect stalls; that is the loop working, not breaking

## Read-only calls, per harness

Goal mode asks for a read-only agent twice: the `## Recon` pass, and the
independent verifier that checks a `<goal>DONE</goal>` claim. A verifier that can
write is not a verifier -- it can edit the artifact, the tests or the evaluator
and make its own verdict true.

| Adapter | Read-only enforced? | How |
|---|---|---|
| `pi` | yes | SDK `readOnlyTools` (read/grep/find/ls), no coding tools, no subagent |
| `claude` | yes (since 2026-08-05) | `--allowedTools "Read,Grep,Glob"`, and `--dangerously-skip-permissions` is NOT passed |
| `generic` | **no** | the command is whatever you passed; if you use `--generic-cmd` for a self-declare goal, restrict tools in that command yourself |

Probed against claude 2.1.219: the read-only argv completes unattended (exit 0),
reads fine, and DECLINES a write without hanging -- it replies that the write is
blocked pending permission and returns, which is what an unattended loop needs.
